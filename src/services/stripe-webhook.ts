import { Types, type ClientSession } from "mongoose";
import type Stripe from "stripe";
import { Listing } from "../models/listing.ts";
import { Order } from "../models/order.ts";
import { Payment, type PaymentDocument } from "../models/payment.ts";
import { createNotification, NotificationType } from "./notifications.ts";
import {
  finalizeFullRefund,
  flagRefundManualReview,
  recordFailedRefundEvent,
  recordPendingRefundEvent,
} from "./refund.ts";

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
    | "refunded"
    | "refund_pending"
    | "refund_failed"
    | "refund_partial"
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

/**
 * Raised when paid checkout fulfillment cannot run because the connected
 * MongoDB deployment does not support multi-document transactions (for
 * example a standalone mongod). Fulfillment fails closed: the payment is not
 * marked paid, the order is not linked, no notifications are sent, and the
 * webhook responds with a retryable error so Stripe redelivers later.
 *
 * Deliberately distinct from LatePaymentConflictError: this is an
 * infrastructure capability error, never a genuine late-payment conflict, so
 * it must not enter the manual-review path.
 */
class TransactionUnsupportedError extends Error {
  constructor() {
    super(
      "Paid checkout fulfillment requires MongoDB replica-set transaction support; the webhook will be retried.",
    );
    this.name = "TransactionUnsupportedError";
  }
}

const SUPPORTED_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "charge.refunded",
  "refund.created",
  "refund.updated",
  "refund.failed",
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

/**
 * Runs paid-checkout fulfillment inside one MongoDB transaction.
 *
 * Fail-closed: when the deployment cannot start/run transactions, this throws
 * TransactionUnsupportedError instead of falling back to non-transactional
 * writes. There is intentionally NO session-less fallback — executing the
 * payment update and order link as separate writes would let a buyer
 * cancellation interleave after the payment was recorded as paid.
 */
async function runInTransaction<T>(
  fn: (session: ClientSession) => Promise<T>,
): Promise<T> {
  const dbSession = await Payment.startSession();
  try {
    let result: T | undefined;
    await dbSession.withTransaction(async () => {
      result = await fn(dbSession);
    });
    return result as T;
  } catch (error) {
    if (isTransactionUnsupported(error)) {
      // Safe server-side log: no provider payloads, keys or user data.
      console.error(
        "[webhook] Paid checkout fulfillment requires MongoDB replica-set transaction support; refusing non-transactional fulfillment so Stripe can retry delivery.",
      );
      throw new TransactionUnsupportedError();
    }
    throw error;
  } finally {
    await dbSession.endSession().catch(() => undefined);
  }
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

  // Fulfillment runs strictly inside the transaction started by
  // runInTransaction; there is no non-transactional call path.
  const applyFulfillment = async (
    dbSession: ClientSession,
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
      { returnDocument: "after", runValidators: true, session: dbSession },
    ).lean();

    if (!updatedPayment) {
      return "duplicate";
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: "pending" },
      {
        // Payment success alone does NOT confirm the order or sell the
        // listing: the order stays `pending` (awaiting seller confirmation)
        // and only gains its payment link/timestamp here.
        $set: {
          paymentId: payment._id,
          paidAt: now,
        },
      },
      { returnDocument: "after", runValidators: true, session: dbSession },
    ).lean();

    if (!updatedOrder) {
      const latestOrder = await Order.findById(order._id)
        .select("status")
        .session(dbSession)
        .lean();
      throw new LatePaymentConflictError(
        `Order ${order.orderNumber} could not be fulfilled (current status: ${latestOrder?.status ?? "missing"})`,
      );
    }

    return "fulfilled";
  };

  try {
    const outcome = await runInTransaction((dbSession) =>
      applyFulfillment(dbSession),
    );

    // Notify only on true fulfillment (never on duplicate deliveries):
    // the buyer learns payment succeeded; the seller learns the paid order
    // is awaiting their confirmation. Notification text carries no
    // shipping-address or payment-credential details.
    if (outcome === "fulfilled") {
      await createNotification({
        userId: payment.buyerId,
        type: NotificationType.PAYMENT_SUCCESS,
        title: "Payment successful",
        body: `Your payment for order #${order.orderNumber} was received successfully.`,
        relatedId: order._id,
      }).catch(() => undefined);
      await createNotification({
        userId: payment.sellerId,
        type: NotificationType.PAYMENT_RECEIVED,
        title: "Payment received",
        body: `Payment for order #${order.orderNumber} was received. Please confirm the order when you are ready to ship.`,
        relatedId: order._id,
      }).catch(() => undefined);
    }

    return {
      received: true,
      eventId: event.id,
      eventType: event.type,
      outcome,
    };
  } catch (error) {
    // Fail closed: transaction capability is an infrastructure concern, not a
    // late-payment conflict. Do NOT mark the payment paid, do NOT link the
    // order, do NOT record manual review, and do NOT send notifications — let
    // the webhook route return a retryable 5xx so Stripe redelivers.
    if (error instanceof TransactionUnsupportedError) {
      throw error;
    }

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

/* ------------------------------------------------------------------ */
/* Refund webhook handlers (Milestone 3 Phase 2)                       */
/* ------------------------------------------------------------------ */

function extractExpandableId(
  value: string | { id?: string } | null | undefined,
): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  return typeof value.id === "string" ? value.id : null;
}

