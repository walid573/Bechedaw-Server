import { Types } from "mongoose";
import { getStripeCheckoutUrls, getStripeGateway } from "../config/stripe";
import { Listing } from "../models/listing";
import { Order } from "../models/order";
import { Payment } from "../models/payment";
import {
  ConflictError,
  InvalidOrderError,
  NotApprovedError,
  NotFoundError,
  ProviderError,
  ValidationError,
} from "../shared/http/errors";
import { type AuthUser } from "../shared/middleware/auth";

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
  const order = await Order.findById(orderId).lean();
  if (!order || String(order.buyerId) !== buyer._id) {
    throw new NotFoundError("Order");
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
      const retrieved = await gateway.retrieveCheckoutSession(
        existingPending.providerSessionId,
      );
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
    const message =
      error instanceof Error ? error.message : "Stripe checkout creation failed";
    throw new ProviderError(`Stripe error: ${message}`);
  }

  if (!session.url) {
    throw new ProviderError("Stripe did not return a Checkout Session URL");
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
    });
  } catch (error) {
    // Best-effort expire the newly created Stripe Checkout Session on ANY
    // Payment.create failure so an orphaned session never remains open.
    try {
      await gateway.expireCheckoutSession(session.id);
    } catch (cleanupError) {
      const cleanupMessage =
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      console.error(
        `[payment] Failed to expire orphaned Stripe session ${session.id}: ${cleanupMessage}`,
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
