/**
 * Admin review moderation (`/api/v1/admin/reviews`).
 *
 * Read side: one aggregation joins every review with its reviewer, seller,
 * listing and order so the dashboard shows real context, with rating filters,
 * search, sorting, pagination and status counts computed by MongoDB.
 *
 * Moderation side: an admin may remove a review with a mandatory reason. The
 * reason is persisted by appending user-facing notifications to the affected
 * users' existing embedded `users.notifications[]` arrays (seller + reviewer)
 * - no schema change, no new collection, and notification contents are never
 * exposed through admin list DTOs or public APIs.
 */

import { Types } from "mongoose";
import { Review } from "../models/review.ts";
import { NotFoundError, ValidationError } from "../shared/http/errors.ts";
import { createNotification } from "./notifications.ts";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type AdminReviewSort = "newest" | "oldest" | "rating_desc" | "rating_asc";

export interface AdminReviewDto {
  id: string;
  rating: number;
  comment: string;
  createdAt: string;
  reviewer: { id: string; name: string; email: string } | null;
  seller: { id: string; name: string } | null;
  listing: { id: string; title: string; image: string | null } | null;
  order: { id: string; orderNumber: string; status: string } | null;
}

export interface AdminReviewCounts {
  total: number;
  rating1: number;
  rating2: number;
  rating3: number;
  rating4: number;
  rating5: number;
}

export interface AdminReviewsPage {
  data: AdminReviewDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: AdminReviewCounts;
  };
}

export interface AdminReviewRemoval {
  id: string;
  orderId: string;
  notified: { seller: boolean; reviewer: boolean };
}

/* ------------------------------------------------------------------ */
/* Read side                                                           */
/* ------------------------------------------------------------------ */

interface JoinedReviewRow {
  _id: Types.ObjectId;
  rating: number;
  comment: string;
  createdAt: Date;
  reviewer: Array<{ _id: Types.ObjectId; name: string; email: string }>;
  seller: Array<{ _id: Types.ObjectId; name: string }>;
  listing: Array<{ _id: Types.ObjectId; title: string; images: string[] }>;
  order: Array<{ _id: Types.ObjectId; orderNumber: string; status: string }>;
}