function extractRefundIdFromCharge(charge: Stripe.Charge): string | null {
  const list = charge.refunds?.data;
  if (!Array.isArray(list) || list.length === 0) return null;
  const succeeded = list.filter((refund) => refund.status === "succeeded");
  const pool = succeeded.length > 0 ? succeeded : list;
  const matching = pool.find((refund) => refund.amount === charge.amount_refunded);
  return (matching ?? pool[0])?.id ?? null;
}

function duplicateOrIgnored(
  payment: Pick<PaymentDocument, "processedEventIds">,
  eventId: string,
): WebhookProcessResult["outcome"] {
  return payment.processedEventIds.includes(eventId) ? "duplicate" : "ignored";
}

async function handleChargeRefundedEvent(
  event: Stripe.Event,
  charge: Stripe.Charge,
): Promise<WebhookProcessResult> {
  const ignored: WebhookProcessResult = {
    received: true,
    eventId: event.id,
    eventType: event.type,
    outcome: "ignored",
  };

  const paymentIntentId = extractExpandableId(charge.payment_intent);
  if (!paymentIntentId) return ignored;

  // Verify the event belongs to a stored payment via its PaymentIntent id.
  const payment = await Payment.findOne({ providerPaymentIntentId: paymentIntentId })
    .select("_id orderId amount currency refundId processedEventIds refundStatus status")
    .lean<PaymentDocument | null>();
  if (!payment) return ignored;

  if (payment.processedEventIds.includes(event.id)) {
    return { ...ignored, outcome: "duplicate" };
  }

  const expectedMinor = Math.round(payment.amount * 100);
  const expectedCurrency = payment.currency.toLowerCase();
  const actualCurrency = (charge.currency ?? "").toLowerCase();
  const amountRefunded =
    typeof charge.amount_refunded === "number" ? charge.amount_refunded : 0;
  const refundId = extractRefundIdFromCharge(charge);

  // Verify PaymentIntent/charge association, amount and currency.
  if (charge.amount !== expectedMinor || actualCurrency !== expectedCurrency) {
    const recorded = await flagRefundManualReview({
      paymentId: payment._id,
      eventId: event.id,
      refundId,
      recordRefundId: Boolean(refundId),
      reason:
        "Stripe reported a refund for a charge whose amount or currency does not match the stored payment; manual review required.",
    });
    return {
      ...ignored,
      outcome: recorded ? "manual_review" : duplicateOrIgnored(payment, event.id),
    };
  }

  if (amountRefunded <= 0) return ignored;

  if (amountRefunded > expectedMinor) {
    const recorded = await flagRefundManualReview({
      paymentId: payment._id,
      eventId: event.id,
      refundId,
      recordRefundId: Boolean(refundId),
      reason:
        "Stripe reported a refunded amount greater than the stored payment amount; manual review required.",
    });
    return {
      ...ignored,
      outcome: recorded ? "manual_review" : duplicateOrIgnored(payment, event.id),
    };
  }

  if (amountRefunded < expectedMinor) {
    // Partial refund: never mark the full payment/order refunded.
    const recorded = await flagRefundManualReview({
      paymentId: payment._id,
      eventId: event.id,
      refundId,
      recordRefundId: Boolean(refundId),
      reason: `Stripe reported a partial refund (${amountRefunded} of ${expectedMinor} ${expectedCurrency}). Full refund not confirmed; manual review required.`,
    });
    return {
      ...ignored,
      outcome: recorded ? "refund_partial" : duplicateOrIgnored(payment, event.id),
    };
  }

  // Full refund confirmed by Stripe.
  const result = await finalizeFullRefund({
    paymentId: payment._id,
    refundId,
    eventId: event.id,
    source: "webhook",
  });
  if (result.finalized) return { ...ignored, outcome: "refunded" };
  if (result.alreadyRefunded) return { ...ignored, outcome: "duplicate" };
  return ignored;
}

