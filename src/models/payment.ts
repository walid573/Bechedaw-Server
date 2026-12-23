import mongoose, { Schema, model, type Model } from "mongoose";

export const PAYMENT_STATUSES = [
  "pending",
  "paid",
  "failed",
  "expired",
  "refunded",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * Internal refund lifecycle (Milestone 3 Phase 2). Kept separate from
 * `Payment.status` so a payment is never marked `refunded` until Stripe
 * authoritatively confirms a full refund.
 */
export const REFUND_STATUSES = ["none", "processing", "succeeded", "failed"] as const;

export type RefundStatus = (typeof REFUND_STATUSES)[number];

export interface PaymentDocument {
  _id: mongoose.Types.ObjectId;
  orderId: mongoose.Types.ObjectId;
  buyerId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  listingId: mongoose.Types.ObjectId;
  provider: "stripe";
  providerSessionId: string;
  providerPaymentIntentId: string | null;
  lastEventId: string | null;
  processedEventIds: string[];
  /** Major unit (BDT) copied from `orders.amount`. */
  amount: number;
  currency: string;
  status: PaymentStatus;
  expiresAt: Date | null;
  paidAt: Date | null;
  failedAt: Date | null;
  refundedAt: Date | null;
  failureReason: string | null;
  requiresManualReview: boolean;
  manualReviewReason: string | null;
  manualReviewResolvedAt: Date | null;
  /** Refund lifecycle state; absent on legacy rows (treated as "none"). */
  refundStatus?: RefundStatus;
  /** Stripe refund identifier (`re_...`); unique partial when a string. */
  refundId: string | null;
  /** Server-derived full refund amount in major units (BDT), copied from `amount`. */
  refundAmount: number | null;
  /** When an admin claimed the refund operation. */
  refundRequestedAt: Date | null;
  /** Admin who requested the refund (audit trail). */
  refundRequestedBy: mongoose.Types.ObjectId | null;
  refundFailedAt: Date | null;
  /** Safe internal failure code — never raw provider error text. */
  refundFailureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PaymentModel = Model<PaymentDocument>;

/** Mongoose schema for the `payments` collection (doc 03 §3.5). */
const paymentSchema = new Schema<PaymentDocument, PaymentModel>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
    },
    buyerId: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      required: true,
    },
    sellerId: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      required: true,
    },
    listingId: {
      type: Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
    },
    provider: {
      type: String,
      enum: ["stripe"],
      required: true,
      default: "stripe",
    },
    providerSessionId: {
      type: String,
      required: true,
      trim: true,
    },
    providerPaymentIntentId: {
      type: String,
      default: null,
    },
    lastEventId: {
      type: String,
      default: null,
    },
    processedEventIds: {
      type: [String],
      default: [],
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      required: true,
      default: "BDT",
    },
    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      required: true,
      default: "pending",
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
    },
    requiresManualReview: {
      type: Boolean,
      required: true,
      default: false,
    },
    manualReviewReason: {
      type: String,
      default: null,
    },
    manualReviewResolvedAt: {
      type: Date,
      default: null,
    },
    refundStatus: {
      type: String,
      enum: REFUND_STATUSES,
      default: "none",
    },
    refundId: {
      type: String,
      default: null,
    },
    refundAmount: {
      type: Number,
      default: null,
      min: 0,
    },
    refundRequestedAt: {
      type: Date,
      default: null,
    },
    refundRequestedBy: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      default: null,
    },
    refundFailedAt: {
      type: Date,
      default: null,
    },
    refundFailureReason: {
      type: String,
      default: null,
    },
  },
  { timestamps: true, collection: "payments" },
);

// Indexes per doc 03 §3.5:
// - One payment record per Stripe Checkout Session.
paymentSchema.index({ providerSessionId: 1 }, { unique: true });

// - One payment record per PaymentIntent once linked (nulls excluded).
paymentSchema.index(
  { providerPaymentIntentId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerPaymentIntentId: { $type: "string" } },
    name: "payment_intent_unique",
  },
);

// - At most one active pending payment per order.
paymentSchema.index(
  { orderId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "pending" },
    name: "one_pending_payment_per_order",
  },
);

// - At most one successful paid payment per order.
paymentSchema.index(
  { orderId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "paid" },
    name: "one_paid_payment_per_order",
  },
);

// - Supporting non-unique indexes (note: never add a unique multikey index on processedEventIds).
paymentSchema.index({ buyerId: 1 });
paymentSchema.index({ listingId: 1 });
paymentSchema.index({ status: 1 });
paymentSchema.index({ createdAt: -1 });

// Admin payments queue: status/date-range filtering with sorted pagination,
// and the manual-review queue. Neither duplicates the single-field indexes
// above nor the partial-unique orderId indexes.
paymentSchema.index({ status: 1, createdAt: -1 }, { name: "status_createdAt" });
paymentSchema.index(
  { requiresManualReview: 1, createdAt: -1 },
  { name: "requiresManualReview_createdAt" },
);
// General orderId lookups; existing orderId indexes are partial + unique only
// for pending/paid payments.
paymentSchema.index({ orderId: 1 }, { name: "orderId_all" });

// Refund safeguards (Milestone 3 Phase 2): one stored payment can reference at
// most one Stripe refund id; nulls are excluded. Refund-status filtering in the
// admin payments queue uses a compound index mirroring status_createdAt.
paymentSchema.index(
  { refundId: 1 },
  {
    unique: true,
    partialFilterExpression: { refundId: { $type: "string" } },
    name: "refund_id_unique",
  },
);
paymentSchema.index({ refundStatus: 1, createdAt: -1 }, { name: "refundStatus_createdAt" });
// Seller revenue aggregation: filter by sellerId + paid status + refund lifecycle
// (aggregateSellerPaidSales). Not a duplicate of the single-field indexes above.
paymentSchema.index(
  { sellerId: 1, status: 1, refundStatus: 1 },
  { name: "sellerId_status_refundStatus" },
);

export const Payment = model<PaymentDocument, PaymentModel>(
  "Payment",
  paymentSchema,
  "payments",
) as PaymentModel;

export default Payment;
