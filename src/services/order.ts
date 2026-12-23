import { randomBytes } from "node:crypto";
import { Types } from "mongoose";
import { Category } from "../models/category.ts";
import { Listing } from "../models/listing.ts";
import { Order, ORDER_STATUSES, type OrderDocument, type OrderStatus, type ShippingAddress } from "../models/order.ts";
import { Payment, type PaymentStatus } from "../models/payment.ts";
import { UserProfile } from "../models/user.ts";
import {
  createPaginationMeta,
  type PaginationMeta,
} from "../shared/http/envelope.ts";
import {
  ConflictError,
  ForbiddenError,
  NotApprovedError,
  NotFoundError,
} from "../shared/http/errors.ts";
import { type AuthUser } from "../shared/middleware/auth.ts";
import { createNotification, NotificationType } from "./notifications.ts";
import { getStripeGateway } from "../config/stripe.ts";

export { ORDER_STATUSES, type OrderStatus, type ShippingAddress };
export type { PaymentStatus };

const LISTING_PLACEHOLDER_IMAGE = "/listing-placeholder.svg";
const MAX_ORDER_NUMBER_ATTEMPTS = 5;

/**
 * Unpaid `pending` orders expire after 30 minutes. Enforced lazily on the
 * server at every relevant order/checkout read or write (no in-memory
 * scheduler): an expired order becomes `cancelled`, its pending payment
 * becomes `expired`, and its listing is released.
 */
export const ORDER_EXPIRY_MS = 30 * 60 * 1000;

export interface OrderListingDto {
  id: string;
  title: string;
  category: string | null;
  image: string;
  imageAlt: string;
  publicId: string | null;
}

export interface OrderPartyDto {
  id: string;
  name: string;
}

export interface ShippingAddressDto {
  recipientName: string;
  phone: string;
  streetAddress: string;
  city: string;
  district: string;
  postalCode: string | null;
  deliveryInstructions: string | null;
}

export interface BuyerOrderDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  /** Separate payment lifecycle state (null until a payment attempt exists). */
  paymentStatus: PaymentStatus | null;
  amount: number;
  currency: string;
  paymentId: string | null;
  placedAt: string;
  paidAt: string | null;
  confirmedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  refundedAt: string | null;
  listing: OrderListingDto;
  seller: OrderPartyDto;
}

export interface OrderDetailDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  /** Separate payment lifecycle state (null until a payment attempt exists). */
  paymentStatus: PaymentStatus | null;
  amount: number;
  currency: string;
  paymentId: string | null;
  /** Immutable snapshot from creation; only buyer/seller/admin DTOs carry it. */
  shippingAddress: ShippingAddressDto | null;
  placedAt: string;
  paidAt: string | null;
  confirmedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  refundedAt: string | null;
  listing: OrderListingDto;
  buyer: OrderPartyDto;
  seller: OrderPartyDto;
}

export interface CancelledOrderPayload {
  id: string;
  orderNumber: string;
  status: "cancelled";
  cancelledAt: string;
}

export interface ConfirmedOrderPayload {
  id: string;
  orderNumber: string;
  status: "confirmed";
  confirmedAt: string;
}

export interface ShippedOrderPayload {
  id: string;
  orderNumber: string;
  status: "shipped";
  shippedAt: string;
}

export interface DeliveredOrderPayload {
  id: string;
  orderNumber: string;
  status: "delivered";
  deliveredAt: string;
}

