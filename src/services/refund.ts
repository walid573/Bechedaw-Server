import { Types, type ClientSession } from "mongoose";
import { getStripeGateway, type StripeRefundResult } from "../config/stripe.ts";
import { Order } from "../models/order.ts";
import { Payment, type PaymentDocument, type RefundStatus } from "../models/payment.ts";
import { ConflictError, NotFoundError } from "../shared/http/errors.ts";
import { type AuthUser } from "../shared/middleware/auth.ts";
import { createNotification, NotificationType } from "./notifications.ts";
import {
  effectiveRefundStatus,
  evaluateRefundEligibility,
  REFUND_IDEMPOTENCY_PREFIX,
  REFUND_RECONCILE_AFTER_MS,
  type RefundPolicyOrder,
} from "./refund-policy.ts";

export type AdminRefundOutcome = "succeeded" | "processing" | "failed";

export interface AdminRefundResult {
  outcome: AdminRefundOutcome;
  /** Safe admin-facing message (never raw provider errors). */
  message: string;
  refundStatus: RefundStatus;
  paymentStatus: PaymentDocument["status"];
}

export interface FinalizeRefundResult {
  /** True only for the single atomic transition that marked the refund succeeded. */
  finalized: boolean;
  orderRefunded: boolean;
  alreadyRefunded: boolean;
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

/** Stripe SDK error `type` (e.g. "StripeInvalidRequestError"), if present. */
function stripeErrorType(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const record = error as { type?: unknown; name?: unknown };
  if (typeof record.type === "string" && record.type.startsWith("Stripe")) {
    return record.type;
  }
  if (typeof record.name === "string" && record.name.startsWith("Stripe")) {
    return record.name;
  }
  return null;
}

/**
 * A definitive 4xx-style rejection from Stripe (no refund was created). Every
 * other failure (timeout, connection drop, 5xx, rate limit, unknown) has an
 * uncertain outcome and keeps the payment in `processing` so the same
 * idempotency key can be replayed safely.
 */
function isDefinitiveStripeRejection(error: unknown): boolean {
  const type = stripeErrorType(error);
  return (
    type === "StripeInvalidRequestError" ||
    type === "StripeAuthenticationError" ||
    type === "StripePermissionError" ||
    type === "StripeCardError"
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Atomically finalizes a Stripe-confirmed FULL refund:
 *  - Payment: `status: refunded`, `refundStatus: succeeded`, `refundedAt`,
 *    stored refund id, manual-review flag resolved (audit timestamp kept).
 *  - Order: linked order in pending/confirmed/shipped/delivered → `refunded`
 *    with `refundedAt`. Unlinked manual-review payments never mutate an
 *    unrelated/cancelled order.
 *  - Buyer and seller are notified exactly once, only by the single winning
 *    transition. No Stripe identifiers or shipping address appear in the text.
 */
export async function finalizeFullRefund(params: {
  paymentId: Types.ObjectId;
  refundId?: string | null;
  eventId?: string | null;
  source: "api" | "webhook";
}): Promise<FinalizeRefundResult> {
  const payment = await Payment.findById(params.paymentId).lean<PaymentDocument | null>();
  if (!payment) {
    return { finalized: false, orderRefunded: false, alreadyRefunded: false };
  }

  const now = new Date();
  const incomingRefundId =
    typeof params.refundId === "string" && params.refundId.trim().length > 0
      ? params.refundId.trim()
      : null;
  const refundIdToStore = incomingRefundId ?? payment.refundId ?? null;
  const wasManualReview = Boolean(payment.requiresManualReview);

  const order = await Order.findById(payment.orderId)
    .select("_id orderNumber status paymentId buyerId sellerId")
    .lean<{
      _id: Types.ObjectId;
      orderNumber: string;
      status: RefundPolicyOrder["status"];
      paymentId?: Types.ObjectId | null;
    } | null>();

  const apply = async (
    dbSession?: ClientSession,
  ): Promise<{ updated: boolean; orderRefunded: boolean; refundedPayment: PaymentDocument | null }> => {
    const filter: Record<string, unknown> = {
      _id: payment._id,
      status: "paid",
      refundStatus: { $ne: "succeeded" },
    };
    if (params.eventId) filter.processedEventIds = { $ne: params.eventId };

    const set: Record<string, unknown> = {
      status: "refunded",
      refundStatus: "succeeded",
      refundedAt: now,
      refundId: refundIdToStore,
      refundAmount: payment.refundAmount ?? payment.amount,
      refundFailureReason: null,
      refundFailedAt: null,
      requiresManualReview: false,
    };
    if (wasManualReview) set.manualReviewResolvedAt = now;
    if (params.eventId) set.lastEventId = params.eventId;

    const update: Record<string, unknown> = { $set: set };
    if (params.eventId) update.$addToSet = { processedEventIds: params.eventId };

    const updated = await Payment.findOneAndUpdate(filter, update, {
      returnDocument: "after",
      runValidators: true,
      session: dbSession ?? null,
    }).lean<PaymentDocument | null>();

    if (!updated) {
      return { updated: false, orderRefunded: false, refundedPayment: null };
    }

    let orderRefunded = false;
    const isLinked = order?.paymentId && String(order.paymentId) === String(payment._id);
    if (
      order &&
      isLinked &&
      ["pending", "confirmed", "shipped", "delivered"].includes(order.status)
    ) {
      const updatedOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          paymentId: payment._id,
          status: { $in: ["pending", "confirmed", "shipped", "delivered"] },
        },
        { $set: { status: "refunded", refundedAt: now } },
        { returnDocument: "after", runValidators: true, session: dbSession ?? null },
      ).lean();
      orderRefunded = Boolean(updatedOrder);
    }

    return { updated: true, orderRefunded, refundedPayment: updated };
  };

  const result = await runInTransaction(
    (session) => apply(session),
    () => apply(),
  );

  if (!result.updated) {
    // Already finalized (e.g. API response stored after the webhook won).
    if (params.eventId) {
      await Payment.updateOne(
        { _id: payment._id },
        {
          $addToSet: { processedEventIds: params.eventId },
          $set: { lastEventId: params.eventId },
        },
      ).catch(() => undefined);
    }
    const latest = await Payment.findById(payment._id)
      .select("status refundStatus")
      .lean<Pick<PaymentDocument, "status" | "refundStatus"> | null>();
    return {
      finalized: false,
      orderRefunded: false,
      alreadyRefunded:
        latest?.status === "refunded" || latest?.refundStatus === "succeeded",
    };
  }

  // Exactly-once notifications: only the transition that won this atomic update
  // reaches this point. Text carries no Stripe ids and no shipping address.
  const orderRef = order?.orderNumber ? `order #${order.orderNumber}` : "your order";
  const refundedAmount = result.refundedPayment?.refundAmount ?? payment.amount;
  const formatted = `৳${refundedAmount.toLocaleString("en-US")}`;

  await createNotification({
    userId: payment.buyerId,
    type: NotificationType.REFUND_COMPLETED,
    title: "Refund completed",
    body: `Your refund of ${formatted} for ${orderRef} has been completed.`,
    relatedId: payment.orderId,
  }).catch(() => undefined);
  await createNotification({
    userId: payment.sellerId,
    type: NotificationType.ORDER_REFUNDED,
    title: "Order refunded",
    body: `Payment for ${orderRef} was refunded to the buyer.`,
    relatedId: payment.orderId,
  }).catch(() => undefined);

  return {
    finalized: true,
    orderRefunded: result.orderRefunded,
    alreadyRefunded: false,
  };
}

/**
 * Claims a refund and initiates a full Stripe refund for an eligible payment.
 * Admin-only (enforced by the route); all authority (amount, PaymentIntent,
 * order link) comes from MongoDB. Uses the stable idempotency key
 * `refund_<paymentId>` across retries so Stripe can never create two refunds.
 */
export async function initiateAdminRefund(
  paymentId: string,
  admin: AuthUser,
): Promise<AdminRefundResult> {
  if (!Types.ObjectId.isValid(paymentId)) {
    throw new NotFoundError("Payment");
  }

  const payment = await Payment.findById(paymentId).lean<PaymentDocument | null>();
  if (!payment) {
    throw new NotFoundError("Payment", paymentId);
  }

  const order = await Order.findById(payment.orderId)
    .select("_id orderNumber status paymentId amount currency")
    .lean<RefundPolicyOrder | null>();

  const now = new Date();
  const eligibility = evaluateRefundEligibility(payment, order, now);
  if (!eligibility.eligible) {
    throw new ConflictError(eligibility.reason ?? "Payment is not eligible for a refund", {
      refundStatus: effectiveRefundStatus(payment),
      paymentStatus: payment.status,
    });
  }

  // ---- Atomic claim-first: two admins can never both reach Stripe ----
  const claimFilter: Record<string, unknown> = {
    _id: payment._id,
    status: "paid",
    provider: "stripe",
    providerPaymentIntentId: payment.providerPaymentIntentId,
  };
  if (eligibility.reconciliation) {
    // Stale `processing` (e.g. earlier Stripe timeout): allow a same-key replay.
    claimFilter.refundStatus = "processing";
    claimFilter.refundRequestedAt = {
      $lte: new Date(now.getTime() - REFUND_RECONCILE_AFTER_MS),
    };
  } else {
    // Fresh claim: never started, or a previous attempt definitively failed.
    // Legacy rows without the field are treated as "none".
    claimFilter.$or = [
      { refundStatus: { $in: ["none", "failed"] } },
      { refundStatus: { $exists: false } },
    ];
  }

  const claimed = await Payment.findOneAndUpdate(
    claimFilter,
    {
      $set: {
        refundStatus: "processing",
        refundRequestedAt: now,
        refundRequestedBy: new Types.ObjectId(admin._id),
        refundAmount: payment.amount,
        refundFailureReason: null,
        refundFailedAt: null,
      },
    },
    { returnDocument: "after", runValidators: true },
  ).lean<PaymentDocument | null>();

  if (!claimed) {
    const latest = await Payment.findById(payment._id)
      .select("status refundStatus")
      .lean<Pick<PaymentDocument, "status" | "refundStatus"> | null>();
    if (latest?.status === "refunded" || latest?.refundStatus === "succeeded") {
      throw new ConflictError("Payment has already been refunded", {
        refundStatus: "succeeded",
        paymentStatus: "refunded",
      });
    }
    if (latest?.refundStatus === "processing") {
      throw new ConflictError("A refund is already in progress for this payment", {
        refundStatus: "processing",
        paymentStatus: latest.status,
      });
    }
    throw new ConflictError("Payment is no longer eligible for a refund", {
      refundStatus: latest?.refundStatus ?? "none",
      paymentStatus: latest?.status ?? "unknown",
    });
  }

  const paymentIntentId = String(payment.providerPaymentIntentId);
  const minorAmount = Math.round(payment.amount * 100);
  const idempotencyKey = `${REFUND_IDEMPOTENCY_PREFIX}${String(payment._id)}`;

  let refund: StripeRefundResult;
  try {
    const gateway = getStripeGateway();
    refund = await gateway.createRefund(
      {
        paymentIntentId,
        amount: minorAmount,
        metadata: {
          paymentId: String(payment._id),
          orderId: String(payment.orderId),
        },
      },
      idempotencyKey,
    );
  } catch (error) {
    if (isDefinitiveStripeRejection(error)) {
      console.error(
        `[refund] Stripe rejected refund for payment ${String(payment._id)}: ${errorText(error)}`,
      );
      await Payment.updateOne(
        { _id: payment._id, status: "paid", refundStatus: "processing" },
        {
          $set: {
            refundStatus: "failed",
            refundFailedAt: new Date(),
            refundFailureReason: "stripe_rejected_refund",
          },
        },
      );
      return {
        outcome: "failed",
        message: "Stripe rejected the refund request. The payment was not refunded.",
        refundStatus: "failed",
        paymentStatus: "paid",
      };
    }

    // Timeout / network / 5xx / unknown: preserve `processing` — the refund may
    // have been created. A retry replays the SAME idempotency key later.
    console.error(
      `[refund] Uncertain Stripe outcome for payment ${String(payment._id)}: ${errorText(error)}`,
    );
    return {
      outcome: "processing",
      message:
        "Stripe has not confirmed the refund yet. The payment remains marked as processing; retry reconciliation later or wait for Stripe's webhook.",
      refundStatus: "processing",
      paymentStatus: "paid",
    };
  }

  const refundId =
    typeof refund.id === "string" && refund.id.trim().length > 0 ? refund.id.trim() : null;
  const currencyMatches =
    typeof refund.currency === "string" &&
    refund.currency.toLowerCase() === payment.currency.toLowerCase();
  const amountMatches = refund.amount === minorAmount;

  if (!refundId || !currencyMatches || !amountMatches) {
    // Never treat a partial/mismatched refund as a full refund.
    await Payment.updateOne(
      { _id: payment._id, status: "paid", refundStatus: { $ne: "succeeded" } },
      {
        $set: {
          ...(refundId ? { refundId } : {}),
          refundAmount: payment.amount,
          requiresManualReview: true,
          manualReviewReason:
            "Stripe returned a refund that does not match the full payment amount/currency; manual reconciliation required.",
        },
      },
    ).catch(() => undefined);
    return {
      outcome: "processing",
      message:
        "Stripe returned a partial or mismatched refund. The payment was not marked refunded and has been flagged for manual review.",
      refundStatus: "processing",
      paymentStatus: "paid",
    };
  }

  const stripeStatus = (refund.status ?? "").toLowerCase();

  if (stripeStatus === "succeeded") {
    await finalizeFullRefund({
      paymentId: payment._id,
      refundId,
      source: "api",
    });
    // If the webhook won the race and finalized before this API response was
    // stored without a refund id, backfill the Stripe refund identifier.
    await Payment.updateOne(
      { _id: payment._id, refundId: null },
      { $set: { refundId } },
    ).catch(() => undefined);
    const latest = await Payment.findById(payment._id)
      .select("status refundStatus")
      .lean<Pick<PaymentDocument, "status" | "refundStatus"> | null>();
    if (latest?.status === "refunded" && latest.refundStatus === "succeeded") {
      return {
        outcome: "succeeded",
        message: "Refund completed. The payment and order are marked refunded.",
        refundStatus: "succeeded",
        paymentStatus: "refunded",
      };
    }
    return {
      outcome: "processing",
      message:
        "Stripe accepted the refund but final confirmation is still pending. The payment will update when Stripe confirms.",
      refundStatus: "processing",
      paymentStatus: "paid",
    };
  }

  if (stripeStatus === "failed" || stripeStatus === "canceled") {
    await Payment.updateOne(
      { _id: payment._id, status: "paid", refundStatus: "processing" },
      {
        $set: {
          refundStatus: "failed",
          refundFailedAt: new Date(),
          refundFailureReason: "stripe_refund_failed",
          refundId,
        },
      },
    );
    return {
      outcome: "failed",
      message: "Stripe reported that the refund failed. The payment was not refunded.",
      refundStatus: "failed",
      paymentStatus: "paid",
    };
  }

  // `pending` (or any unrecognized non-terminal status): store the identifier
  // and wait for Stripe's authoritative confirmation before marking refunded.
  await Payment.updateOne(
    { _id: payment._id, status: "paid", refundStatus: { $ne: "succeeded" } },
    {
      $set: {
        refundId,
        refundAmount: payment.amount,
      },
    },
  );
  return {
    outcome: "processing",
    message:
      "Refund request accepted by Stripe and is pending confirmation. The payment will update when Stripe confirms the refund.",
    refundStatus: "processing",
    paymentStatus: "paid",
  };
}

/**
 * Records a Stripe-reported partial/mismatched refund safely: never marks the
 * payment/order refunded, records the event id for dedup, and flags the
 * payment for administrator review.
 */
export async function flagRefundManualReview(params: {
  paymentId: Types.ObjectId;
  eventId: string;
  refundId?: string | null;
  reason: string;
  recordRefundId?: boolean;
}): Promise<boolean> {
  const set: Record<string, unknown> = {
    requiresManualReview: true,
    manualReviewReason: params.reason,
    lastEventId: params.eventId,
  };
  if (params.recordRefundId && params.refundId) set.refundId = params.refundId;

  const updated = await Payment.findOneAndUpdate(
    {
      _id: params.paymentId,
      status: "paid",
      refundStatus: { $ne: "succeeded" },
      processedEventIds: { $ne: params.eventId },
    },
    {
      $set: set,
      $addToSet: { processedEventIds: params.eventId },
    },
    { returnDocument: "after", runValidators: true },
  ).lean();
  return Boolean(updated);
}

/** Records a pending refund webhook event (stores refund id, awaits confirmation). */
export async function recordPendingRefundEvent(params: {
  paymentId: Types.ObjectId;
  eventId: string;
  refundId: string;
  paymentAmount: number;
}): Promise<boolean> {
  const updated = await Payment.findOneAndUpdate(
    {
      _id: params.paymentId,
      status: "paid",
      // Never resurrect a refund that already failed or succeeded out of order.
      refundStatus: { $nin: ["succeeded", "failed"] },
      processedEventIds: { $ne: params.eventId },
    },
    {
      $set: {
        refundStatus: "processing",
        refundId: params.refundId,
        refundAmount: params.paymentAmount,
        lastEventId: params.eventId,
      },
      $addToSet: { processedEventIds: params.eventId },
    },
    { returnDocument: "after", runValidators: true },
  ).lean();
  return Boolean(updated);
}

/** Records a failed/canceled refund webhook event; payment stays `paid`. */
export async function recordFailedRefundEvent(params: {
  paymentId: Types.ObjectId;
  eventId: string;
  refundId: string | null;
}): Promise<boolean> {
  const set: Record<string, unknown> = {
    refundStatus: "failed",
    refundFailedAt: new Date(),
    refundFailureReason: "stripe_refund_failed",
    lastEventId: params.eventId,
  };
  if (params.refundId) set.refundId = params.refundId;

  const updated = await Payment.findOneAndUpdate(
    {
      _id: params.paymentId,
      status: "paid",
      refundStatus: { $ne: "succeeded" },
      processedEventIds: { $ne: params.eventId },
    },
    {
      $set: set,
      $addToSet: { processedEventIds: params.eventId },
    },
    { returnDocument: "after", runValidators: true },
  ).lean();
  return Boolean(updated);
}
