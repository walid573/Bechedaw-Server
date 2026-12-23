import { Types } from "mongoose";
import { Listing } from "../models/listing.ts";
import { Order, ORDER_STATUSES, type OrderDocument, type OrderStatus } from "../models/order.ts";
import {
  Payment,
  type PaymentDocument,
  type PaymentStatus,
  type RefundStatus,
} from "../models/payment.ts";
import { UserProfile } from "../models/user.ts";
import {
  createPaginationMeta,
  type PaginationMeta,
} from "../shared/http/envelope.ts";
import {
  expireStalePendingOrders,
  toShippingAddressDto,
  type ShippingAddressDto,
} from "./order.ts";

export { ORDER_STATUSES, type OrderStatus };

const LISTING_PLACEHOLDER_IMAGE = "/listing-placeholder.svg";

/**
 * A 7-hex suffix (28 bits) would collide at roughly 19k payments (birthday
 * bound). 16 hex characters = 64 bits, which is effectively collision-free at
 * any realistic marketplace size while staying short enough to display.
 * The value is derived only from the ObjectId, so it is stable across pages.
 */
const PAYMENT_ID_SUFFIX_LENGTH = 16;

/** Cap on user IDs resolved from a free-text search (avoids unbounded $in). */
const MAX_SEARCH_USER_IDS = 500;

export interface AdminOrderListingDto {
  title: string;
  price: number;
  image: string;
}

export interface AdminOrderPartyDto {
  id: string;
  name: string;
  email: string;
}

export interface AdminOrderPaymentDto {
  paymentId: string;
  status: PaymentStatus;
  provider: string;
  transactionId: string | null;
  paidAt: string | null;
  /** Separate refund lifecycle state (`none` when no refund exists). */
  refundStatus: RefundStatus;
  refundId: string | null;
  refundedAt: string | null;
}

export interface AdminOrderDto {
  id: string;
  orderNumber: string;
  createdAt: string;
  orderStatus: OrderStatus;
  /** Snapshot address for admin oversight (admin DTOs only). */
  shippingAddress: ShippingAddressDto | null;
  confirmedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  refundedAt: string | null;
  amount: number;
  currency: string;
  listing: AdminOrderListingDto | null;
  buyer: AdminOrderPartyDto | null;
  seller: AdminOrderPartyDto | null;
  payment: AdminOrderPaymentDto | null;
}