/** Normalizes client shipping input into the stored snapshot shape. */
export function normalizeShippingAddress(input: ShippingAddress): ShippingAddress {
  const optional = (value: string | null | undefined): string | null => {
    const trimmed = (value ?? "").trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  return {
    recipientName: input.recipientName.trim(),
    phone: input.phone.trim(),
    streetAddress: input.streetAddress.trim(),
    city: input.city.trim(),
    district: input.district.trim(),
    postalCode: optional(input.postalCode),
    deliveryInstructions: optional(input.deliveryInstructions),
  };
}

/** Explicit allowlist mapper — the only place address fields leave the store. */
export function toShippingAddressDto(
  raw: ShippingAddress | null | undefined,
): ShippingAddressDto | null {
  if (!raw || typeof raw !== "object") return null;
  const text = (value: unknown): string =>
    typeof value === "string" ? value : "";
  const optional = (value: unknown): string | null =>
    typeof value === "string" && value.trim().length > 0 ? value : null;
  const recipientName = text(raw.recipientName);
  const phone = text(raw.phone);
  const streetAddress = text(raw.streetAddress);
  const city = text(raw.city);
  const district = text(raw.district);
  if (!recipientName || !phone || !streetAddress || !city || !district) return null;
  return {
    recipientName,
    phone,
    streetAddress,
    city,
    district,
    postalCode: optional(raw.postalCode),
    deliveryInstructions: optional(raw.deliveryInstructions),
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function primaryImage(images: string[] | undefined): string {
  if (Array.isArray(images) && images.length > 0 && images[0]) {
    return images[0];
  }
  return LISTING_PLACEHOLDER_IMAGE;
}

function uniqueObjectIds(ids: Types.ObjectId[]): Types.ObjectId[] {
  const seen = new Set<string>();
  const result: Types.ObjectId[] = [];
  for (const id of ids) {
    const key = String(id);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(id);
    }
  }
  return result;
}

/** Generates a cryptographically random, non-sequential order number. */
function generateOrderNumber(): string {
  return `ORD-${randomBytes(4).toString("hex").toUpperCase()}`;
}

interface MongoDuplicateError {
  code?: unknown;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
  message?: string;
}

function getDuplicateKeyType(
  error: unknown,
): "pending_listing" | "order_number" | "other" | null {
  if (!error || typeof error !== "object") return null;
  const err = error as MongoDuplicateError;
  if (err.code !== 11000) return null;

  const keyPattern = err.keyPattern ?? {};
  const keyValue = err.keyValue ?? {};
  const message = typeof err.message === "string" ? err.message : "";

  if (
    "listingId" in keyPattern ||
    "listingId" in keyValue ||
    message.includes("one_pending_order_per_listing")
  ) {
    return "pending_listing";
  }

  if (
    "orderNumber" in keyPattern ||
    "orderNumber" in keyValue ||
    message.includes("orderNumber")
  ) {
    return "order_number";
  }

  return "other";
}

function buildListingDto(
  listingId: Types.ObjectId,
  listing:
    | {
        _id: Types.ObjectId;
        title: string;
        status: string;
        categoryId: Types.ObjectId;
        images?: string[];
      }
    | undefined,
  categoryNameById: Map<string, string>,
): OrderListingDto {
  return {
    id: listing ? String(listing._id) : String(listingId),
    title: listing?.title ?? "Listing unavailable",
    category: listing ? (categoryNameById.get(String(listing.categoryId)) ?? null) : null,
    image: listing ? primaryImage(listing.images) : LISTING_PLACEHOLDER_IMAGE,
    imageAlt: listing?.title ?? "Listing unavailable",
    publicId: listing?.status === "active" ? String(listing._id) : null,
  };
}

/* ------------------------------------------------------------------ */
/* Lazy unpaid-order expiration                                       */
/* ------------------------------------------------------------------ */

type ExpirableOrder = Pick<
  OrderDocument,
  "_id" | "orderNumber" | "buyerId" | "sellerId" | "status" | "createdAt" | "paymentId"
>;

/**
 * Expires one stale unpaid `pending` order if still eligible. Race-proofing:
 * the atomic update is guarded by `status: "pending"` **and**
 * `paymentId: null` (the webhook sets `paymentId` when a payment succeeds),
 * and a fresh paid-payment check runs first — so a concurrently succeeding
 * payment blocks expiration, while an expiration that wins makes the late
 * webhook land in manual review instead of fulfilling. Stripe session expiry
 * is best-effort after the DB commit; its failure is logged generically and
 * never treated as proof of expiry. Notifications contain no address data.
 * Returns true when this call performed the expiration.
 */
export async function expireOrderIfStale(order: ExpirableOrder): Promise<boolean> {
  if (order.status !== "pending") return false;
  const createdAt =
    order.createdAt instanceof Date ? order.createdAt : new Date(order.createdAt);
  const now = new Date();
  if (Number.isNaN(createdAt.getTime()) || now.getTime() - createdAt.getTime() < ORDER_EXPIRY_MS) {
    return false;
  }

  const paidPayment = await Payment.findOne({ orderId: order._id, status: "paid" })
    .select("_id")
    .lean();
  if (paidPayment) return false;

  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: "pending", paymentId: null },
    { $set: { status: "cancelled", cancelledAt: now } },
    { returnDocument: "after", runValidators: true },
  ).lean<OrderDocument | null>();
  if (!updated) return false;

  const pendingPayments = await Payment.find({ orderId: order._id, status: "pending" })
    .select("providerSessionId")
    .lean<Array<{ providerSessionId?: string }>>();
  await Payment.updateMany(
    { orderId: order._id, status: "pending" },
    {
      $set: {
        status: "expired",
        failedAt: now,
        failureReason: "order_expired",
      },
    },
  );

  if (pendingPayments.length > 0) {
    try {
      const gateway = getStripeGateway();
      for (const pending of pendingPayments) {
        if (pending.providerSessionId) {
          await gateway.expireCheckoutSession(pending.providerSessionId);
        }
      }
    } catch {
      console.error("[order-expiry] Failed to expire open Stripe checkout session(s)");
    }
  }

  const title = "Order expired";
  const body = `Your order #${order.orderNumber} expired because payment was not completed within 30 minutes.`;
  await createNotification({
    userId: order.buyerId,
    type: NotificationType.ORDER_EXPIRED,
    title,
    body,
    relatedId: order._id,
  });
  await createNotification({
    userId: order.sellerId,
    type: NotificationType.ORDER_EXPIRED,
    title: `Order #${order.orderNumber} expired`,
    body: "The buyer's unpaid order expired after 30 minutes and the listing is available again.",
    relatedId: order._id,
  });

  return true;
}

