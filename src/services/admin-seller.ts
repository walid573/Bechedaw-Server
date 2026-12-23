/**
 * Admin seller management (`/api/v1/admin/sellers`).
 *
 * One combined, aggregation-backed view of everyone on the seller journey:
 *   - approved sellers            -> `role: "seller"`, `sellerStatus: approved`
 *   - pending applicants          -> `role: "user"`,  `sellerStatus: pending`
 *   - rejected applicants         -> `role: "user"`,  `sellerStatus: rejected`
 *
 * Every row is enriched server-side with the seller's listing count and their
 * `sellerApplications` record (business name, application id and status) via
 * `$lookup`, so the dashboard never computes or invents statistics.
 *
 * Mutations are deliberately NOT duplicated here: approval/rejection flows
 * through the existing transactional `/admin/seller-applications` endpoints,
 * bans through `/admin/users/:id/ban` and role changes through
 * `/admin/users/:id/role` (which carries the last-admin protection).
 */

import { Types } from "mongoose";
import {
  UserProfile,
  SELLER_STATUSES,
  type MarketplaceUser,
  type SellerStatus,
} from "../models/user.ts";
import { Listing, type ListingDocument } from "../models/listing.ts";
import { Order } from "../models/order.ts";
import { Payment } from "../models/payment.ts";
import { NotFoundError } from "../shared/http/errors.ts";
import { aggregateSellerPaidSales } from "./seller.ts";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface AdminSellerDto {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: MarketplaceUser["role"];
  sellerStatus: SellerStatus;
  isBanned: boolean;
  isSellerSuspended: boolean;
  sellerSuspendedAt: string | null;
  sellerSuspensionReason: string | null;
  createdAt: string;
  /** Listings owned by this account (any status), computed by aggregation. */
  listingCount: number;
  application: {
    id: string;
    status: "pending" | "approved" | "rejected";
    businessName: string | null;
    businessDescription: string | null;
    phone: string | null;
    city: string | null;
    reason: string | null;
    submittedAt: string | null;
  } | null;
}

export interface AdminSellerCounts {
  total: number;
  approved: number;
  pending: number;
  rejected: number;
  banned: number;
  suspended: number;
}

