import { Types, type ClientSession } from "mongoose";
import type Stripe from "stripe";
import { Listing } from "../models/listing";
import { Order } from "../models/order";
import { Payment } from "../models/payment";
import { createNotification, NotificationType } from "./notifications";

export interface WebhookProcessResult {
  received: true;
  eventId: string;
  eventType: string;
  outcome:
    | "fulfilled"
    | "manual_review"
    | "mismatch"
    | "awaiting_async_payment"
    | "failed"
    | "expired"
    | "duplicate"
    | "ignored";
}

class LatePaymentConflictError extends Error {
  public readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

const SUPPORTED_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);

function extractPaymentIntentId(
  paymentIntent: Stripe.Checkout.Session["payment_intent"],
): string | null {
  if (!paymentIntent) return null;
  if (typeof paymentIntent === "string") return paymentIntent;
  return typeof paymentIntent.id === "string" ? paymentIntent.id : null;
}

function isTransactionUnsupported(error: unknown): boolean {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === 20
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes(
      "Transaction numbers are only allowed on a replica set member or mongos",
    ) ||
    message.includes("Transaction is not supported") ||
    message.includes("Transactions are not supported")
  );
}

async function runInTransaction<T>(
  fn: (session: ClientSession) => Promise<T>,
  fallback: () => Promise<T>,
): Promise<T> {
  const dbSession = await Payment.startSession();
  try {
    let result: T | undefined;
    await dbSession.withTransaction(async () => {
      result = await fn(dbSession);
    });
    return result as T;
  } catch (error) {
    if (!isTransactionUnsupported(error)) throw error;
  } finally {
    await dbSession.endSession().catch(() => undefined);
  }
  return fallback();
}

async function recordManualReviewPayment(params: {
  paymentId: Types.ObjectId;
  providerSessionId: string;
  paymentIntentId: string | null;
  eventId: string;
  reason: string;
}): Promise<void> {
  const now = new Date();
  await Payment.findOneAndUpdate(
    {
      _id: params.paymentId,
      providerSessionId: params.providerSessionId,
      processedEventIds: { $ne: params.eventId },
    },
    {
      $set: {
        status: "paid",
        paidAt: now,
        providerPaymentIntentId: params.paymentIntentId,
        lastEventId: params.eventId,
        requiresManualReview: true,
        manualReviewReason: params.reason,
      },
      $addToSet: { processedEventIds: params.eventId },
    },
    { returnDocument: "after", runValidators: true },
  );
}

