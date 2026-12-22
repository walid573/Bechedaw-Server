import type { Types } from "mongoose";
import type { OrderStatus } from "../models/order.ts";
import type { PaymentDocument, RefundStatus } from "../models/payment.ts";

/** Stable idempotency key prefix for a payment's full refund. */
export const REFUND_IDEMPOTENCY_PREFIX = "refund_";

/**
 * If a refund claim stays in `processing` without a confirmed outcome (e.g.
 * Stripe timed out), an administrator may safely replay the SAME idempotency
 * key after this cooldown. This never creates a second refund: Stripe returns
 * the original refund for the key, or executes it if the first call never
 * reached Stripe.
 */
export const REFUND_RECONCILE_AFTER_MS = 2 * 60 * 1000;

export type RefundPolicyPayment = Pick<
  PaymentDocument,
  | "_id"
  | "status"
  | "provider"
  | "providerPaymentIntentId"
  | "amount"
  | "currency"
  | "refundStatus"
  | "refundRequestedAt"
  | "requiresManualReview"
>;

export type RefundPolicyOrder = {
  _id: Types.ObjectId;
  status: OrderStatus;
  paymentId?: Types.ObjectId | null;
  amount: number;
  currency: string;
};

export interface RefundEligibility {
  eligible: boolean;
  /** Safe, admin-facing explanation when not eligible. */
  reason: string | null;
  /** True when `processing` is stale and a same-key retry is permitted. */
  reconciliation: boolean;
}

export function effectiveRefundStatus(payment: {
  refundStatus?: RefundStatus | null;
}): RefundStatus {
  return payment.refundStatus ?? "none";
}

/**
 * Server-authoritative refund eligibility for a full refund. Used both to
 * decorate admin DTOs and to guard the refund endpoint — the UI never decides.
 */
export function evaluateRefundEligibility(
  payment: RefundPolicyPayment,
  order: RefundPolicyOrder | null,
  now: Date = new Date(),
): RefundEligibility {
  const refundStatus = effectiveRefundStatus(payment);
  const no = (reason: string): RefundEligibility => ({
    eligible: false,
    reason,
    reconciliation: false,
  });

  if (payment.status === "refunded" || refundStatus === "succeeded") {
    return no("Payment has already been refunded.");
  }
  if (payment.status !== "paid") {
    return no(
      `Only paid payments can be refunded (current payment status: ${payment.status}).`,
    );
  }
  if (payment.provider !== "stripe") {
    return no("Only Stripe payments can be refunded.");
  }
  if (
    typeof payment.providerPaymentIntentId !== "string" ||
    payment.providerPaymentIntentId.trim().length === 0
  ) {
    return no("Payment has no Stripe PaymentIntent to refund.");
  }
  if (
    typeof payment.amount !== "number" ||
    !Number.isFinite(payment.amount) ||
    payment.amount <= 0
  ) {
    return no("Payment amount is invalid for a refund.");
  }

  if (!order) {
    return no("Associated order not found.");
  }
  if (order.paymentId && String(order.paymentId) !== String(payment._id)) {
    return no("Payment is not the linked payment for this order.");
  }
  if (
    order.currency.toUpperCase() !== payment.currency.toUpperCase() ||
    Math.round(order.amount * 100) !== Math.round(payment.amount * 100)
  ) {
    return no("Payment amount or currency does not match the associated order.");
  }
  if (order.status === "refunded") {
    return no("Order is already marked refunded.");
  }

  if (refundStatus === "processing") {
    const requestedAt =
      payment.refundRequestedAt instanceof Date
        ? payment.refundRequestedAt
        : payment.refundRequestedAt
          ? new Date(payment.refundRequestedAt)
          : null;
    const stale =
      requestedAt !== null &&
      !Number.isNaN(requestedAt.getTime()) &&
      now.getTime() - requestedAt.getTime() >= REFUND_RECONCILE_AFTER_MS;
    if (stale) {
      return { eligible: true, reason: null, reconciliation: true };
    }
    return no("Refund is already being processed by Stripe.");
  }

  // "none" or "failed" — a failed attempt may be retried with the same key.
  return { eligible: true, reason: null, reconciliation: false };
}