export interface AdminSellersPage {
  data: AdminSellerDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: AdminSellerCounts;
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

interface JoinedSellerRow {
  _id: Types.ObjectId;
  name: string;
  email: string;
  image: string | null;
  role: MarketplaceUser["role"];
  sellerStatus: SellerStatus;
  isBanned: boolean;
  isSellerSuspended?: boolean;
  sellerSuspendedAt?: Date | null;
  sellerSuspensionReason?: string | null;
  createdAt: Date;
  listingStats: Array<{ count: number }>;
  applications: Array<{
    _id: Types.ObjectId;
    status: "pending" | "approved" | "rejected";
    data: Record<string, unknown>;
    reason: string | null;
    submittedAt: Date | null;
  }>;
}

function firstOrNull<T>(values: T[] | undefined): T | null {
  return values && values.length > 0 ? (values[0] ?? null) : null;
}

function stringField(source: Record<string, unknown> | undefined, key: string): string | null {
  const value = source?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function toDto(row: JoinedSellerRow): AdminSellerDto {
  const application = firstOrNull(row.applications);

  return {
    id: String(row._id),
    name: row.name,
    email: row.email,
    image: row.image ?? null,
    role: row.role,
    sellerStatus: row.sellerStatus,
    isBanned: Boolean(row.isBanned),
    isSellerSuspended: Boolean(row.isSellerSuspended),
    sellerSuspendedAt: toIso(row.sellerSuspendedAt),
    sellerSuspensionReason: row.sellerSuspensionReason ?? null,
    createdAt: toIso(row.createdAt) ?? new Date(0).toISOString(),
    listingCount: firstOrNull(row.listingStats)?.count ?? 0,
    application: application
      ? {
          id: String(application._id),
          status: application.status,
          businessName: stringField(application.data, "businessName"),
          businessDescription: stringField(application.data, "businessDescription"),
          phone: stringField(application.data, "phone"),
          city: stringField(application.data, "city"),
          reason: application.reason ?? null,
          submittedAt: toIso(application.submittedAt),
        }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/* Query                                                               */
/* ------------------------------------------------------------------ */

export async function listAdminSellers(options: {
  search?: string;
  sellerStatus?: SellerStatus;
  isBanned?: boolean;
  sort?: "newest" | "oldest";
  page: number;
  limit: number;
}): Promise<AdminSellersPage> {
  const baseConditions: Array<Record<string, unknown>> = [
    { role: "seller" },
    { role: "user", sellerStatus: { $in: ["pending", "rejected"] } },
  ];

  if (options.sellerStatus && SELLER_STATUSES.includes(options.sellerStatus)) {
    if (options.sellerStatus === "approved") {
      baseConditions.splice(0, baseConditions.length, { role: "seller" });
    } else {
      baseConditions.splice(
        0,
        baseConditions.length,
        { role: "user", sellerStatus: options.sellerStatus },
      );
    }
  }

  const baseFilter: Record<string, unknown> = { $or: baseConditions };
  if (typeof options.isBanned === "boolean") {
    baseFilter.isBanned = options.isBanned;
  }

  const search = options.search?.trim();
  const searchCondition = search
    ? {
        $or: [
          { name: new RegExp(escapeRegex(search), "i") },
          { email: new RegExp(escapeRegex(search), "i") },
          { "applications.data.businessName": new RegExp(escapeRegex(search), "i") },
        ],
      }
    : null;

  const sortValue = options.sort === "oldest" ? 1 : -1;

  interface SellerFacets {
    items: JoinedSellerRow[];
    total: Array<{ count: number }>;
    byStatus: Array<{ _id: string; count: number }>;
    banned: Array<{ count: number }>;
    suspended: Array<{ count: number }>;
  }

  const [facetResult] = await UserProfile.aggregate<SellerFacets>([
    { $match: baseFilter },
    {
      $lookup: {
        from: "listings",
        let: { sellerId: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$sellerId", "$$sellerId"] } } },
          { $count: "count" },
        ],
        as: "listingStats",
      },
    },
    {
      $lookup: {
        from: "sellerApplications",
        localField: "_id",
        foreignField: "userId",
        as: "applications",
      },
    },
    ...(searchCondition ? [{ $match: searchCondition }] : []),
    {
      $facet: {
        items: [
          { $sort: { createdAt: sortValue, _id: sortValue } },
          { $skip: (options.page - 1) * options.limit },
          { $limit: options.limit },
        ],
        total: [{ $count: "count" }],
        byStatus: [{ $group: { _id: "$sellerStatus", count: { $sum: 1 } } }],
        banned: [
          { $match: { isBanned: true } },
          { $count: "count" },
        ],
        suspended: [
          {
            $match: {
              role: "seller",
              sellerStatus: "approved",
              isSellerSuspended: true,
            },
          },
          { $count: "count" },
        ],
      },
    },
  ]);

  const rows = facetResult?.items ?? [];
  const total = facetResult?.total[0]?.count ?? 0;
  const totalPages = Math.ceil(total / options.limit);

  const statusCounts = new Map(
    (facetResult?.byStatus ?? []).map((row) => [row._id, row.count]),
  );

  const counts: AdminSellerCounts = {
    total,
    approved: statusCounts.get("approved") ?? 0,
    pending: statusCounts.get("pending") ?? 0,
    rejected: statusCounts.get("rejected") ?? 0,
    banned: facetResult?.banned[0]?.count ?? 0,
    suspended: facetResult?.suspended[0]?.count ?? 0,
  };

  return {
    data: rows.map(toDto),
    meta: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages,
      hasNext: options.page < totalPages,
      counts,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Admin seller detail                                                 */
/* ------------------------------------------------------------------ */

export interface AdminSellerDetailListingDto {
  id: string;
  title: string;
  price: number;
  status: ListingDocument["status"];
  isFeatured: boolean;
  views: number;
  image: string | null;
  createdAt: string;
}

export interface AdminSellerRecentSaleDto {
  orderId: string;
  orderNumber: string;
  listingTitle: string;
  buyerName: string | null;
  amount: number;
  currency: string;
  paidAt: string | null;
}

export interface AdminSellerDetail {
  seller: AdminSellerDto;
  listingsByStatus: Record<string, number>;
  totalOrdersReceived: number;
  /** Lifetime successfully-paid sales (same definition as seller KPIs). */
  lifetimePaidRevenue: number;
  recentSales: AdminSellerRecentSaleDto[];
  listings: {
    items: AdminSellerDetailListingDto[];
    meta: { page: number; limit: number; total: number; totalPages: number; hasNext: boolean };
  };
}

/**
 * Full admin inspection of one seller account: profile/application summary,
 * listing status breakdown, paginated listings, order/revenue totals and
 * the most recent paid sales. All figures are aggregated server-side.
 * The seller summary reuses the list pipeline via a one-row lookup so the
 * DTO shape never drifts between list and detail.
 */
export async function getAdminSellerDetail(
  sellerId: string,
  options: { page: number; limit: number },
): Promise<AdminSellerDetail> {
  const id = new Types.ObjectId(sellerId);
  const exists = await UserProfile.findById(id).select("_id").lean();
  if (!exists) throw new NotFoundError("Seller");

  const skip = (options.page - 1) * options.limit;

  const [sellerRow, listingTotal, listingDocs, statusGroups, ordersReceived, paidSales, recentPayments] =
    await Promise.all([
      UserProfile.aggregate<JoinedSellerRow>([
        { $match: { _id: id } },
        {
          $lookup: {
            from: "listings",
            let: { sellerId: "$_id" },
            pipeline: [
              { $match: { $expr: { $eq: ["$sellerId", "$$sellerId"] } } },
              { $count: "count" },
            ],
            as: "listingStats",
          },
        },
        {
          $lookup: {
            from: "sellerApplications",
            localField: "_id",
            foreignField: "userId",
            as: "applications",
          },
        },
      ]).then((rows) => rows[0] ?? null),
      Listing.countDocuments({ sellerId: id }),
      Listing.find({ sellerId: id })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(options.limit)
        .lean<ListingDocument[]>(),
      Listing.aggregate<{ _id: string; count: number }>([
        { $match: { sellerId: id } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Order.countDocuments({ sellerId: id, status: { $nin: ["cancelled", "refunded"] } }),
      aggregateSellerPaidSales(id),
      Payment.find({
        sellerId: id,
        status: "paid",
        refundStatus: { $nin: ["processing", "succeeded"] },
      })
        .sort({ paidAt: -1, createdAt: -1 })
        .limit(5)
        .select("orderId amount currency paidAt buyerId")
        .lean<
          Array<{
            orderId: Types.ObjectId;
            amount: number;
            currency: string;
            paidAt: Date | null;
            buyerId: Types.ObjectId;
          }>
        >(),
    ]);

  if (!sellerRow) throw new NotFoundError("Seller");

  const uniqueIds = (ids: Types.ObjectId[]): Types.ObjectId[] =>
    Array.from(new Map(ids.map((value) => [String(value), value])).values());

  const saleOrderIds = uniqueIds(recentPayments.map((p) => p.orderId));
  const saleBuyerIds = uniqueIds(recentPayments.map((p) => p.buyerId));
  const [saleOrders, saleBuyers] = await Promise.all([
    saleOrderIds.length > 0
      ? Order.find({ _id: { $in: saleOrderIds } })
          .select("_id orderNumber listingId")
          .lean<Array<{ _id: Types.ObjectId; orderNumber: string; listingId: Types.ObjectId }>>()
      : Promise.resolve([]),
    saleBuyerIds.length > 0
      ? UserProfile.find({ _id: { $in: saleBuyerIds } })
          .select("_id name")
          .lean<Array<{ _id: Types.ObjectId; name: string }>>()
      : Promise.resolve([]),
  ]);
  const orderById = new Map(saleOrders.map((o) => [String(o._id), o]));
  const saleListingIds = uniqueIds(saleOrders.map((o) => o.listingId));
  const saleListings = saleListingIds.length > 0
    ? await Listing.find({ _id: { $in: saleListingIds } })
        .select("_id title")
        .lean<Array<{ _id: Types.ObjectId; title: string }>>()
    : [];
  const listingTitleById = new Map(saleListings.map((l) => [String(l._id), l.title]));
  const buyerNameById = new Map(saleBuyers.map((b) => [String(b._id), b.name]));

  const listingsByStatus: Record<string, number> = {};
  for (const group of statusGroups) listingsByStatus[group._id] = group.count;

  const totalPages = Math.ceil(listingTotal / options.limit);

  return {
    seller: toDto(sellerRow),
    listingsByStatus,
    totalOrdersReceived: ordersReceived,
    lifetimePaidRevenue: paidSales.revenue,
    recentSales: recentPayments.map((payment) => {
      const order = orderById.get(String(payment.orderId));
      return {
        orderId: String(payment.orderId),
        orderNumber: order?.orderNumber ?? "—",
        listingTitle: order
          ? (listingTitleById.get(String(order.listingId)) ?? "Listing unavailable")
          : "Listing unavailable",
        buyerName: buyerNameById.get(String(payment.buyerId)) ?? null,
        amount: payment.amount,
        currency: payment.currency,
        paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
      };
    }),
    listings: {
      items: listingDocs.map((listing) => ({
        id: String(listing._id),
        title: listing.title,
        price: listing.price,
        status: listing.status,
        isFeatured: listing.isFeatured === true,
        views: listing.views ?? 0,
        image: listing.images?.[0] ?? null,
        createdAt: toIso(listing.createdAt) ?? new Date(0).toISOString(),
      })),
      meta: {
        page: options.page,
        limit: options.limit,
        total: listingTotal,
        totalPages,
        hasNext: options.page < totalPages,
      },
    },
  };
}
