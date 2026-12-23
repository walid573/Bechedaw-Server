/**
 * Admin overview statistics (`GET /api/v1/admin/overview`).
 *
 * Every number in this payload is computed from the marketplace collections
 * with MongoDB aggregation pipelines ($facet / $group / $lookup / $project /
 * $sort). Nothing is sampled, estimated or hard-coded, and percentages are
 * derived here on the server so the client never computes statistics.
 *
 * Sources:
 *   users               -> accounts by role, bans, seller approval states
 *   listings            -> status distribution, monthly volume, top categories
 *   orders              -> status distribution, monthly volume, revenue
 *   payments            -> provider-side settlement states (paid / refunded)
 *   sellerApplications  -> moderation queue counts + monthly approvals
 *   reviews             -> review volume and average rating
 *
 * Recent activity is a merge of the newest real documents from those
 * collections; it is read-only and never invents events.
 */

import { Listing } from "../models/listing.ts";
import { Order, ORDER_STATUSES, type OrderStatus } from "../models/order.ts";
import { Payment, PAYMENT_STATUSES, type PaymentStatus } from "../models/payment.ts";
import { Review } from "../models/review.ts";
import {
  SellerApplication,
  type SellerApplicationDocument,
} from "../models/seller-application.ts";
import {
  UserProfile,
  USER_ROLES,
  type MarketplaceUser,
  type UserRole,
} from "../models/user.ts";
import { expireStalePendingOrders } from "./order.ts";

/* ------------------------------------------------------------------ */
/* Public payload                                                      */
/* ------------------------------------------------------------------ */

export type AdminListingStatus = "active" | "pending" | "sold" | "rejected" | "removed";

export interface AdminOverviewUsers {
  total: number;
  buyers: number;
  sellers: number;
  admins: number;
  banned: number;
}

export interface AdminOverviewListings {
  total: number;
  active: number;
  pending: number;
  sold: number;
  rejected: number;
  removed: number;
}

export interface AdminOverviewOrders {
  total: number;
  pending: number;
  confirmed: number;
  shipped: number;
  delivered: number;
  cancelled: number;
  refunded: number;
}

export interface AdminOverviewPayments {
  total: number;
  paid: number;
  pending: number;
  failed: number;
  expired: number;
  refunded: number;
  /** Payments with a Stripe refund request currently `processing`. */
  refundProcessing: number;
  requiresManualReview: number;
}

export interface AdminOverviewSellerApplications {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
}

export interface AdminOverviewRevenue {
  /**
   * Sum of `orders.amount` for orders in confirmed/shipped/delivered state.
   * Cancelled and refunded orders are excluded — they did not result in
   * retained revenue.
   */
  grossOrderAmount: number;
  /**
   * Gross paid amount: sum of `payments.amount` for payments the gateway
   * settled — status `paid` or `refunded`. Pending/failed/expired excluded.
   * This represents the total money that moved through the gateway.
   */
  grossPaidAmount: number;
  /**
   * Confirmed full-refund amount: sum of `payments.amount` for payments with
   * status `refunded`. Partial refunds are not supported; `refundAmount` is
   * a server-derived full-refund copy of `amount`. Legacy refunded payments
   * without `refundAmount` fall back to the full payment amount.
   */
  refundedAmount: number;
  /** Net retained amount: `grossPaidAmount - refundedAmount`. */
  netRetainedAmount: number;
  /**
   * Legacy alias of `netRetainedAmount` (sum of `payments.amount` still in
   * `paid` status). Refunded payments never count as retained revenue.
   */
  settledPaymentAmount: number;
  /** Legacy alias of `refundedAmount`. */
  refundedPaymentAmount: number;
  currency: string;
}

export interface AdminOverviewMonthlyPoint {
  /** `YYYY-MM` bucket key. */
  month: string;
  /** Short label for chart axes, e.g. "Jul". */
  label: string;
  listings: number;
  orders: number;
  applications: number;
  revenue: number;
}

export interface AdminOverviewStatusSlice<TStatus extends string> {
  status: TStatus;
  count: number;
  /** Integer percentage of the total, computed server-side. */
  percent: number;
}

export interface AdminOverviewCategory {
  id: string;
  name: string;
  count: number;
  percent: number;
}

export type AdminOverviewActivityType =
  | "listing"
  | "order"
  | "application"
  | "user";

export interface AdminOverviewActivity {
  id: string;
  type: AdminOverviewActivityType;
  title: string;
  subtitle: string;
  /** ISO-8601 timestamp of the underlying document. */
  createdAt: string;
}