interface ReviewFacets {
  items: JoinedReviewRow[];
  total: Array<{ count: number }>;
  byRating: Array<{ _id: number; count: number }>;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function firstOrNull<T>(values: T[] | undefined): T | null {
  return values && values.length > 0 ? (values[0] ?? null) : null;
}

function toDto(row: JoinedReviewRow): AdminReviewDto {
  const reviewer = firstOrNull(row.reviewer);
  const seller = firstOrNull(row.seller);
  const listing = firstOrNull(row.listing);
  const order = firstOrNull(row.order);

  return {
    id: String(row._id),
    rating: row.rating,
    comment: row.comment,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : "",
    reviewer: reviewer
      ? { id: String(reviewer._id), name: reviewer.name, email: reviewer.email }
      : null,
    seller: seller ? { id: String(seller._id), name: seller.name } : null,
    listing: listing
      ? {
          id: String(listing._id),
          title: listing.title,
          image: Array.isArray(listing.images) && listing.images[0] ? listing.images[0] : null,
        }
      : null,
    order: order
      ? {
          id: String(order._id),
          orderNumber: order.orderNumber,
          status: order.status,
        }
      : null,
  };
}

export async function listAdminReviews(options: {
  search?: string;
  rating?: number;
  sort?: AdminReviewSort;
  page: number;
  limit: number;
}): Promise<AdminReviewsPage> {
  const sort: Record<string, 1 | -1> =
    options.sort === "oldest"
      ? { createdAt: 1, _id: 1 }
      : options.sort === "rating_desc"
        ? { rating: -1, createdAt: -1, _id: -1 }
        : options.sort === "rating_asc"
          ? { rating: 1, createdAt: -1, _id: -1 }
          : { createdAt: -1, _id: -1 };

  const search = options.search?.trim();
  const searchCondition = search
    ? {
        $or: [
          { "reviewer.name": new RegExp(escapeRegex(search), "i") },
          { "reviewer.email": new RegExp(escapeRegex(search), "i") },
          { "seller.name": new RegExp(escapeRegex(search), "i") },
          { "listing.title": new RegExp(escapeRegex(search), "i") },
          { "order.orderNumber": new RegExp(escapeRegex(search), "i") },
          { comment: new RegExp(escapeRegex(search), "i") },
        ],
      }
    : null;

  const ratingCondition = options.rating ? { rating: options.rating } : null;

  // The rating summary must always describe the COMPLETE review dataset,
  // independent of the active rating/search filters — selecting "4 stars"
  // must never zero out the other ratings' counts. So the distribution is
  // computed by a separate, unfiltered aggregation (single cheap $facet over
  // the reviews collection, no lookups), while the filtered pipeline below
  // keeps owning the paginated rows and the filtered pagination total.
  const [facetResult, unfilteredFacet] = await Promise.all([
    Review.aggregate<ReviewFacets>([
    {
      $lookup: {
        from: "users",
        localField: "reviewerId",
        foreignField: "_id",
        as: "reviewer",
        pipeline: [{ $project: { name: 1, email: 1 } }],
      },
    },
    {
      $lookup: {
        from: "users",
        localField: "sellerId",
        foreignField: "_id",
        as: "seller",
        pipeline: [{ $project: { name: 1 } }],
      },
    },
    {
      $lookup: {
        from: "listings",
        localField: "listingId",
        foreignField: "_id",
        as: "listing",
        pipeline: [{ $project: { title: 1, images: 1 } }],
      },
    },
    {
      $lookup: {
        from: "orders",
        localField: "orderId",
        foreignField: "_id",
        as: "order",
        pipeline: [{ $project: { orderNumber: 1, status: 1 } }],
      },
    },
    ...(ratingCondition ? [{ $match: ratingCondition }] : []),
    ...(searchCondition ? [{ $match: searchCondition }] : []),
      {
        $facet: {
          items: [
            { $sort: sort },
            { $skip: (options.page - 1) * options.limit },
            { $limit: options.limit },
          ],
          total: [{ $count: "count" }],
          byRating: [{ $group: { _id: "$rating", count: { $sum: 1 } } }],
        },
      },
    ]),
    // Unfiltered: authoritative totals + per-rating distribution.
    Review.aggregate<ReviewFacets>([
      {
        $facet: {
          total: [{ $count: "count" }],
          byRating: [{ $group: { _id: "$rating", count: { $sum: 1 } } }],
        },
      },
    ]),
  ]);

  // $facet always emits exactly one document per aggregation; its arrays are
  // empty when there are no matching reviews.
  const filteredFacet = facetResult?.[0];
  const unfiltered = unfilteredFacet?.[0];

  const rows = filteredFacet?.items ?? [];
  // Filtered total drives pagination of the displayed list.
  const total = filteredFacet?.total[0]?.count ?? 0;
  const totalPages = Math.ceil(total / options.limit);

  // Global summary — authoritative rating distribution for the filter tabs.
  const globalTotal = unfiltered?.total[0]?.count ?? 0;
  const counts: AdminReviewCounts = {
    total: globalTotal,
    rating1: 0,
    rating2: 0,
    rating3: 0,
    rating4: 0,
    rating5: 0,
  };
  for (const row of unfiltered?.byRating ?? []) {
    if (row._id >= 1 && row._id <= 5) {
      counts[`rating${row._id}` as keyof AdminReviewCounts] = row.count;
    }
  }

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
/* Moderation                                                          */
/* ------------------------------------------------------------------ */

/**
 * Appends a user-facing notification to a user's embedded notifications array,
 * keeping the array bounded to its 20 most recent entries. Best-effort: a
 * missing user profile must never fail the moderation itself.
 * Delegates to the shared notification service.
 */
async function appendModerationNotification(options: {
  userId: Types.ObjectId | null;
  type: string;
  title: string;
  body: string;
  relatedId: Types.ObjectId;
}): Promise<boolean> {
  if (!options.userId) return false;
  const result = await createNotification({
    userId: options.userId,
    type: options.type as import("./notifications.ts").NotificationType,
    title: options.title,
    body: options.body,
    relatedId: options.relatedId,
  });
  return result.modified;
}

/**
 * Removes a review on behalf of an admin.
 *
 * Atomic `findOneAndDelete` - either the review is gone or the caller learns
 * it vanished concurrently. The mandatory reason is delivered to the seller
 * and the reviewer as notifications in their existing embedded arrays.
 *
 * Consequence that is deliberately preserved (and surfaced in the UI): the
 * `orderId` unique index means the delivered order becomes eligible for a new
 * review once its review is removed.
 */
export async function deleteAdminReview(options: {
  reviewId: string;
  reason: string;
}): Promise<AdminReviewRemoval> {
  const deleted = await Review.findOneAndDelete({
    _id: new Types.ObjectId(options.reviewId),
  }).lean<{
    _id: Types.ObjectId;
    orderId: Types.ObjectId;
    reviewerId: Types.ObjectId;
    sellerId: Types.ObjectId;
    listingId: Types.ObjectId;
  } | null>();

  if (!deleted) throw new NotFoundError("Review");

  const reason = options.reason.trim();
  const sellerNotified = await appendModerationNotification({
    userId: deleted.sellerId,
    type: "review_moderated",
    title: "A review on your listing was removed",
    body: `A moderator removed one of your reviews. Reason: ${reason}`,
    relatedId: deleted._id,
  });

  const reviewerNotified = await appendModerationNotification({
    userId: deleted.reviewerId,
    type: "review_moderated",
    title: "Your review was removed",
    body: `A moderator removed your review. Reason: ${reason}`,
    relatedId: deleted._id,
  });

  return {
    id: String(deleted._id),
    orderId: String(deleted.orderId),
    notified: { seller: sellerNotified, reviewer: reviewerNotified },
  };
}

/** Guard used by the route so blank reasons never reach the service. */
export function assertModerationReason(reason: string): void {
  if (reason.trim().length < 3) {
    throw new ValidationError("A moderation reason of at least 3 characters is required");
  }
}
