import { Types } from "mongoose";
import { Listing } from "../models/listing.ts";
import { Order, type OrderDocument, type OrderStatus } from "../models/order.ts";
import {
  Payment,
  PAYMENT_STATUSES,
  REFUND_STATUSES,
  type PaymentDocument,
  type PaymentStatus,
  type RefundStatus,
} from "../models/payment.ts";
import { UserProfile } from "../models/user.ts";
import {
  createPaginationMeta,
  type PaginationMeta,
} from "../shared/http/envelope.ts";
import { effectiveRefundStatus, evaluateRefundEligibility } from "./refund-policy.ts";
import { expireStalePendingOrders } from "./order.ts";

export { PAYMENT_STATUSES, REFUND_STATUSES, type PaymentStatus, type RefundStatus };

const LISTING_PLACEHOLDER_IMAGE = "/listing-placeholder.svg";

/**
 * Same stable derivation as the admin Orders payment summary: `PAY-` plus the
 * last 16 uppercase hex characters of the ObjectId (64 bits, collision-free
 * at realistic scale). Derived only from the ObjectId, so it never changes.
 */
const PAYMENT_ID_SUFFIX_LENGTH = 16;

/** Cap on IDs resolved from free-text search (avoids unbounded $in arrays). */
const MAX_SEARCH_IDS = 500;

export interface AdminPaymentOrderDto {
  orderNumber: string;
  orderStatus: OrderStatus;
}

export interface AdminPaymentListingDto {
  title: string;
  image: string;
  price: number;
}

export interface AdminPaymentBuyerDto {
  id: string;
  name: string;
  email: string;
}

export interface AdminPaymentDto {
  id: string;
  paymentId: string;
  status: PaymentStatus;
  provider: string;
  amount: number;
  currency: string;
  transactionId: string | null;
  /** Safe internal reason (e.g. session_expired) — never raw provider text. */
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  failedAt: string | null;
  expiresAt: string | null;
  requiresManualReview: boolean;
  manualReviewReason: string | null;
  manualReviewResolvedAt: string | null;
  /** Separate refund lifecycle state (never inferred from `status`). */
  refundStatus: RefundStatus;
  refundId: string | null;
  refundAmount: number | null;
  refundRequestedAt: string | null;
  refundedAt: string | null;
  refundFailedAt: string | null;
  refundFailureReason: string | null;
  /** Server-computed full-refund eligibility for the admin UI action. */
  refundEligible: boolean;
  refundIneligibleReason: string | null;
  order: AdminPaymentOrderDto | null;
  listing: AdminPaymentListingDto | null;
  buyer: AdminPaymentBuyerDto | null;
  seller: AdminPaymentBuyerDto | null;
}

/** BDT amount sums behind the admin payments KPI cards. */
export interface AdminPaymentTotals {
  /** Sum of every matching payment's amount ("processed volume"). */
  all: number;
  /** Sum of `paid` payments ("settled", excludes refunded). */
  paid: number;
  /** Sum of `pending` payments ("awaiting confirmation"). */
  pending: number;
  /** Sum of `failed` payments ("declined"). */
  failed: number;
  /** Sum of `refunded` payments (confirmed full refunds). */
  refunded: number;
}

export interface AdminPaymentsPage {
  data: AdminPaymentDto[];
  meta: PaginationMeta & {
    counts: {
      total: number;
      pending: number;
      paid: number;
      failed: number;
      expired: number;
      refunded: number;
      refundProcessing: number;
      requiresManualReview: number;
      totals: AdminPaymentTotals;
    };
  };
}

/* ------------------------------------------------------------------ */
/* Helpers (kept local per existing admin service convention)          */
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
  return `PAY-${String(id).slice(-PAYMENT_ID_SUFFIX_LENGTH).toUpperCase()}`;
}

function toProviderDisplay(provider: string): string {
  if (provider === "stripe") return "Stripe";
  return provider;
}

type LeanPayment = Pick<
  PaymentDocument,
  | "_id"
  | "orderId"
  | "buyerId"
  | "sellerId"
  | "listingId"
  | "status"
  | "provider"
  | "amount"
  | "currency"
  | "providerPaymentIntentId"
  | "providerSessionId"
  | "createdAt"
  | "updatedAt"
  | "paidAt"
  | "failureReason"
  | "failedAt"
  | "expiresAt"
  | "requiresManualReview"
  | "manualReviewReason"
  | "manualReviewResolvedAt"
  | "refundStatus"
  | "refundId"
  | "refundAmount"
  | "refundRequestedAt"
  | "refundedAt"
  | "refundFailedAt"
  | "refundFailureReason"
>;

interface LeanOrder {
  _id: Types.ObjectId;
  orderNumber: string;
  status: OrderStatus;
  paymentId: Types.ObjectId | null;
  amount: number;
  currency: string;
}

interface LeanListing {
  _id: Types.ObjectId;
  title: string;
  images?: string[];
  price: number;
}

interface LeanUser {
  _id: Types.ObjectId;
  name: string;
  email: string;
}

