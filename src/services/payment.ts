import { Types } from "mongoose";
import { getStripeCheckoutUrls, getStripeGateway } from "../config/stripe.ts";
import { Listing } from "../models/listing.ts";
import { Order } from "../models/order.ts";
import { Payment } from "../models/payment.ts";
import {
  ConflictError,
  InvalidOrderError,
  NotApprovedError,
  NotFoundError,
  PROVIDER_PUBLIC_MESSAGES,
  ProviderError,
  ValidationError,
  formatProviderErrorForLog,
} from "../shared/http/errors.ts";
import { type AuthUser } from "../shared/middleware/auth.ts";
import { expireOrderIfStale } from "./order.ts";

export interface CheckoutSessionDto {
  paymentId: string;
  sessionId: string;
  sessionUrl: string;
  expiresAt: string | null;
}

export interface CreateCheckoutSessionResult {
  dto: CheckoutSessionDto;
  reused: boolean;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Creates (or reuses an open) Stripe Checkout Session for an existing
 * `pending` order owned by `buyer`.
 *
 * - Never trusts client-supplied amount or currency; reads both from MongoDB.
 * - Converts BDT to paisa (`Math.round(order.amount * 100)`) for Stripe.
 * - Uses a unique per-attempt idempotency key so retries after expiry/failure
 *   create a fresh session instead of replaying an expired one.
 * - Does NOT mark the order `paid` or the listing `sold` (owned by webhook).
 */
export async function createCheckoutSessionForOrder(
  orderId: string,
  buyer: AuthUser,
): Promise<CreateCheckoutSessionResult> {
  let order = await Order.findById(orderId).lean();
  if (!order || String(order.buyerId) !== buyer._id) {
    throw new NotFoundError("Order");
  }

  // Lazy 30-minute expiration: a stale unpaid order is cancelled (with its
  // pending payment expired) instead of receiving a fresh checkout session.
  // Paid-pending orders awaiting seller confirmation are never expired here.
  if (await expireOrderIfStale(order).catch(() => false)) {
    const refreshed = await Order.findById(order._id).lean();
    if (refreshed) order = refreshed;
  }

  if (order.status !== "pending") {
    throw new InvalidOrderError(
      `Order is ${order.status} and cannot initiate checkout`,
    );
  }

  const listing = await Listing.findById(order.listingId)
    .select("title status")
    .lean();
  if (!listing || listing.status !== "active") {
    throw new NotApprovedError(
      "Listing is no longer active and cannot be purchased",
    );
  }

  const paidExisting = await Payment.findOne({
    orderId: order._id,
    status: "paid",
  })
    .select("_id")
    .lean();
  if (paidExisting) {
    throw new ConflictError("This order already has a completed payment");
  }

  const gateway = getStripeGateway();

  // Check for an existing open pending payment attempt for this order.
  const existingPending = await Payment.findOne({
    orderId: order._id,
    status: "pending",
  }).lean();

  if (existingPending) {
    const nowMs = Date.now();
    const isLocallyExpired =
      existingPending.expiresAt !== null &&
      existingPending.expiresAt.getTime() <= nowMs;

    if (!isLocallyExpired) {
      let retrieved: {
        id: string;
        status: string | null;
        url: string | null;
        expires_at: number;
      };
      try {
        retrieved = await gateway.retrieveCheckoutSession(
          existingPending.providerSessionId,
        );
      } catch (error) {
        // Log the provider detail server-side only; return a fixed safe message.
        console.error(
          `[payment] Stripe checkout session retrieval failed: ${formatProviderErrorForLog(error)}`,
        );
        throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.payment);
      }
      if (retrieved.status === "open" && retrieved.url) {
        return {
          reused: true,
          dto: {
            paymentId: String(existingPending._id),
            sessionId: existingPending.providerSessionId,
            sessionUrl: retrieved.url,
            expiresAt: existingPending.expiresAt
              ? existingPending.expiresAt.toISOString()
              : null,
          },
        };
      }
    }

    // Existing pending session is expired — mark it expired so a fresh attempt can proceed.
    await Payment.updateOne(
      { _id: existingPending._id, status: "pending" },
      {
        $set: {
          status: "expired",
          failedAt: new Date(),
          failureReason: "session_expired",
        },
      },
    );
  }

  // Convert major BDT amount to minor unit (paisa) for Stripe.
  const unitAmount = Math.round(order.amount * 100);
  if (!Number.isFinite(unitAmount) || unitAmount <= 0) {
    throw new ValidationError("Order amount must be greater than zero");
  }

  const paymentId = new Types.ObjectId();
  const { successUrl, cancelUrl } = getStripeCheckoutUrls();
  const idempotencyKey = `checkout_${String(order._id)}_${String(paymentId)}`;

  let session;
  try {
    session = await gateway.createCheckoutSession(
      {
        mode: "payment",
        line_items: [
          {
            price_data: {
              currency: order.currency.toLowerCase(),
              unit_amount: unitAmount,
              product_data: {
                name: listing.title,
                description: `Bechedaw Order ${order.orderNumber}`,
              },
            },
            quantity: 1,
          },
        ],
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference_id: String(order._id),
        metadata: {
          orderId: String(order._id),
          paymentId: String(paymentId),
          listingId: String(order.listingId),
        },
      },
      idempotencyKey,
    );
  } catch (error) {
    // Never forward raw Stripe SDK messages to clients. Log a redacted detail
    // server-side only and return the fixed client-safe payment message.
    console.error(
      `[payment] Stripe checkout session creation failed: ${formatProviderErrorForLog(error)}`,
    );
    throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.payment);
  }

  if (!session.url) {
    console.error("[payment] Stripe checkout session returned without a URL");
    throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.payment);
  }

  const expiresAt = session.expires_at
    ? new Date(session.expires_at * 1000)
    : null;

  try {
    await Payment.create({
      _id: paymentId,
      orderId: order._id,
      buyerId: order.buyerId,
      sellerId: order.sellerId,
      listingId: order.listingId,
      provider: "stripe",
      providerSessionId: session.id,
      providerPaymentIntentId: null,
      lastEventId: null,
      processedEventIds: [],
      amount: order.amount,
      currency: order.currency,
      status: "pending",
      expiresAt,
      paidAt: null,
      failedAt: null,
      refundedAt: null,
      failureReason: null,
      requiresManualReview: false,
      manualReviewReason: null,
      manualReviewResolvedAt: null,
      refundStatus: "none",
      refundId: null,
      refundAmount: null,
      refundRequestedAt: null,
      refundRequestedBy: null,
      refundFailedAt: null,
      refundFailureReason: null,
    });
  } catch (error) {
    // Best-effort expire the newly created Stripe Checkout Session on ANY
    // Payment.create failure so an orphaned session never remains open.
    try {
      await gateway.expireCheckoutSession(session.id);
    } catch (cleanupError) {
      console.error(
        `[payment] Failed to expire orphaned Stripe session ${session.id}: ${formatProviderErrorForLog(cleanupError)}`,
      );
    }

    if (isDuplicateKeyError(error)) {
      throw new ConflictError(
        "A checkout session is already pending for this order",
      );
    }
    throw error;
  }

  return {
    reused: false,
    dto: {
      paymentId: String(paymentId),
      sessionId: session.id,
      sessionUrl: session.url,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
    },
  };
}