/**
 * Lazily expires stale unpaid pending orders matching `filter` (bounded).
 * Called at the start of buyer/seller/admin order reads so lists and counts
 * never present expired orders as live pendings.
 */
export async function expireStalePendingOrders(
  filter: Record<string, unknown>,
  limit = 100,
): Promise<void> {
  const cutoff = new Date(Date.now() - ORDER_EXPIRY_MS);
  const stale = await Order.find({ ...filter, status: "pending", createdAt: { $lt: cutoff } })
    .select("_id orderNumber buyerId sellerId status createdAt paymentId listingId")
    .limit(limit)
    .lean<Array<ExpirableOrder & { listingId: Types.ObjectId }>>();
  for (const order of stale) {
    await expireOrderIfStale(order).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ */
/* Order creation                                                      */
/* ------------------------------------------------------------------ */

/**
 * Creates a single-listing `pending` order for the authenticated buyer.
 * - `buyerId` comes from `req.user._id`.
 * - `sellerId` and `amount` come from the database listing document.
 * - The listing stays `active`; payment verification in Milestone 4.10 owns
 *   the future `pending → paid` and listing `active → sold` transitions.
 * - Duplicate pending orders (including same-buyer retries) return 409.
 */
export async function createOrder(
  listingId: string,
  buyer: AuthUser,
  shippingAddress: ShippingAddress,
): Promise<OrderDetailDto> {
  const listing = await Listing.findById(listingId)
    .select("sellerId categoryId title status price images")
    .lean();

  if (!listing) {
    throw new NotFoundError("Listing", listingId);
  }

  if (listing.status !== "active") {
    throw new NotApprovedError(
      `Listing is not available for purchase (status: ${listing.status})`,
    );
  }

  if (String(listing.sellerId) === buyer._id) {
    throw new ForbiddenError("You cannot place an order on your own listing");
  }

  // Release the listing from a stale unpaid pending order (30-minute policy)
  // before attempting creation; a live pending order still blocks via the
  // one_pending_order_per_listing partial unique index below.
  const existingPending = await Order.findOne({
    listingId: new Types.ObjectId(String(listing._id)),
    status: "pending",
  })
    .select("_id orderNumber buyerId sellerId status createdAt paymentId listingId")
    .lean<ExpirableOrder | null>();
  if (existingPending) {
    await expireOrderIfStale(existingPending).catch(() => undefined);
  }

  const buyerObjectId = new Types.ObjectId(buyer._id);
  const sellerObjectId = new Types.ObjectId(String(listing.sellerId));
  const listingObjectId = new Types.ObjectId(String(listing._id));

  let created: OrderDocument | null = null;

  for (let attempt = 1; attempt <= MAX_ORDER_NUMBER_ATTEMPTS; attempt += 1) {
    const orderNumber = generateOrderNumber();
    try {
      const doc = await Order.create({
        orderNumber,
        buyerId: buyerObjectId,
        sellerId: sellerObjectId,
        listingId: listingObjectId,
        amount: listing.price,
        status: "pending",
        shippingAddress: normalizeShippingAddress(shippingAddress),
        paymentId: null,
        paidAt: null,
        confirmedAt: null,
        shippedAt: null,
        deliveredAt: null,
        cancelledAt: null,
        refundedAt: null,
      });
      created = doc.toObject() as OrderDocument;
      break;
    } catch (error) {
      const dupType = getDuplicateKeyType(error);
      if (dupType === "pending_listing") {
        throw new ConflictError(
          "An active pending order already exists for this listing",
        );
      }
      if (dupType === "order_number" && attempt < MAX_ORDER_NUMBER_ATTEMPTS) {
        continue;
      }
      throw error;
    }
  }

  if (!created) {
    throw new ConflictError("Could not generate a unique order number. Please retry.");
  }

  // Notify the seller that a new order was placed on their listing.
  // Best-effort: a failed notification never reverses a successful order creation.
  await createNotification({
    userId: sellerObjectId,
    type: NotificationType.NEW_ORDER,
    title: "New order received",
    body: `You have a new order for “${listing.title}” (Order #${created.orderNumber}).`,
    relatedId: created._id,
  });

  const [category, seller] = await Promise.all([
    Category.findById(listing.categoryId).select("name").lean(),
    UserProfile.findById(sellerObjectId).select("name").lean(),
  ]);
  const categoryMap = new Map<string, string>();
  if (category) categoryMap.set(String(category._id), category.name);

  return {
    id: String(created._id),
    orderNumber: created.orderNumber,
    status: created.status,
    paymentStatus: null,
    amount: created.amount,
    currency: created.currency,
    paymentId: created.paymentId ? String(created.paymentId) : null,
    shippingAddress: toShippingAddressDto(created.shippingAddress),
    placedAt: toIso(created.createdAt) ?? new Date().toISOString(),
    paidAt: toIso(created.paidAt),
    confirmedAt: toIso(created.confirmedAt),
    shippedAt: toIso(created.shippedAt),
    deliveredAt: toIso(created.deliveredAt),
    cancelledAt: toIso(created.cancelledAt),
    refundedAt: toIso(created.refundedAt),
    listing: buildListingDto(listingObjectId, listing, categoryMap),
    buyer: {
      id: buyer._id,
      name: buyer.name,
    },
    seller: {
      id: String(sellerObjectId),
      name: seller?.name ?? "Bechedaw seller",
    },
  };
}

/* ------------------------------------------------------------------ */
/* Buyer order listing                                                 */
/* ------------------------------------------------------------------ */

export interface BuyerOrderSummary {
  totalOrders: number;
  pendingOrders: number;
  confirmedOrders: number;
  shippedOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  refundedOrders: number;
  totalSpent: number;
}

/** Authoritative aggregation summary of all orders placed by `buyerId`. */
export async function getBuyerOrderSummary(
  buyerId: string,
): Promise<BuyerOrderSummary> {
  await expireStalePendingOrders({ buyerId: new Types.ObjectId(buyerId) });
  const rows = await Order.aggregate<{
    _id: OrderStatus;
    count: number;
    spent: number;
  }>([
    { $match: { buyerId: new Types.ObjectId(buyerId) } },
    {
      $group: {
        _id: "$status",
        count: { $sum: 1 },
        spent: {
          $sum: {
            $cond: [{ $in: ["$status", ["confirmed", "shipped", "delivered"]] }, "$amount", 0],
          },
        },
      },
    },
  ]);

  const counts: Record<OrderStatus, number> = {
    pending: 0,
    confirmed: 0,
    shipped: 0,
    delivered: 0,
    cancelled: 0,
    refunded: 0,
  };
  let totalOrders = 0;
  let totalSpent = 0;

  for (const row of rows) {
    if (row._id in counts) {
      counts[row._id] = row.count;
    }
    totalOrders += row.count;
    totalSpent += row.spent;
  }

  return {
    totalOrders,
    pendingOrders: counts.pending,
    confirmedOrders: counts.confirmed,
    shippedOrders: counts.shipped,
    deliveredOrders: counts.delivered,
    cancelledOrders: counts.cancelled,
    refundedOrders: counts.refunded,
    totalSpent,
  };
}

/** Paginated list of orders placed by the authenticated buyer. */
export async function listBuyerOrders(
  buyerId: string,
  options: { status?: OrderStatus; page: number; limit: number },
): Promise<{ data: BuyerOrderDto[]; meta: PaginationMeta }> {
  await expireStalePendingOrders({ buyerId: new Types.ObjectId(buyerId) });
  const filter: Record<string, unknown> = {
    buyerId: new Types.ObjectId(buyerId),
  };
  if (options.status) filter.status = options.status;

  const skip = (options.page - 1) * options.limit;
  const [total, docs] = await Promise.all([
    Order.countDocuments(filter),
    Order.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(options.limit)
      .lean<OrderDocument[]>(),
  ]);

  const listingDocs = await Listing.find({
    _id: { $in: uniqueObjectIds(docs.map((order) => order.listingId)) },
  })
    .select("title status categoryId images")
    .lean();
  const sellerDocs = await UserProfile.find({
    _id: { $in: uniqueObjectIds(docs.map((order) => order.sellerId)) },
  })
    .select("name")
    .lean<Array<{ _id: Types.ObjectId; name: string }>>();
  const categoryDocs = await Category.find({
    _id: { $in: uniqueObjectIds(listingDocs.map((listing) => listing.categoryId)) },
  })
    .select("name")
    .lean<Array<{ _id: Types.ObjectId; name: string }>>();
  const paymentDocs = await Payment.find({
    _id: {
      $in: uniqueObjectIds(
        docs
          .map((order) => order.paymentId)
          .filter((id): id is Types.ObjectId => !!id),
      ),
    },
  })
    .select("status")
    .lean<Array<{ _id: Types.ObjectId; status: PaymentStatus }>>();

  const listingById = new Map(listingDocs.map((l) => [String(l._id), l]));
  const sellerNameById = new Map(sellerDocs.map((s) => [String(s._id), s.name]));
  const categoryNameById = new Map(categoryDocs.map((c) => [String(c._id), c.name]));
  const paymentStatusById = new Map(paymentDocs.map((p) => [String(p._id), p.status]));

  const data: BuyerOrderDto[] = docs.map((order) => ({
    id: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentId
      ? (paymentStatusById.get(String(order.paymentId)) ?? null)
      : null,
    amount: order.amount,
    currency: order.currency,
    paymentId: order.paymentId ? String(order.paymentId) : null,
    placedAt: toIso(order.createdAt) ?? new Date(0).toISOString(),
    paidAt: toIso(order.paidAt),
    confirmedAt: toIso(order.confirmedAt),
    shippedAt: toIso(order.shippedAt),
    deliveredAt: toIso(order.deliveredAt),
    cancelledAt: toIso(order.cancelledAt),
    refundedAt: toIso(order.refundedAt),
    listing: buildListingDto(
      order.listingId,
      listingById.get(String(order.listingId)),
      categoryNameById,
    ),
    seller: {
      id: String(order.sellerId),
      name: sellerNameById.get(String(order.sellerId)) ?? "Bechedaw seller",
    },
  }));

  return {
    data,
    meta: createPaginationMeta(options.page, options.limit, total),
  };
}

/* ------------------------------------------------------------------ */
/* Order details                                                       */
/* ------------------------------------------------------------------ */

/**
 * Returns a single order if the caller is the buyer, the seller, or an admin.
 * Returns `404 NOT_FOUND` for both missing and unauthorized orders so order IDs
 * cannot be enumerated across users.
 */
export async function getOrderById(
  orderId: string,
  user: AuthUser,
): Promise<OrderDetailDto> {
  const fetched = await Order.findById(orderId).lean<OrderDocument | null>();
  if (!fetched) {
    throw new NotFoundError("Order");
  }

  const isBuyer = String(fetched.buyerId) === user._id;
  const isSeller = String(fetched.sellerId) === user._id;
  const isAdmin = user.role === "admin";

  if (!isBuyer && !isSeller && !isAdmin) {
    throw new NotFoundError("Order");
  }

  // Lazy expiration (authorized viewers only): a stale unpaid pending order
  // is cancelled on read so detail/list/checkout never act on it as live.
  let order = fetched;
  if (await expireOrderIfStale(order)) {
    const refreshed = await Order.findById(orderId).lean<OrderDocument | null>();
    if (refreshed) order = refreshed;
  }
  const paymentStatus = order.paymentId
    ? (
        await Payment.findById(order.paymentId)
          .select("status")
          .lean<{ status: PaymentStatus } | null>()
      )?.status ?? null
    : null;

  const [listing, users] = await Promise.all([
    Listing.findById(order.listingId)
      .select("title status categoryId images")
      .lean(),
    UserProfile.find({
      _id: { $in: uniqueObjectIds([order.buyerId, order.sellerId]) },
    })
      .select("name")
      .lean<Array<{ _id: Types.ObjectId; name: string }>>(),
  ]);

  const category = listing
    ? await Category.findById(listing.categoryId).select("name").lean()
    : null;
  const categoryMap = new Map<string, string>();
  if (category) categoryMap.set(String(category._id), category.name);
  const nameById = new Map(users.map((u) => [String(u._id), u.name]));

  return {
    id: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus,
    amount: order.amount,
    currency: order.currency,
    paymentId: order.paymentId ? String(order.paymentId) : null,
    shippingAddress: toShippingAddressDto(order.shippingAddress),
    placedAt: toIso(order.createdAt) ?? new Date(0).toISOString(),
    paidAt: toIso(order.paidAt),
    confirmedAt: toIso(order.confirmedAt),
    shippedAt: toIso(order.shippedAt),
    deliveredAt: toIso(order.deliveredAt),
    cancelledAt: toIso(order.cancelledAt),
    refundedAt: toIso(order.refundedAt),
    listing: buildListingDto(order.listingId, listing ?? undefined, categoryMap),
    buyer: {
      id: String(order.buyerId),
      name: nameById.get(String(order.buyerId)) ?? "Bechedaw buyer",
    },
    seller: {
      id: String(order.sellerId),
      name: nameById.get(String(order.sellerId)) ?? "Bechedaw seller",
    },
  };
}

/* ------------------------------------------------------------------ */
/* Buyer cancellation                                                  */
/* ------------------------------------------------------------------ */

/**
 * Atomically cancels an unpaid `pending` order belonging to the calling buyer.
 * Admins and sellers cannot cancel another user's order (returns 404).
 * Cancelling a non-`pending` order, or an order whose payment already
 * succeeded (even while the order is still `pending`, awaiting seller
 * confirmation), returns `409 CONFLICT`.
 * Leaves the listing status unchanged and releases `one_pending_order_per_listing`.
 */
export async function cancelOrder(
  orderId: string,
  user: AuthUser,
): Promise<CancelledOrderPayload> {
  const now = new Date();
  const buyerObjectId = new Types.ObjectId(user._id);
  const orderObjectId = new Types.ObjectId(orderId);

  // Lazy expiration first: a stale unpaid order is expired (with its own
  // buyer+seller notifications) instead of reported as a buyer cancellation.
  const peek = await Order.findById(orderId)
    .select("_id orderNumber buyerId sellerId status createdAt paymentId listingId")
    .lean<ExpirableOrder | null>();
  if (
    peek &&
    String(peek.buyerId) === user._id &&
    peek.status === "pending" &&
    (await expireOrderIfStale(peek))
  ) {
    const refreshed = await Order.findById(orderId)
      .select("_id orderNumber cancelledAt")
      .lean<Pick<OrderDocument, "_id" | "orderNumber" | "cancelledAt"> | null>();
    return {
      id: String(peek._id),
      orderNumber: peek.orderNumber,
      status: "cancelled",
      cancelledAt: toIso(refreshed?.cancelledAt) ?? now.toISOString(),
    };
  }

  // Authoritative payment check: an order is only buyer-cancellable while
  // unpaid. A successful payment keeps the order `pending` until the seller
  // confirms, so the order status alone is not sufficient — consult the
  // payments collection for every payment attempt on this order.
  const paidPayment = await Payment.findOne({
    orderId: orderObjectId,
    status: "paid",
  })
    .select("_id")
    .lean();
  if (paidPayment) {
    const current = await Order.findById(orderId)
      .select("buyerId status")
      .lean<Pick<OrderDocument, "buyerId" | "status"> | null>();
    if (!current || String(current.buyerId) !== user._id) {
      throw new NotFoundError("Order");
    }
    if (current.status !== "pending") {
      throw new ConflictError(
        `Order is already ${current.status} and cannot be cancelled`,
        { currentStatus: current.status },
      );
    }
    throw new ConflictError(
      "This order has already been paid and can no longer be cancelled",
      { currentStatus: current.status, paymentStatus: "paid" },
    );
  }

  const updated = await Order.findOneAndUpdate(
    {
      _id: orderId,
      buyerId: buyerObjectId,
      status: "pending",
      // Race guard: the payment webhook links `paymentId` atomically with a
      // successful payment. Requiring it to still be null means a buyer
      // cancellation can never win once a payment has been recorded, even if
      // the webhook committed between the paid-payment check above and this
      // update. The loser receives 409 below and no notification is sent.
      paymentId: null,
    },
    {
      $set: {
        status: "cancelled",
        cancelledAt: now,
      },
    },
    { returnDocument: "after", runValidators: true },
  ).lean<OrderDocument | null>();

  if (updated) {
    // Close out any open payment attempt: mark it expired and best-effort
    // expire the Stripe Checkout Session so it cannot be completed later.
    // A late genuine payment afterwards lands in manual review (webhook).
    const pendingPayments = await Payment.find({ orderId: updated._id, status: "pending" })
      .select("providerSessionId")
      .lean<Array<{ providerSessionId?: string }>>();
    if (pendingPayments.length > 0) {
      await Payment.updateMany(
        { orderId: updated._id, status: "pending" },
        {
          $set: {
            status: "expired",
            failedAt: now,
            failureReason: "order_cancelled",
          },
        },
      );
      try {
        const gateway = getStripeGateway();
        for (const pending of pendingPayments) {
          if (pending.providerSessionId) {
            await gateway.expireCheckoutSession(pending.providerSessionId);
          }
        }
      } catch {
        console.error("[order-cancel] Failed to expire open Stripe checkout session(s)");
      }
    }
    await createNotification({
      userId: updated.sellerId,
      type: NotificationType.ORDER_CANCELLED,
      title: "Order cancelled",
      body: `Order #${updated.orderNumber} was cancelled by the buyer before payment.`,
      relatedId: updated._id,
    }).catch(() => undefined);
    return {
      id: String(updated._id),
      orderNumber: updated.orderNumber,
      status: "cancelled",
      cancelledAt: toIso(updated.cancelledAt) ?? now.toISOString(),
    };
  }

  const existing = await Order.findById(orderId)
    .select("_id buyerId status paymentId")
    .lean<Pick<OrderDocument, "_id" | "buyerId" | "status" | "paymentId"> | null>();

  if (!existing || String(existing.buyerId) !== user._id) {
    throw new NotFoundError("Order");
  }

  if (existing.status === "pending") {
    // The atomic guard stopped the cancellation while the order was still
    // pending: a payment was linked and/or recorded as paid in the meantime.
    const concurrentPaid = existing.paymentId
      ? null
      : await Payment.findOne({ orderId: orderObjectId, status: "paid" })
          .select("_id")
          .lean();
    if (existing.paymentId || concurrentPaid) {
      throw new ConflictError(
        "This order has already been paid and can no longer be cancelled",
        { currentStatus: existing.status, paymentStatus: "paid" },
      );
    }
  }

  throw new ConflictError(
    `Order is already ${existing.status} and cannot be cancelled`,
    { currentStatus: existing.status },
  );
}

/* ------------------------------------------------------------------ */
/* Seller confirmation / shipment + buyer delivery confirmation        */
/* ------------------------------------------------------------------ */

async function runOrderTransaction<T>(
  transactional: (session: import("mongoose").ClientSession) => Promise<T>,
  compensating: () => Promise<T>,
): Promise<T> {
  const dbSession = await Order.startSession();
  try {
    let result: T | undefined;
    await dbSession.withTransaction(async () => {
      result = await transactional(dbSession);
    });
    return result as T;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    const message = error instanceof Error ? error.message : String(error);
    const unsupported =
      code === 20 ||
      message.includes("Transaction numbers are only allowed on a replica set member or mongos") ||
      message.includes("Transaction is not supported") ||
      message.includes("Transactions are not supported");
    if (!unsupported) throw error;
  } finally {
    await dbSession.endSession().catch(() => undefined);
  }
  return compensating();
}

interface TransitionPeek {
  _id: Types.ObjectId;
  orderNumber: string;
  buyerId: Types.ObjectId;
  sellerId: Types.ObjectId;
  listingId: Types.ObjectId;
  status: OrderStatus;
}

async function loadOrderPeek(orderId: string): Promise<TransitionPeek | null> {
  return Order.findById(orderId)
    .select("_id orderNumber buyerId sellerId listingId status")
    .lean<TransitionPeek | null>();
}

async function findPaidPayment(orderId: Types.ObjectId | string) {
  return Payment.findOne({ orderId, status: "paid" }).lean<{
    _id: Types.ObjectId;
    requiresManualReview: boolean;
  } | null>();
}

/**
 * Seller confirms a paid order (`pending → confirmed`) and commits the
 * listing to fulfillment (`active → sold`) in one transaction. Payment must
 * already be `paid` (webhook-verified) and must not be flagged for manual
 * review. Only the owning seller may confirm (403 otherwise; 404 missing).
 */
export async function confirmOrder(
  orderId: string,
  user: AuthUser,
): Promise<ConfirmedOrderPayload> {
  const existing = await loadOrderPeek(orderId);
  if (!existing) throw new NotFoundError("Order", orderId);
  if (String(existing.sellerId) !== user._id) {
    throw new ForbiddenError("Only the seller of this order can confirm it");
  }

  const paidPayment = await findPaidPayment(existing._id);
  if (!paidPayment) {
    throw new ConflictError("Order payment has not been completed", {
      currentStatus: existing.status,
    });
  }
  if (paidPayment.requiresManualReview) {
    throw new ConflictError(
      "Order payment requires manual review before it can be confirmed",
      { currentStatus: existing.status },
    );
  }

  const now = new Date();

  async function apply(session?: import("mongoose").ClientSession) {
    const updated = await Order.findOneAndUpdate(
      { _id: existing!._id, sellerId: new Types.ObjectId(user._id), status: "pending" },
      { $set: { status: "confirmed", confirmedAt: now } },
      { returnDocument: "after", runValidators: true, session: session ?? null },
    ).lean<OrderDocument | null>();

    if (!updated) {
      const latest = await Order.findById(existing!._id)
        .select("status")
        .session(session ?? null)
        .lean<Pick<OrderDocument, "status"> | null>();
      throw new ConflictError(
        "Order cannot be confirmed from its current status",
        { currentStatus: latest?.status ?? "missing" },
      );
    }

    try {
      const sold = await Listing.findOneAndUpdate(
        { _id: existing!.listingId, status: "active" },
        // A sold listing must never remain featured on the homepage.
        { $set: { status: "sold", isFeatured: false } },
        { returnDocument: "after", runValidators: true, session: session ?? null },
      ).lean();
      if (!sold) throw new ConflictError("Listing is no longer available to confirm");
    } catch (error) {
      if (!session) {
        await Order.updateOne(
          { _id: existing!._id, status: "confirmed" },
          { $set: { status: "pending", confirmedAt: null } },
        ).catch(() => undefined);
      }
      throw error;
    }

    return updated;
  }

  const updated = await runOrderTransaction(
    (session) => apply(session),
    () => apply(),
  );

  await createNotification({
    userId: updated.buyerId,
    type: NotificationType.ORDER_CONFIRMED,
    title: "Order confirmed",
    body: `Your order #${updated.orderNumber} has been confirmed by the seller.`,
    relatedId: updated._id,
  }).catch(() => undefined);

  return {
    id: String(updated._id),
    orderNumber: updated.orderNumber,
    status: "confirmed",
    confirmedAt: toIso(updated.confirmedAt) ?? now.toISOString(),
  };
}

/**
 * Seller ships a confirmed order (`confirmed → shipped`). Only the owning
 * seller may ship, and the order's payment must be `paid`.
 */
export async function shipOrder(
  orderId: string,
  user: AuthUser,
): Promise<ShippedOrderPayload> {
  const existing = await loadOrderPeek(orderId);
  if (!existing) throw new NotFoundError("Order", orderId);
  if (String(existing.sellerId) !== user._id) {
    throw new ForbiddenError("Only the seller of this order can ship it");
  }

  const paidPayment = await findPaidPayment(existing._id);
  if (!paidPayment || paidPayment.requiresManualReview) {
    throw new ConflictError("Order payment has not been completed", {
      currentStatus: existing.status,
    });
  }

  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: existing._id, sellerId: new Types.ObjectId(user._id), status: "confirmed" },
    { $set: { status: "shipped", shippedAt: now } },
    { returnDocument: "after", runValidators: true },
  ).lean<OrderDocument | null>();

  if (!updated) {
    const latest = await Order.findById(existing._id)
      .select("status")
      .lean<Pick<OrderDocument, "status"> | null>();
    throw new ConflictError(
      "Order cannot be shipped from its current status",
      { currentStatus: latest?.status ?? "missing" },
    );
  }

  await createNotification({
    userId: updated.buyerId,
    type: NotificationType.ORDER_SHIPPED,
    title: "Order shipped",
    body: `Your order #${updated.orderNumber} has been shipped by the seller.`,
    relatedId: updated._id,
  }).catch(() => undefined);

  return {
    id: String(updated._id),
    orderNumber: updated.orderNumber,
    status: "shipped",
    shippedAt: toIso(updated.shippedAt) ?? now.toISOString(),
  };
}