async function handleRefundEvent(
  event: Stripe.Event,
  refund: Stripe.Refund,
): Promise<WebhookProcessResult> {
  const ignored: WebhookProcessResult = {
    received: true,
    eventId: event.id,
    eventType: event.type,
    outcome: "ignored",
  };

  const paymentIntentId = extractExpandableId(refund.payment_intent);
  let payment: PaymentDocument | null = null;
  if (paymentIntentId) {
    payment = await Payment.findOne({ providerPaymentIntentId: paymentIntentId })
      .select("_id orderId amount currency refundId processedEventIds refundStatus status")
      .lean<PaymentDocument | null>();
  }
  if (!payment && refund.id) {
    payment = await Payment.findOne({ refundId: refund.id })
      .select("_id orderId amount currency refundId processedEventIds refundStatus status")
      .lean<PaymentDocument | null>();
  }
  if (!payment) return ignored;

  if (payment.processedEventIds.includes(event.id)) {
    return { ...ignored, outcome: "duplicate" };
  }

  const refundId = typeof refund.id === "string" && refund.id ? refund.id : null;
  const expectedMinor = Math.round(payment.amount * 100);
  const expectedCurrency = payment.currency.toLowerCase();
  const actualCurrency = (refund.currency ?? "").toLowerCase();

  if (!refundId) return ignored;

  if (refund.amount !== expectedMinor || actualCurrency !== expectedCurrency) {
    const recorded = await flagRefundManualReview({
      paymentId: payment._id,
      eventId: event.id,
      refundId,
      recordRefundId: true,
      reason:
        refund.amount !== expectedMinor
          ? `Stripe reported a partial or mismatched refund (${String(refund.amount)} of ${expectedMinor} ${expectedCurrency}). Full refund not confirmed; manual review required.`
          : "Stripe refund currency does not match the stored payment; manual review required.",
    });
    return {
      ...ignored,
      outcome: recorded ? "refund_partial" : duplicateOrIgnored(payment, event.id),
    };
  }

  const status = (refund.status ?? "").toLowerCase();

  if (status === "succeeded") {
    const result = await finalizeFullRefund({
      paymentId: payment._id,
      refundId,
      eventId: event.id,
      source: "webhook",
    });
    if (result.finalized) return { ...ignored, outcome: "refunded" };
    if (result.alreadyRefunded) return { ...ignored, outcome: "duplicate" };
    return ignored;
  }

  if (status === "failed" || status === "canceled") {
    const updated = await recordFailedRefundEvent({
      paymentId: payment._id,
      eventId: event.id,
      refundId,
    });
    return {
      ...ignored,
      outcome: updated ? "refund_failed" : duplicateOrIgnored(payment, event.id),
    };
  }

  if (status === "pending") {
    const updated = await recordPendingRefundEvent({
      paymentId: payment._id,
      eventId: event.id,
      refundId,
      paymentAmount: payment.amount,
    });
    return {
      ...ignored,
      outcome: updated ? "refund_pending" : duplicateOrIgnored(payment, event.id),
    };
  }

  return ignored;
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

  if (event.type === "charge.refunded") {
    return handleChargeRefundedEvent(event, event.data.object as Stripe.Charge);
  }
  if (
    event.type === "refund.created" ||
    event.type === "refund.updated" ||
    event.type === "refund.failed"
  ) {
    return handleRefundEvent(event, event.data.object as Stripe.Refund);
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