/* ------------------------------------------------------------------ */
/* Query                                                               */
/* ------------------------------------------------------------------ */

/**
 * Paginated admin view of all marketplace payments.
 *
 * KPI counts deliberately respect search, date, provider and manual-review
 * filters but NOT the status filter, so a status-filtered page still shows the
 * full status breakdown. Counts are computed over the whole matching set.
 */
export async function listAdminPayments(options: {
  search?: string;
  status?: PaymentStatus;
  provider?: "stripe";
  refundStatus?: RefundStatus;
  requiresManualReview?: boolean;
  dateRange?: "all" | "7d" | "30d" | "90d";
  sort?: "newest" | "oldest";
  page: number;
  limit: number;
}): Promise<AdminPaymentsPage> {
  // Lazily expire stale unpaid pending orders first (bounded, race-safe via
  // the existing order-expiry service) so their pending payments are marked
  // `expired` before counts, totals and rows are computed. Paid payments are
  // never touched by expiry.
  await expireStalePendingOrders({});

  const filter: Record<string, unknown> = {};
  // Counts share every filter except `status`.
  const countsFilter: Record<string, unknown> = {};

  if (options.status) filter.status = options.status;
  if (options.provider) {
    filter.provider = options.provider;
    countsFilter.provider = options.provider;
  }
  if (options.refundStatus) {
    filter.refundStatus = options.refundStatus;
    countsFilter.refundStatus = options.refundStatus;
  }
  if (options.requiresManualReview !== undefined) {
    filter.requiresManualReview = options.requiresManualReview;
    countsFilter.requiresManualReview = options.requiresManualReview;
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
    const orClauses: Record<string, unknown>[] = [
      { providerSessionId: regex },
      { providerPaymentIntentId: regex },
    ];

    // `PAY-<16 hex>` is derived from the ObjectId; match its deterministic
    // suffix without a collection scan on raw ObjectId equality.
    const hexTerm = term.replace(/^PAY-/i, "");
    if (new RegExp(`^[0-9a-f]{${PAYMENT_ID_SUFFIX_LENGTH}}$`, "i").test(hexTerm)) {
      orClauses.push({
        $expr: {
          $regexMatch: {
            input: { $substrBytes: [{ $toString: "$_id" }, 8, PAYMENT_ID_SUFFIX_LENGTH] },
            regex: hexTerm.toUpperCase(),
            options: "i",
          },
        },
      });
    }

    // Payments have no orderNumber field: resolve the search to order IDs first.
    const matchedOrders = await Order.find({ orderNumber: regex })
      .select("_id")
      .limit(MAX_SEARCH_IDS)
      .lean<Array<{ _id: Types.ObjectId }>>();
    const orderIds = uniqueObjectIds(matchedOrders.map((order) => order._id));
    if (orderIds.length > 0) orClauses.push({ orderId: { $in: orderIds } });

    const matchedUsers = await UserProfile.find({
      $or: [{ name: regex }, { email: regex }],
    })
      .select("_id")
      .limit(MAX_SEARCH_IDS)
      .lean<Array<{ _id: Types.ObjectId }>>();
    const buyerIds = uniqueObjectIds(matchedUsers.map((user) => user._id));
    if (buyerIds.length > 0) orClauses.push({ buyerId: { $in: buyerIds } });

    filter.$or = orClauses;
    countsFilter.$or = orClauses;
  }

  const sortOrder = options.sort === "oldest" ? 1 : -1;
  const skip = (options.page - 1) * options.limit;

  const [
    total,
    docs,
    countTotal,
    pending,
    paid,
    failed,
    expired,
    refunded,
    refundProcessing,
    reviewCount,
    totalsRows,
  ] = await Promise.all([
    Payment.countDocuments(filter),
    Payment.find(filter)
      .sort({ createdAt: sortOrder, _id: sortOrder })
      .skip(skip)
      .limit(options.limit)
      .lean<LeanPayment[]>(),
    Payment.countDocuments(countsFilter),
    Payment.countDocuments({ ...countsFilter, status: "pending" }),
    Payment.countDocuments({ ...countsFilter, status: "paid" }),
    Payment.countDocuments({ ...countsFilter, status: "failed" }),
    Payment.countDocuments({ ...countsFilter, status: "expired" }),
    Payment.countDocuments({ ...countsFilter, status: "refunded" }),
    Payment.countDocuments({ ...countsFilter, refundStatus: "processing" }),
    Payment.countDocuments({ ...countsFilter, requiresManualReview: true }),
    // Amount sums for the KPI cards share the same filter set as the counts.
    Payment.aggregate<{ _id: PaymentStatus | null; amount: number }>([
      { $match: countsFilter },
      { $group: { _id: "$status", amount: { $sum: "$amount" } } },
    ]),
  ]);

  const amountByStatus = new Map(
    totalsRows
      .filter((row) => row._id !== null)
      .map((row) => [row._id as PaymentStatus, row.amount]),
  );
  const totals: AdminPaymentTotals = {
    all: totalsRows.reduce((sum, row) => sum + row.amount, 0),
    paid: amountByStatus.get("paid") ?? 0,
    pending: amountByStatus.get("pending") ?? 0,
    failed: amountByStatus.get("failed") ?? 0,
    refunded: amountByStatus.get("refunded") ?? 0,
  };

  const data = await hydrateAdminPayments(docs);

  return {
    data,
    meta: {
      ...createPaginationMeta(options.page, options.limit, total),
      counts: {
        total: countTotal,
        pending,
        paid,
        failed,
        expired,
        refunded,
        refundProcessing,
        requiresManualReview: reviewCount,
        totals,
      },
    },
  };
}