export interface AdminOverviewPayload {
  generatedAt: string;
  users: AdminOverviewUsers;
  listings: AdminOverviewListings;
  orders: AdminOverviewOrders;
  payments: AdminOverviewPayments;
  sellerApplications: AdminOverviewSellerApplications;
  reviews: { total: number; averageRating: number };
  revenue: AdminOverviewRevenue;
  monthly: AdminOverviewMonthlyPoint[];
  listingStatus: Array<AdminOverviewStatusSlice<AdminListingStatus>>;
  orderStatus: Array<AdminOverviewStatusSlice<OrderStatus>>;
  topCategories: AdminOverviewCategory[];
  recentActivity: AdminOverviewActivity[];
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Six rolling month buckets ending with the current month (UTC). */
function buildMonthBuckets(now: Date): Array<{ key: string; label: string }> {
  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1));
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    return { key, label: MONTH_LABELS[date.getUTCMonth()] ?? "" };
  });
}

function toPercent(count: number, total: number): number {
  if (!total) return 0;
  return Math.round((count / total) * 100);
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function formatBdt(amount: number): string {
  return `৳${amount.toLocaleString("en-US")}`;
}

/** Map aggregation `_id` groups into a normalized `Record<status, count>`. */
function groupToCount<TStatus extends string>(
  rows: Array<{ _id: TStatus | null; count: number }>,
  statuses: readonly TStatus[],
): Record<TStatus, number> {
  const result = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<
    TStatus,
    number
  >;
  for (const row of rows) {
    if (row._id && row._id in result) result[row._id] = row.count;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Aggregations                                                        */
/* ------------------------------------------------------------------ */

interface UserStatsFacets {
  byRole: Array<{ _id: UserRole | null; count: number }>;
  banned: Array<{ _id: null; count: number }>;
}

interface ListingStatsFacets {
  byStatus: Array<{ _id: AdminListingStatus | null; count: number }>;
  byMonth: Array<{ _id: string; count: number }>;
  topCategories: Array<{ _id: string; count: number; name: string }>;
}

interface OrderStatsFacets {
  byStatus: Array<{ _id: OrderStatus | null; count: number }>;
  byMonth: Array<{ _id: string; orders: number; revenue: number }>;
  revenue: Array<{ _id: null; total: number }>;
}

interface PaymentStatsFacets {
  byStatus: Array<{ _id: PaymentStatus | null; count: number }>;
  manualReview: Array<{ _id: null; count: number }>;
  refundProcessing: Array<{ _id: null; count: number }>;
  /** Grouped by status for paid/refunded payment amounts (gross & net). */
  settled: Array<{ _id: PaymentStatus; amount: number }>;
  /** Confirmed refunded amount (`refundAmount` when present, else `amount`). */
  refunds: Array<{ _id: null; amount: number }>;
}

interface SellerApplicationStatsFacets {
  byStatus: Array<{
    _id: SellerApplicationDocument["status"] | null;
    count: number;
  }>;
  byMonth: Array<{ _id: string; count: number }>;
}

const APP_STATUSES = ["pending", "approved", "rejected"] as const;
const LISTING_STATUSES = ["active", "pending", "sold", "rejected", "removed"] as const;

/* ------------------------------------------------------------------ */
/* Main entry point                                                    */
/* ------------------------------------------------------------------ */

export async function getAdminOverview(): Promise<AdminOverviewPayload> {
  // Lazily expire stale unpaid pending orders first (bounded, race-safe via
  // the existing order-expiry service) so order/payment counts and revenue
  // aggregates never include policy-expired pending records. Paid orders are
  // preserved by the expiry service.
  await expireStalePendingOrders({});

  const now = new Date();
  const monthBuckets = buildMonthBuckets(now);
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  const monthFormat = "%Y-%m";

  const [
    userStats,
    listingStats,
    orderStats,
    paymentStats,
    applicationStats,
    reviewStats,
    recentListings,
    recentOrders,
    recentApplications,
    recentUsers,
  ] = await Promise.all([
    UserProfile.aggregate<UserStatsFacets>([
      {
        $facet: {
          byRole: [{ $group: { _id: "$role", count: { $sum: 1 } } }],
          banned: [
            { $match: { isBanned: true } },
            { $group: { _id: null, count: { $sum: 1 } } },
          ],
        },
      },
    ]),

    Listing.aggregate<ListingStatsFacets>([
      {
        $facet: {
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          byMonth: [
            { $match: { createdAt: { $gte: windowStart } } },
            {
              $group: {
                _id: { $dateToString: { format: monthFormat, date: "$createdAt", timezone: "UTC" } },
                count: { $sum: 1 },
              },
            },
          ],
          topCategories: [
            { $group: { _id: "$categoryId", count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 6 },
            {
              $lookup: {
                from: "categories",
                localField: "_id",
                foreignField: "_id",
                as: "category",
              },
            },
            { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: { $toString: "$_id" },
                count: 1,
                name: { $ifNull: ["$category.name", "Uncategorised"] },
              },
            },
            { $sort: { count: -1 } },
          ],
        },
      },
    ]),

    Order.aggregate<OrderStatsFacets>([
      {
        $facet: {
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          revenue: [
            { $match: { status: { $in: ["confirmed", "shipped", "delivered"] } } },
            { $group: { _id: null, total: { $sum: "$amount" } } },
          ],
          byMonth: [
            { $match: { createdAt: { $gte: windowStart } } },
            {
              $group: {
                _id: {
                  $dateToString: {
                    format: monthFormat,
                    date: { $ifNull: ["$paidAt", "$confirmedAt", "$createdAt"] },
                    timezone: "UTC",
                  },
                },
                orders: { $sum: 1 },
                revenue: {
                  $sum: {
                    $cond: [
                      { $in: ["$status", ["confirmed", "shipped", "delivered"]] },
                      "$amount",
                      0,
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ]),

    Payment.aggregate<PaymentStatsFacets>([
      {
        $facet: {
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          manualReview: [
            { $match: { requiresManualReview: true } },
            { $group: { _id: null, count: { $sum: 1 } } },
          ],
          refundProcessing: [
            { $match: { refundStatus: "processing" } },
            { $group: { _id: null, count: { $sum: 1 } } },
          ],
          settled: [
            { $match: { status: { $in: ["paid", "refunded"] } } },
            { $group: { _id: "$status", amount: { $sum: "$amount" } } },
          ],
          refunds: [
            { $match: { status: "refunded" } },
            {
              $group: {
                _id: null,
                amount: { $sum: { $ifNull: ["$refundAmount", "$amount"] } },
              },
            },
          ],
        },
      },
    ]),

    SellerApplication.aggregate<SellerApplicationStatsFacets>([
      {
        $facet: {
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
          byMonth: [
            { $match: { createdAt: { $gte: windowStart } } },
            {
              $group: {
                _id: { $dateToString: { format: monthFormat, date: "$createdAt", timezone: "UTC" } },
                count: { $sum: 1 },
              },
            },
          ],
        },
      },
    ]),

    Review.aggregate<{ _id: null; total: number; averageRating: number }>([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          averageRating: { $avg: "$rating" },
        },
      },
    ]),

    Listing.find({})
      .sort({ createdAt: -1 })
      .limit(4)
      .select("_id title price status sellerId createdAt")
      .populate("sellerId", "name")
      .lean<
        Array<{
          _id: unknown;
          title: string;
          price: number;
          status: AdminListingStatus;
          sellerId: { name?: string } | null;
          createdAt: Date;
        }>
      >(),

    Order.find({})
      .sort({ createdAt: -1 })
      .limit(4)
      .select("_id orderNumber amount status buyerId listingId createdAt")
      .populate("buyerId", "name")
      .populate("listingId", "title")
      .lean<
        Array<{
          _id: unknown;
          orderNumber: string;
          amount: number;
          status: OrderStatus;
          buyerId: { name?: string } | null;
          listingId: { title?: string } | null;
          createdAt: Date;
        }>
      >(),

    SellerApplication.find({})
      .sort({ createdAt: -1 })
      .limit(4)
      .select("_id status userId createdAt")
      .populate("userId", "name")
      .lean<
        Array<{
          _id: unknown;
          status: SellerApplicationDocument["status"];
          userId: { name?: string } | null;
          createdAt: Date;
        }>
      >(),

    UserProfile.find({})
      .sort({ createdAt: -1 })
      .limit(4)
      .select("_id name email role createdAt")
      .lean<
        Array<Pick<MarketplaceUser, "_id" | "name" | "email" | "role" | "createdAt">>
      >(),
  ]);

  /* ---------------------------------------------------------------- */
  /* Users                                                             */
  /* ---------------------------------------------------------------- */

  const usersByRole = groupToCount(
    (userStats[0]?.byRole ?? []) as Array<{ _id: UserRole; count: number }>,
    USER_ROLES,
  );
  const users: AdminOverviewUsers = {
    total: usersByRole.user + usersByRole.seller + usersByRole.admin,
    buyers: usersByRole.user,
    sellers: usersByRole.seller,
    admins: usersByRole.admin,
    banned: userStats[0]?.banned[0]?.count ?? 0,
  };

  /* ---------------------------------------------------------------- */
  /* Listings                                                          */
  /* ---------------------------------------------------------------- */

  const listingsByStatus = groupToCount(
    (listingStats[0]?.byStatus ?? []) as Array<{
      _id: AdminListingStatus;
      count: number;
    }>,
    LISTING_STATUSES,
  );
  const listings: AdminOverviewListings = {
    total:
      listingsByStatus.active +
      listingsByStatus.pending +
      listingsByStatus.sold +
      listingsByStatus.rejected +
      listingsByStatus.removed,
    active: listingsByStatus.active,
    pending: listingsByStatus.pending,
    sold: listingsByStatus.sold,
    rejected: listingsByStatus.rejected,
    removed: listingsByStatus.removed,
  };

  /* ---------------------------------------------------------------- */
  /* Orders + revenue                                                  */
  /* ---------------------------------------------------------------- */

  const ordersByStatus = groupToCount(
    (orderStats[0]?.byStatus ?? []) as Array<{ _id: OrderStatus; count: number }>,
    ORDER_STATUSES,
  );
  const orders: AdminOverviewOrders = {
    total: Object.values(ordersByStatus).reduce((sum, count) => sum + count, 0),
    pending: ordersByStatus.pending,
    confirmed: ordersByStatus.confirmed,
    shipped: ordersByStatus.shipped,
    delivered: ordersByStatus.delivered,
    cancelled: ordersByStatus.cancelled,
    refunded: ordersByStatus.refunded,
  };

  /* ---------------------------------------------------------------- */
  /* Payments                                                          */
  /* ---------------------------------------------------------------- */

  const paymentsByStatus = groupToCount(
    (paymentStats[0]?.byStatus ?? []) as Array<{
      _id: PaymentStatus;
      count: number;
    }>,
    PAYMENT_STATUSES,
  );
  const payments: AdminOverviewPayments = {
    total: Object.values(paymentsByStatus).reduce((sum, count) => sum + count, 0),
    paid: paymentsByStatus.paid,
    pending: paymentsByStatus.pending,
    failed: paymentsByStatus.failed,
    expired: paymentsByStatus.expired,
    refunded: paymentsByStatus.refunded,
    refundProcessing: paymentStats[0]?.refundProcessing[0]?.count ?? 0,
    requiresManualReview: paymentStats[0]?.manualReview[0]?.count ?? 0,
  };

  const settledRows = paymentStats[0]?.settled ?? [];
  // `settled` covers paid + refunded payments, including legacy `refunded`
  // rows without a refundStatus. Never counts pending/failed/expired.
  const paidOnlyAmount = settledRows.find((row) => row._id === "paid")?.amount ?? 0;
  const refundedStatusAmount =
    settledRows.find((row) => row._id === "refunded")?.amount ?? 0;
  const grossPaidAmount = paidOnlyAmount + refundedStatusAmount;
  // `refunds` facet sums payment.amount for status=refunded (using refundAmount
  // if present, otherwise full amount as fallback for legacy rows). This is the
  // confirmed full-refund amount; partial refunds are not supported.
  const refundedAmount = paymentStats[0]?.refunds[0]?.amount ?? refundedStatusAmount;
  const netRetainedAmount = Math.max(0, grossPaidAmount - refundedAmount);
  const settledPaymentAmount = paidOnlyAmount;
  const refundedPaymentAmount = refundedAmount;

  /* ---------------------------------------------------------------- */
  /* Seller applications                                               */
  /* ---------------------------------------------------------------- */

  const applicationsByStatus = groupToCount(
    (applicationStats[0]?.byStatus ?? []) as Array<{
      _id: (typeof APP_STATUSES)[number];
      count: number;
    }>,
    APP_STATUSES,
  );
  const sellerApplications: AdminOverviewSellerApplications = {
    total:
      applicationsByStatus.pending +
      applicationsByStatus.approved +
      applicationsByStatus.rejected,
    pending: applicationsByStatus.pending,
    approved: applicationsByStatus.approved,
    rejected: applicationsByStatus.rejected,
  };

  /* ---------------------------------------------------------------- */
  /* Reviews                                                           */
  /* ---------------------------------------------------------------- */

  const reviewRow = reviewStats[0];
  const reviews = {
    total: reviewRow?.total ?? 0,
    averageRating: reviewRow?.averageRating
      ? Math.round(reviewRow.averageRating * 10) / 10
      : 0,
  };

  /* ---------------------------------------------------------------- */
  /* Monthly trend                                                     */
  /* ---------------------------------------------------------------- */

  const listingMonth = new Map(
    (listingStats[0]?.byMonth ?? []).map((row) => [row._id, row.count]),
  );
  const orderMonth = new Map(
    (orderStats[0]?.byMonth ?? []).map((row) => [row._id, row]),
  );
  const applicationMonth = new Map(
    (applicationStats[0]?.byMonth ?? []).map((row) => [row._id, row.count]),
  );

  const monthly: AdminOverviewMonthlyPoint[] = monthBuckets.map((bucket) => {
    const orderBucket = orderMonth.get(bucket.key);
    return {
      month: bucket.key,
      label: bucket.label,
      listings: listingMonth.get(bucket.key) ?? 0,
      orders: orderBucket?.orders ?? 0,
      applications: applicationMonth.get(bucket.key) ?? 0,
      revenue: orderBucket?.revenue ?? 0,
    };
  });

  /* ---------------------------------------------------------------- */
  /* Distributions + categories                                        */
  /* ---------------------------------------------------------------- */

  const listingStatus: Array<AdminOverviewStatusSlice<AdminListingStatus>> =
    LISTING_STATUSES.map((status) => ({
      status,
      count: listingsByStatus[status],
      percent: toPercent(listingsByStatus[status], listings.total),
    }));

  const orderStatus: Array<AdminOverviewStatusSlice<OrderStatus>> =
    ORDER_STATUSES.map((status) => ({
      status,
      count: ordersByStatus[status],
      percent: toPercent(ordersByStatus[status], orders.total),
    }));

  const categoryTotals = listingStats[0]?.topCategories ?? [];
  const topCategories: AdminOverviewCategory[] = categoryTotals.map((row) => ({
    id: row._id,
    name: row.name,
    count: row.count,
    percent: toPercent(row.count, listings.total),
  }));

  /* ---------------------------------------------------------------- */
  /* Recent activity (real documents only)                             */
  /* ---------------------------------------------------------------- */

  const activity: AdminOverviewActivity[] = [
    ...recentListings.map((doc) => ({
      id: `listing:${String(doc._id)}`,
      type: "listing" as const,
      title: `Listing submitted — ${doc.title}`,
      subtitle: [
        doc.sellerId?.name ? `Seller: ${doc.sellerId.name}` : "Seller unknown",
        formatBdt(doc.price),
        `Status: ${doc.status}`,
      ].join(" · "),
      createdAt: toIso(doc.createdAt),
    })),
    ...recentOrders.map((doc) => ({
      id: `order:${String(doc._id)}`,
      type: "order" as const,
      title: `Order ${doc.orderNumber} — ${doc.listingId?.title ?? "Listing unavailable"}`,
      subtitle: [
        doc.buyerId?.name ? `Buyer: ${doc.buyerId.name}` : "Buyer unknown",
        formatBdt(doc.amount),
        `Status: ${doc.status}`,
      ].join(" · "),
      createdAt: toIso(doc.createdAt),
    })),
    ...recentApplications.map((doc) => ({
      id: `application:${String(doc._id)}`,
      type: "application" as const,
      title: `Seller application — ${doc.userId?.name ?? "Applicant"}`,
      subtitle: `Moderation status: ${doc.status}`,
      createdAt: toIso(doc.createdAt),
    })),
    ...recentUsers.map((doc) => ({
      id: `user:${String(doc._id)}`,
      type: "user" as const,
      title: `New account — ${doc.name}`,
      subtitle: `${doc.email} · Role: ${doc.role}`,
      createdAt: toIso(doc.createdAt),
    })),
  ]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);

  return {
    generatedAt: now.toISOString(),
    users,
    listings,
    orders,
    payments,
    sellerApplications,
    reviews,
    revenue: {
      grossOrderAmount: orderStats[0]?.revenue[0]?.total ?? 0,
      grossPaidAmount,
      refundedAmount,
      netRetainedAmount,
      settledPaymentAmount,
      refundedPaymentAmount,
      currency: "BDT",
    },
    monthly,
    listingStatus,
    orderStatus,
    topCategories,
    recentActivity: activity,
  };
}