async function fulfillPaidCheckoutSession(
  event: Stripe.Event,
  session: Stripe.Checkout.Session,
): Promise<WebhookProcessResult> {
  const metadataOrderId = session.metadata?.orderId;
  const metadataPaymentId = session.metadata?.paymentId;

  if (
    !session.id ||
    !metadataOrderId ||
    !metadataPaymentId ||
    !Types.ObjectId.isValid(metadataOrderId) ||
    !Types.ObjectId.isValid(metadataPaymentId)
  ) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "ignored",
    };
  }

  const payment = await Payment.findOne({ providerSessionId: session.id }).lean();
  if (
    !payment ||
    String(payment._id) !== metadataPaymentId ||
    String(payment.orderId) !== metadataOrderId
  ) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "ignored",
    };
  }

  if (payment.processedEventIds.includes(event.id)) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "duplicate",
    };
  }

  const order = await Order.findById(payment.orderId).lean();
  if (!order) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "ignored",
    };
  }

  const paymentIntentId = extractPaymentIntentId(session.payment_intent);
  const now = new Date();

  // Verify amount (BDT -> paisa) and currency against the DB order.
  const expectedMinorAmount = Math.round(order.amount * 100);
  const expectedCurrency = order.currency.toLowerCase();
  const actualCurrency = (session.currency ?? "").toLowerCase();

  if (
    session.amount_total !== expectedMinorAmount ||
    actualCurrency !== expectedCurrency
  ) {
    await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        providerSessionId: session.id,
        status: { $in: ["pending", "expired", "failed"] },
        processedEventIds: { $ne: event.id },
      },
      {
        $set: {
          status: "paid",
          paidAt: now,
          providerPaymentIntentId: paymentIntentId,
          lastEventId: event.id,
          requiresManualReview: true,
          manualReviewReason: `Stripe session amount/currency mismatch (expected ${expectedMinorAmount} ${expectedCurrency}, got ${String(session.amount_total)} ${actualCurrency})`,
        },
        $addToSet: { processedEventIds: event.id },
      },
      { returnDocument: "after", runValidators: true },
    );
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "mismatch",
    };
  }

  const applyFulfillment = async (
    dbSession?: ClientSession,
  ): Promise<WebhookProcessResult["outcome"]> => {
    const updatedPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        providerSessionId: session.id,
        status: { $in: ["pending", "expired", "failed"] },
        processedEventIds: { $ne: event.id },
      },
      {
        $set: {
          status: "paid",
          paidAt: now,
          providerPaymentIntentId: paymentIntentId,
          lastEventId: event.id,
        },
        $addToSet: { processedEventIds: event.id },
      },
      { returnDocument: "after", runValidators: true, session: dbSession ?? null },
    ).lean();

    if (!updatedPayment) {
      return "duplicate";
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: "pending" },
      {
        $set: {
          status: "paid",
          paidAt: now,
          paymentId: payment._id,
        },
      },
      { returnDocument: "after", runValidators: true, session: dbSession ?? null },
    ).lean();

    if (!updatedOrder) {
      const latestOrder = await Order.findById(order._id)
        .select("status")
        .session(dbSession ?? null)
        .lean();
      throw new LatePaymentConflictError(
        `Order ${order.orderNumber} could not be fulfilled (current status: ${latestOrder?.status ?? "missing"})`,
      );
    }

    const updatedListing = await Listing.findOneAndUpdate(
      { _id: order.listingId, status: "active" },
      { $set: { status: "sold" } },
      { returnDocument: "after", runValidators: true, session: dbSession ?? null },
    ).lean();

    if (!updatedListing) {
      const latestListing = await Listing.findById(order.listingId)
        .select("status")
        .session(dbSession ?? null)
        .lean();
      throw new LatePaymentConflictError(
        `Listing ${String(order.listingId)} is no longer active (current status: ${latestListing?.status ?? "missing"})`,
      );
    }

    return "fulfilled";
  };

  try {
    const outcome = await runInTransaction(
      (dbSession) => applyFulfillment(dbSession),
      () => applyFulfillment(),
    );

    // Notify the buyer that their payment succeeded. Best-effort: a failed
    // notification never reverses a successful payment fulfillment.
    await createNotification({
      userId: payment.buyerId,
      type: NotificationType.PAYMENT_SUCCESS,
      title: "Payment successful",
      body: `Your payment for order #${order.orderNumber} was received successfully.`,
      relatedId: order._id,
    });

    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome,
    };
  } catch (error) {
    if (error instanceof LatePaymentConflictError) {
      // Genuine paid webhook arrived for a cancelled/fulfilled order or sold listing:
      // keep order & listing untouched and flag the payment as paid for manual refund.
      await recordManualReviewPayment({
        paymentId: payment._id,
        providerSessionId: session.id,
        paymentIntentId,
        eventId: event.id,
        reason: error.reason,
      });

      return {
        received: true,
        eventId: event.id,
        eventType: event.type,
        outcome: "manual_review",
      };
    }

    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000
    ) {
      // Concurrent fulfillment hit one_paid_payment_per_order; treat as duplicate if already paid.
      const current = await Payment.findById(payment._id).select("status").lean();
      if (current?.status === "paid") {
        return {
          received: true,
          eventId: event.id,
          eventType: event.type,
          outcome: "duplicate",
        };
      }
    }

    throw error;
  }
}

async function markPendingPaymentOutcome(
  event: Stripe.Event,
  session: Stripe.Checkout.Session,
  targetStatus: "failed" | "expired",
  failureReason: string,
): Promise<WebhookProcessResult> {
  if (!session.id) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "ignored",
    };
  }

  const now = new Date();
  const updated = await Payment.findOneAndUpdate(
    {
      providerSessionId: session.id,
      status: "pending",
      processedEventIds: { $ne: event.id },
    },
    {
      $set: {
        status: targetStatus,
        failedAt: now,
        failureReason,
        lastEventId: event.id,
      },
      $addToSet: { processedEventIds: event.id },
    },
    { returnDocument: "after", runValidators: true },
  ).lean();

  if (!updated) {
    const existing = await Payment.findOne({ providerSessionId: session.id })
      .select("status processedEventIds")
      .lean();
    if (!existing) {
      return {
        received: true,
        eventId: event.id,
        eventType: event.type,
        outcome: "ignored",
      };
    }
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "duplicate",
    };
  }

  return {
    received: true,
    eventId: event.id,
    eventType: event.type,
    outcome: targetStatus,
  };
}

/**
 * Processes a verified Stripe Checkout webhook event idempotently.
 */
export async function handleStripeWebhookEvent(
  event: Stripe.Event,
): Promise<WebhookProcessResult> {
  if (!SUPPORTED_EVENTS.has(event.type)) {
    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome: "ignored",
    };
  }

  const session = event.data.object as Stripe.Checkout.Session;

  switch (event.type) {
    case "checkout.session.completed": {
      if (session.payment_status !== "paid") {
        return {
          received: true,
          eventId: event.id,
          eventType: event.type,
          outcome: "awaiting_async_payment",
        };
      }
      return fulfillPaidCheckoutSession(event, session);
    }

    case "checkout.session.async_payment_succeeded":
      return fulfillPaidCheckoutSession(event, session);

    case "checkout.session.async_payment_failed":
      return markPendingPaymentOutcome(
        event,
        session,
        "failed",
        "async_payment_failed",
      );

    case "checkout.session.expired":
      return markPendingPaymentOutcome(
        event,
        session,
        "expired",
        "session_expired",
      );

    default:
      return {
        received: true,
        eventId: event.id,
        eventType: event.type,
        outcome: "ignored",
      };
  }
}