/**
 * Hydrates lean payment rows into safe admin DTOs (related order, listing,
 * buyer and seller, plus server-computed refund eligibility).
 */
async function hydrateAdminPayments(docs: LeanPayment[]): Promise<AdminPaymentDto[]> {
  if (docs.length === 0) return [];

  const orderIds = uniqueObjectIds(docs.map((payment) => payment.orderId));
  const listingIds = uniqueObjectIds(docs.map((payment) => payment.listingId));
  const userIds = uniqueObjectIds(
    docs.flatMap((payment) => [payment.buyerId, payment.sellerId]),
  );

  const [orders, listings, users] = await Promise.all([
    orderIds.length > 0
      ? Order.find({ _id: { $in: orderIds } })
          .select("_id orderNumber status paymentId amount currency")
          .lean<LeanOrder[]>()
      : Promise.resolve([] as LeanOrder[]),
    listingIds.length > 0
      ? Listing.find({ _id: { $in: listingIds } }).select("_id title images price").lean<LeanListing[]>()
      : Promise.resolve([] as LeanListing[]),
    userIds.length > 0
      ? UserProfile.find({ _id: { $in: userIds } }).select("_id name email").lean<LeanUser[]>()
      : Promise.resolve([] as LeanUser[]),
  ]);

  const orderById = new Map(orders.map((order) => [String(order._id), order]));
  const listingById = new Map(listings.map((listing) => [String(listing._id), listing]));
  const userById = new Map(users.map((user) => [String(user._id), user]));
  const now = new Date();

  return docs.map((payment) => {
    const order = orderById.get(String(payment.orderId));
    const listing = listingById.get(String(payment.listingId));
    const buyer = userById.get(String(payment.buyerId));
    const seller = userById.get(String(payment.sellerId));
    const eligibility = evaluateRefundEligibility(
      payment,
      order
        ? {
            _id: order._id,
            status: order.status,
            paymentId: order.paymentId ?? null,
            amount: order.amount,
            currency: order.currency,
          }
        : null,
      now,
    );

    return {
      id: String(payment._id),
      paymentId: toAdminPaymentId(payment._id),
      status: payment.status,
      provider: toProviderDisplay(payment.provider),
      amount: payment.amount,
      currency: payment.currency,
      transactionId: payment.providerPaymentIntentId ?? payment.providerSessionId ?? null,
      failureReason: payment.failureReason ?? null,
      createdAt: toIso(payment.createdAt) ?? new Date(0).toISOString(),
      updatedAt:
        toIso(payment.updatedAt) ?? toIso(payment.createdAt) ?? new Date(0).toISOString(),
      paidAt: toIso(payment.paidAt),
      failedAt: toIso(payment.failedAt),
      expiresAt: toIso(payment.expiresAt),
      requiresManualReview: Boolean(payment.requiresManualReview),
      manualReviewReason: payment.manualReviewReason ?? null,
      manualReviewResolvedAt: toIso(payment.manualReviewResolvedAt),
      refundStatus: effectiveRefundStatus(payment),
      refundId: payment.refundId ?? null,
      refundAmount: payment.refundAmount ?? null,
      refundRequestedAt: toIso(payment.refundRequestedAt),
      refundedAt: toIso(payment.refundedAt),
      refundFailedAt: toIso(payment.refundFailedAt),
      refundFailureReason: payment.refundFailureReason ?? null,
      refundEligible: eligibility.eligible,
      refundIneligibleReason: eligibility.reason,
      // Null when the referenced document was deleted (dangling ObjectId).
      order: order ? { orderNumber: order.orderNumber, orderStatus: order.status } : null,
      listing: listing
        ? { title: listing.title, image: primaryImage(listing.images), price: listing.price }
        : null,
      buyer: buyer ? { id: String(buyer._id), name: buyer.name, email: buyer.email } : null,
      seller: seller ? { id: String(seller._id), name: seller.name, email: seller.email } : null,
    };
  });
}

/** Loads a single admin payment DTO (used by the refund endpoint response). */
export async function getAdminPaymentDetail(
  paymentId: string,
): Promise<AdminPaymentDto | null> {
  if (!Types.ObjectId.isValid(paymentId)) return null;
  const payment = await Payment.findById(paymentId).lean<LeanPayment | null>();
  if (!payment) return null;
  const [dto] = await hydrateAdminPayments([payment]);
  return dto ?? null;
}