/**
 * Buyer confirms delivery of a shipped order (`shipped → delivered`). Only
 * the owning buyer may confirm (404-masked for everyone else, matching
 * cancelOrder); the payment must be `paid`. Review eligibility remains
 * gated on `delivered` server-side.
 */
export async function confirmDelivery(
  orderId: string,
  user: AuthUser,
): Promise<DeliveredOrderPayload> {
  const existing = await loadOrderPeek(orderId);
  if (!existing || String(existing.buyerId) !== user._id) {
    throw new NotFoundError("Order");
  }

  const paidPayment = await findPaidPayment(existing._id);
  if (!paidPayment) {
    throw new ConflictError("Order payment has not been completed", {
      currentStatus: existing.status,
    });
  }

  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: existing._id, buyerId: new Types.ObjectId(user._id), status: "shipped" },
    { $set: { status: "delivered", deliveredAt: now } },
    { returnDocument: "after", runValidators: true },
  ).lean<OrderDocument | null>();

  if (!updated) {
    const latest = await Order.findById(existing._id)
      .select("status")
      .lean<Pick<OrderDocument, "status"> | null>();
    throw new ConflictError(
      "Order cannot be marked delivered from its current status",
      { currentStatus: latest?.status ?? "missing" },
    );
  }

  await createNotification({
    userId: updated.sellerId,
    type: NotificationType.ORDER_DELIVERED,
    title: "Order delivered",
    body: `Order #${updated.orderNumber} was marked as delivered by the buyer.`,
    relatedId: updated._id,
  }).catch(() => undefined);

  return {
    id: String(updated._id),
    orderNumber: updated.orderNumber,
    status: "delivered",
    deliveredAt: toIso(updated.deliveredAt) ?? now.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Paid-order receipt (owning buyer only)                              */
/* ------------------------------------------------------------------ */

export interface OrderReceiptDto {
  brand: string;
  orderId: string;
  orderNumber: string;
  /** Stripe payment reference for the buyer's own transaction. */
  paymentReference: string | null;
  purchaseDate: string | null;
  productTitle: string;
  productPrice: number;
  totalPaid: number;
  currency: string;
  buyerName: string;
  sellerName: string;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
}

/**
 * Receipt data for a successfully paid order. Restricted to the owning
 * buyer (404-masked for everyone else, including the seller) and to orders
 * whose linked payment is `paid` — refunded/failed/expired payments have a
 * different `Payment.status` and never produce a receipt. Only names the
 * buyer already sees on the order detail are exposed (no emails/addresses).
 */
export async function getOrderReceipt(
  orderId: string,
  user: AuthUser,
): Promise<OrderReceiptDto> {
  const order = await Order.findById(orderId).lean<OrderDocument | null>();
  if (!order || String(order.buyerId) !== user._id) {
    throw new NotFoundError("Order");
  }

  // Authoritative paid-payment lookup (not the denormalised order fields):
  // the one-paid-payment-per-order index guarantees at most one match.
  const payment = await Payment.findOne({ orderId: order._id, status: "paid" })
    .select("amount currency status paidAt providerPaymentIntentId providerSessionId")
    .lean<{
      amount: number;
      currency: string;
      status: PaymentStatus;
      paidAt: Date | null;
      providerPaymentIntentId: string | null;
      providerSessionId: string;
    } | null>();
  if (!payment) {
    throw new ConflictError("A receipt is only available after a successful payment", {
      paymentStatus: null,
    });
  }

  const [listing, users] = await Promise.all([
    Listing.findById(order.listingId).select("title price").lean(),
    UserProfile.find({
      _id: { $in: uniqueObjectIds([order.buyerId, order.sellerId]) },
    })
      .select("name")
      .lean<Array<{ _id: Types.ObjectId; name: string }>>(),
  ]);
  const nameById = new Map(users.map((u) => [String(u._id), u.name]));

  return {
    brand: "Bechedaw",
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    paymentReference: payment.providerPaymentIntentId ?? payment.providerSessionId ?? null,
    purchaseDate: toIso(payment.paidAt) ?? toIso(order.paidAt),
    productTitle: listing?.title ?? "Listing unavailable",
    productPrice: payment.amount,
    totalPaid: payment.amount,
    currency: payment.currency,
    buyerName: nameById.get(String(order.buyerId)) ?? "Bechedaw buyer",
    sellerName: nameById.get(String(order.sellerId)) ?? "Bechedaw seller",
    paymentStatus: payment.status,
    orderStatus: order.status,
  };
}
