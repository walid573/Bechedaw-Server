import mongoose, { Schema, model, type Model } from "mongoose";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Immutable shipping-address snapshot captured on the order at creation
 * time. Never read dynamically from the buyer's profile. Exposed only to
 * the owning buyer, the fulfilling seller, and admins (see order DTOs).
 */
export interface ShippingAddress {
  /** Recipient full name. */
  recipientName: string;
  /** Recipient phone number. */
  phone: string;
  /** Street address details. */
  streetAddress: string;
  /** City. */
  city: string;
  /** District. */
  district: string;
  /** Postal code (optional). */
  postalCode: string | null;
  /** Additional delivery instructions (optional). */
  deliveryInstructions: string | null;
}

export interface OrderDocument {
  _id: mongoose.Types.ObjectId;
  /** Human-readable order number, e.g. "ORD-8421". Unique across all orders. */
  orderNumber: string;
  buyerId: mongoose.Types.ObjectId;
  /** Denormalised from the listing at order time. */
  sellerId: mongoose.Types.ObjectId;
  listingId: mongoose.Types.ObjectId;
  /** Server-side price snapshot; never taken from the client. */
  amount: number;
  currency: string;
  status: OrderStatus;
  /** Snapshot captured at order creation (absent on legacy pre-address orders). */
  shippingAddress?: ShippingAddress | null;
  paymentId: mongoose.Types.ObjectId | null;
  paidAt: Date | null;
  confirmedAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  /** Set when a confirmed full refund transitions the order to `refunded`. */
  refundedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type OrderModel = Model<OrderDocument>;

/** Mongoose schema for the `orders` collection (doc 03 §3.4). */
const shippingAddressSchema = new Schema<ShippingAddress>(
  {
    recipientName: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    phone: { type: String, required: true, trim: true, maxlength: 24 },
    streetAddress: { type: String, required: true, trim: true, minlength: 3, maxlength: 300 },
    city: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
    district: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
    postalCode: { type: String, default: null, trim: true, maxlength: 20 },
    deliveryInstructions: { type: String, default: null, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const orderSchema = new Schema<OrderDocument, OrderModel>(
  {
    orderNumber: {
      type: String,
      required: true,
      trim: true,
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
      enum: ORDER_STATUSES,
      required: true,
      default: "pending",
    },
    shippingAddress: {
      type: shippingAddressSchema,
      default: undefined,
    },
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
    shippedAt: {
      type: Date,
      default: null,
    },
    deliveredAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true, collection: "orders" },
);

// Indexes per doc 03 §3.4.
orderSchema.index({ orderNumber: 1 }, { unique: true });
orderSchema.index({ buyerId: 1 });
orderSchema.index({ sellerId: 1 });
orderSchema.index({ listingId: 1 });
orderSchema.index({ status: 1 });
// Admin order queue: filter by status + createdAt range, then sort/paginate.
// Not a duplicate of the single-field status/createdAt indexes above.
orderSchema.index({ status: 1, createdAt: -1 }, { name: "status_createdAt" });
// paymentId is optional and stored as null until a payment is linked; a
// partial index keeps it unique only for real ObjectId values.
orderSchema.index(
  { paymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { paymentId: { $type: "objectId" } },
    name: "linked_payment_unique",
  },
);
// Seller dashboard: filter by sellerId + status for monthly revenue trend,
// pending shipments and total-orders KPI. Not a duplicate of the single-field
// sellerId/status indexes above.
orderSchema.index({ sellerId: 1, status: 1 }, { name: "sellerId_status" });
orderSchema.index({ createdAt: -1 });
// Guard: at most one active (pending) order per listing.
orderSchema.index(
  { listingId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "pending" },
    name: "one_pending_order_per_listing",
  },
);

export const Order = model<OrderDocument, OrderModel>(
  "Order",
  orderSchema,
  "orders",
) as OrderModel;

export default Order;
