import { randomBytes } from "node:crypto";
import { Types } from "mongoose";
import { Category } from "../models/category";
import { Listing } from "../models/listing";
import { Order, ORDER_STATUSES, type OrderDocument, type OrderStatus } from "../models/order";
import { UserProfile } from "../models/user";
import {
  createPaginationMeta,
  type PaginationMeta,
} from "../shared/http/envelope";
import {
  ConflictError,
  ForbiddenError,
  NotApprovedError,
  NotFoundError,
} from "../shared/http/errors";
import { type AuthUser } from "../shared/middleware/auth";
import { createNotification, NotificationType } from "./notifications";

export { ORDER_STATUSES, type OrderStatus };

const LISTING_PLACEHOLDER_IMAGE = "/listing-placeholder.svg";
const MAX_ORDER_NUMBER_ATTEMPTS = 5;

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

export interface BuyerOrderDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  amount: number;
  currency: string;
  paymentId: string | null;
  placedAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  listing: OrderListingDto;
  seller: OrderPartyDto;
}

export interface OrderDetailDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  amount: number;
  currency: string;
  paymentId: string | null;
  placedAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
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

export interface DeliveredOrderPayload {
  id: string;
  orderNumber: string;
  status: "delivered";
  deliveredAt: string;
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
        paymentId: null,
        paidAt: null,
        deliveredAt: null,
        cancelledAt: null,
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
    amount: created.amount,
    currency: created.currency,
    paymentId: created.paymentId ? String(created.paymentId) : null,
    placedAt: toIso(created.createdAt) ?? new Date().toISOString(),
    paidAt: toIso(created.paidAt),
    deliveredAt: toIso(created.deliveredAt),
    cancelledAt: toIso(created.cancelledAt),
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
  paidOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  failedOrders: number;
  totalSpent: number;
}

/** Authoritative aggregation summary of all orders placed by `buyerId`. */
export async function getBuyerOrderSummary(
  buyerId: string,
): Promise<BuyerOrderSummary> {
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
            $cond: [{ $in: ["$status", ["paid", "delivered"]] }, "$amount", 0],
          },
        },
      },
    },
  ]);

  const counts: Record<OrderStatus, number> = {
    pending: 0,
    paid: 0,
    delivered: 0,
    failed: 0,
    cancelled: 0,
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
    paidOrders: counts.paid,
    deliveredOrders: counts.delivered,
    cancelledOrders: counts.cancelled,
    failedOrders: counts.failed,
    totalSpent,
  };
}

/** Paginated list of orders placed by the authenticated buyer. */
export async function listBuyerOrders(
  buyerId: string,
  options: { status?: OrderStatus; page: number; limit: number },
): Promise<{ data: BuyerOrderDto[]; meta: PaginationMeta }> {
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

  const listingById = new Map(listingDocs.map((l) => [String(l._id), l]));
  const sellerNameById = new Map(sellerDocs.map((s) => [String(s._id), s.name]));
  const categoryNameById = new Map(categoryDocs.map((c) => [String(c._id), c.name]));

  const data: BuyerOrderDto[] = docs.map((order) => ({
    id: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    amount: order.amount,
    currency: order.currency,
    paymentId: order.paymentId ? String(order.paymentId) : null,
    placedAt: toIso(order.createdAt) ?? new Date(0).toISOString(),
    paidAt: toIso(order.paidAt),
    deliveredAt: toIso(order.deliveredAt),
    cancelledAt: toIso(order.cancelledAt),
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
  const order = await Order.findById(orderId).lean<OrderDocument | null>();
  if (!order) {
    throw new NotFoundError("Order");
  }

  const isBuyer = String(order.buyerId) === user._id;
  const isSeller = String(order.sellerId) === user._id;
  const isAdmin = user.role === "admin";

  if (!isBuyer && !isSeller && !isAdmin) {
    throw new NotFoundError("Order");
  }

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
    amount: order.amount,
    currency: order.currency,
    paymentId: order.paymentId ? String(order.paymentId) : null,
    placedAt: toIso(order.createdAt) ?? new Date(0).toISOString(),
    paidAt: toIso(order.paidAt),
    deliveredAt: toIso(order.deliveredAt),
    cancelledAt: toIso(order.cancelledAt),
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
 * Atomically cancels a `pending` order belonging to the calling buyer.
 * Admins and sellers cannot cancel another user's order (returns 404).
 * Cancelling a non-`pending` order returns `409 CONFLICT`.
 * Leaves the listing status unchanged and releases `one_pending_order_per_listing`.
 */
export async function cancelOrder(
  orderId: string,
  user: AuthUser,
): Promise<CancelledOrderPayload> {
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    {
      _id: orderId,
      buyerId: new Types.ObjectId(user._id),
      status: "pending",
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
    return {
      id: String(updated._id),
      orderNumber: updated.orderNumber,
      status: "cancelled",
      cancelledAt: toIso(updated.cancelledAt) ?? now.toISOString(),
    };
  }

  const existing = await Order.findById(orderId)
    .select("_id buyerId status")
    .lean<Pick<OrderDocument, "_id" | "buyerId" | "status"> | null>();

  if (!existing || String(existing.buyerId) !== user._id) {
    throw new NotFoundError("Order");
  }

  throw new ConflictError(
    `Order is already ${existing.status} and cannot be cancelled`,
    { currentStatus: existing.status },
  );
}

/* ------------------------------------------------------------------ */
/* Seller delivery                                                     */
/* ------------------------------------------------------------------ */

/**
 * Atomically marks a `paid` order as `delivered` (`POST /api/v1/orders/:id/deliver`).
 * Only the seller who owns the order may call this (admins and buyers get 403).
 * Any non-`paid` order returns `409 CONFLICT`.
 */
export async function markOrderDelivered(
  orderId: string,
  user: AuthUser,
): Promise<DeliveredOrderPayload> {
  const deliveredAt = new Date();
  const updated = await Order.findOneAndUpdate(
    {
      _id: orderId,
      sellerId: new Types.ObjectId(user._id),
      status: "paid",
    },
    {
      $set: {
        status: "delivered",
        deliveredAt,
      },
    },
    { returnDocument: "after", runValidators: true },
  ).lean<OrderDocument | null>();

  if (updated) {
    return {
      id: String(updated._id),
      orderNumber: updated.orderNumber,
      status: "delivered",
      deliveredAt: toIso(updated.deliveredAt) ?? deliveredAt.toISOString(),
    };
  }

  const existing = await Order.findById(orderId)
    .select("_id sellerId status")
    .lean<Pick<OrderDocument, "_id" | "sellerId" | "status"> | null>();

  if (!existing) {
    throw new NotFoundError("Order", orderId);
  }

  if (String(existing.sellerId) !== user._id) {
    throw new ForbiddenError("Only the seller of this order can mark it delivered");
  }

  throw new ConflictError("Invalid state transition: order must be paid", {
    currentStatus: existing.status,
  });
}
