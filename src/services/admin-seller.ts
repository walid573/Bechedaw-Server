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