export interface AdminOrdersPage {
  data: AdminOrderDto[];
  meta: PaginationMeta & {
    counts: {
      total: number;
      pending: number;
      confirmed: number;
      shipped: number;
      delivered: number;
      cancelled: number;
      refunded: number;
    };
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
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

function primaryImage(images: string[] | undefined): string {
  if (Array.isArray(images) && images.length > 0 && images[0]) {
    return images[0];
  }
  return LISTING_PLACEHOLDER_IMAGE;
}

function toAdminPaymentId(id: Types.ObjectId | string): string {
  const hex = String(id).slice(-PAYMENT_ID_SUFFIX_LENGTH);
  return `PAY-${hex.toUpperCase()}`;
}

/** Provider identifiers are internal; the UI shows a friendly label. */
function toProviderDisplay(provider: string): string {
  if (provider === "stripe") return "Stripe";
  return provider;
}

interface LeanUser {
  _id: Types.ObjectId;
  name: string;
  email: string;
}

interface LeanListing {
  _id: Types.ObjectId;
  title: string;
  price: number;
  images?: string[];
}

type LeanPayment = Pick<
  PaymentDocument,
  | "_id"
  | "status"
  | "provider"
  | "providerPaymentIntentId"
  | "providerSessionId"
  | "paidAt"
  | "refundStatus"
  | "refundId"
  | "refundedAt"
>;

function toParty(user: LeanUser | undefined): AdminOrderPartyDto | null {
  if (!user) return null;
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
  };
}

function toPaymentSummary(payment: LeanPayment | undefined): AdminOrderPaymentDto | null {
  if (!payment) return null;
  return {
    paymentId: toAdminPaymentId(payment._id),
    status: payment.status,
    provider: toProviderDisplay(payment.provider),
    transactionId: payment.providerPaymentIntentId ?? payment.providerSessionId ?? null,
    paidAt: toIso(payment.paidAt),
    refundStatus: payment.refundStatus ?? "none",
    refundId: payment.refundId ?? null,
    refundedAt: toIso(payment.refundedAt),
  };
}

/* ------------------------------------------------------------------ */
/* Query                                                               */
/* ------------------------------------------------------------------ */

/**
 * Paginated admin view of all marketplace orders.
 *
 * KPI counts intentionally respect search + date filters but NOT the status
 * filter, so a status-filtered page still shows the full status breakdown.
 * All counts are computed over the whole matching set, before pagination.
 */
export async function listAdminOrders(options: {
  search?: string;
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  dateRange?: "all" | "7d" | "30d" | "90d";
  sort?: "newest" | "oldest";
  page: number;
  limit: number;
}): Promise<AdminOrdersPage> {
  await expireStalePendingOrders({});
  const filter: Record<string, unknown> = {};
  // Counts share the search/date criteria but deliberately omit `status`.
  const countsFilter: Record<string, unknown> = {};
  if (options.status) filter.status = options.status;

  // Payment status lives on the payments collection; resolve matching
  // payment ids first, then filter orders by their linked payment. Both the
  // page filter and the status-dot counts respect it (an order without a
  // linked payment of that status simply does not match).
  if (options.paymentStatus) {
    const matchingPayments = await Payment.find({ status: options.paymentStatus })
      .select("_id")
      .lean<Array<{ _id: Types.ObjectId }>>();
    const paymentFilter = {
      paymentId: { $in: matchingPayments.map((payment) => payment._id) },
    };
    filter.paymentId = paymentFilter.paymentId;
    countsFilter.paymentId = paymentFilter.paymentId;
  }

  if (options.dateRange === "7d" || options.dateRange === "30d" || options.dateRange === "90d") {
    const days = options.dateRange === "7d" ? 7 : options.dateRange === "30d" ? 30 : 90;
    const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    filter.createdAt = { $gte: from };
    countsFilter.createdAt = { $gte: from };
  }

  const term = options.search?.trim();
  if (term) {
    const regex = new RegExp(escapeRegex(term), "i");
    const matchedUsers = await UserProfile.find({
      $or: [{ name: regex }, { email: regex }],
    })
      .select("_id")
      .limit(MAX_SEARCH_USER_IDS)
      .lean<Array<{ _id: Types.ObjectId }>>();
    const userIds = uniqueObjectIds(matchedUsers.map((user) => user._id));

    const orClauses: Record<string, unknown>[] = [{ orderNumber: regex }];
    if (userIds.length > 0) {
      orClauses.push({ buyerId: { $in: userIds } }, { sellerId: { $in: userIds } });
    }
    filter.$or = orClauses;
    countsFilter.$or = orClauses;
  }

  const sortOrder = options.sort === "oldest" ? 1 : -1;
  const skip = (options.page - 1) * options.limit;

  const [total, docs, countTotal, pending, confirmed, shipped, delivered, cancelled, refunded] = await Promise.all([
    Order.countDocuments(filter),
    Order.find(filter)
      .sort({ createdAt: sortOrder, _id: sortOrder })
      .skip(skip)
      .limit(options.limit)
      .lean<OrderDocument[]>(),
    Order.countDocuments(countsFilter),
    Order.countDocuments({ ...countsFilter, status: "pending" }),
    Order.countDocuments({ ...countsFilter, status: "confirmed" }),
    Order.countDocuments({ ...countsFilter, status: "shipped" }),
    Order.countDocuments({ ...countsFilter, status: "delivered" }),
    Order.countDocuments({ ...countsFilter, status: "cancelled" }),
    Order.countDocuments({ ...countsFilter, status: "refunded" }),
  ]);

  const listingIds = uniqueObjectIds(docs.map((order) => order.listingId));
  const userIds = uniqueObjectIds(
    docs.flatMap((order) => [order.buyerId, order.sellerId]),
  );
  const paymentIds = uniqueObjectIds(
    docs
      .map((order) => order.paymentId)
      .filter((id): id is Types.ObjectId => !!id),
  );

  const [listings, users, payments] = await Promise.all([
    listingIds.length > 0
      ? Listing.find({ _id: { $in: listingIds } }).select("_id title price images").lean<LeanListing[]>()
      : Promise.resolve([] as LeanListing[]),
    userIds.length > 0
      ? UserProfile.find({ _id: { $in: userIds } }).select("_id name email").lean<LeanUser[]>()
      : Promise.resolve([] as LeanUser[]),
    paymentIds.length > 0
      ? Payment.find({ _id: { $in: paymentIds } })
          .select(
            "_id status provider providerPaymentIntentId providerSessionId paidAt refundStatus refundId refundedAt",
          )
          .lean<LeanPayment[]>()
      : Promise.resolve([] as LeanPayment[]),
  ]);

  const listingById = new Map(listings.map((listing) => [String(listing._id), listing]));
  const userById = new Map(users.map((user) => [String(user._id), user]));
  const paymentById = new Map(payments.map((payment) => [String(payment._id), payment]));

  const data: AdminOrderDto[] = docs.map((order) => {
    const listing = listingById.get(String(order.listingId));
    const payment = order.paymentId ? paymentById.get(String(order.paymentId)) : undefined;

    return {
      id: String(order._id),
      orderNumber: order.orderNumber,
      createdAt: toIso(order.createdAt) ?? new Date(0).toISOString(),
      orderStatus: order.status,
      shippingAddress: toShippingAddressDto(order.shippingAddress),
      confirmedAt: toIso(order.confirmedAt),
      shippedAt: toIso(order.shippedAt),
      deliveredAt: toIso(order.deliveredAt),
      refundedAt: toIso(order.refundedAt),
      amount: order.amount,
      currency: order.currency,
      // Null when the referenced document was deleted (dangling ObjectId).
      listing: listing
        ? { title: listing.title, price: listing.price, image: primaryImage(listing.images) }
        : null,
      buyer: toParty(userById.get(String(order.buyerId))) ?? null,
      seller: toParty(userById.get(String(order.sellerId))) ?? null,
      payment: toPaymentSummary(payment) ?? null,
    };
  });

  return {
    data,
    meta: {
      ...createPaginationMeta(options.page, options.limit, total),
      counts: { total: countTotal, pending, confirmed, shipped, delivered, cancelled, refunded },
    },
  };
}
