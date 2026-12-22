import { Types } from "mongoose";
import { Listing, type ListingDocument } from "../models/listing.ts";
import { AlreadyDecidedError, NotFoundError } from "../shared/http/errors.ts";
import { createNotification, NotificationType } from "./notifications.ts";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

interface PopulatedCategory {
  _id: Types.ObjectId;
  name: string;
  slug: string;
}

interface PopulatedSeller {
  _id: Types.ObjectId;
  name: string;
  image?: string | null;
}

/**
 * Shape of a lean listing after populating categoryId/sellerId. The raw
 * ObjectId fallback covers dangling references where populate found nothing.
 */
interface PopulatedListingDoc extends Omit<ListingDocument, "categoryId" | "sellerId"> {
  categoryId: PopulatedCategory | Types.ObjectId | null;
  sellerId: PopulatedSeller | Types.ObjectId | null;
}

export interface AdminListingDto {
  id: string;
  title: string;
  description: string;
  price: number;
  currency: "BDT";
  condition: ListingDocument["condition"];
  status: ListingDocument["status"];
  images: string[];
  location: string | null;
  category: { id: string; name: string; slug: string } | null;
  /** Safe public seller fields only (never email/authUserId/role/etc.). */
  seller: { id: string; name: string; image: string | null } | null;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminListingsPage {
  data: AdminListingDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: {
      total: number;
      pending: number;
      active: number;
      rejected: number;
      sold: number;
    };
  };
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isPopulatedCategory(value: unknown): value is PopulatedCategory {
  return (
    !!value &&
    typeof value === "object" &&
    "_id" in value &&
    "name" in value &&
    "slug" in value
  );
}

function isPopulatedSeller(value: unknown): value is PopulatedSeller {
  return !!value && typeof value === "object" && "_id" in value && "name" in value;
}

/** Explicit allowlisted admin DTO — never spreads the raw Mongo document. */
function toAdminListingDto(doc: PopulatedListingDoc): AdminListingDto {
  const category = isPopulatedCategory(doc.categoryId) ? doc.categoryId : null;
  const seller = isPopulatedSeller(doc.sellerId) ? doc.sellerId : null;

  return {
    id: String(doc._id),
    title: doc.title,
    description: doc.description,
    price: doc.price,
    currency: "BDT",
    condition: doc.condition,
    status: doc.status,
    images: doc.images ?? [],
    location: doc.location ?? null,
    category: category
      ? { id: String(category._id), name: category.name, slug: category.slug }
      : null,
    seller: seller
      ? {
          id: String(seller._id),
          name: seller.name,
          image: seller.image ?? null,
        }
      : null,
    approvedAt: toIso(doc.approvedAt),
    approvedBy: doc.approvedBy ? String(doc.approvedBy) : null,
    rejectionReason: doc.rejectionReason ?? null,
    createdAt: toIso(doc.createdAt) ?? new Date(0).toISOString(),
    updatedAt: toIso(doc.updatedAt) ?? new Date(0).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Queries / moderation                                                */
/* ------------------------------------------------------------------ */

/** Paginated admin listing management queue with status, search, category, seller, and date filters. */
export async function listAdminListings(options: {
  status?: ListingDocument["status"];
  search?: string;
  categoryId?: string;
  sellerId?: string;
  dateRange?: "all" | "7d" | "30d";
  sort?: "newest" | "oldest";
  page: number;
  limit: number;
}): Promise<AdminListingsPage> {
  const filter: Record<string, unknown> = {};
  if (options.status) filter.status = options.status;
  if (options.categoryId) filter.categoryId = new Types.ObjectId(options.categoryId);
  if (options.sellerId) filter.sellerId = new Types.ObjectId(options.sellerId);
  if (options.search && options.search.trim().length > 0) {
    filter.title = new RegExp(escapeRegex(options.search.trim()), "i");
  }
  if (options.dateRange === "7d" || options.dateRange === "30d") {
    const days = options.dateRange === "7d" ? 7 : 30;
    filter.createdAt = { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };
  }

  const sortOrder = options.sort === "oldest" ? 1 : -1;
  const skip = (options.page - 1) * options.limit;

  const [total, docs, totalAll, pending, active, rejected, sold] = await Promise.all([
    Listing.countDocuments(filter),
    Listing.find(filter)
      .sort({ createdAt: sortOrder, _id: sortOrder })
      .skip(skip)
      .limit(options.limit)
      .populate("categoryId", "name slug")
      .populate("sellerId", "name image")
      .lean(),
    Listing.countDocuments({}),
    Listing.countDocuments({ status: "pending" }),
    Listing.countDocuments({ status: "active" }),
    Listing.countDocuments({ status: "rejected" }),
    Listing.countDocuments({ status: "sold" }),
  ]);

  const totalPages = Math.ceil(total / options.limit);

  return {
    data: docs.map((doc) => toAdminListingDto(doc as unknown as PopulatedListingDoc)),
    meta: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages,
      hasNext: options.page < totalPages,
      counts: {
        total: totalAll,
        pending,
        active,
        rejected,
        sold,
      },
    },
  };
}

/** Paginated admin moderation queue: pending listings only, newest first. */
export async function listPendingListings(
  page: number,
  limit: number,
): Promise<Omit<AdminListingsPage, "meta"> & { meta: Omit<AdminListingsPage["meta"], "counts"> }> {
  const result = await listAdminListings({ status: "pending", page, limit });
  const { counts: _counts, ...meta } = result.meta;
  return {
    data: result.data,
    meta,
  };
}

/**
 * Approve a pending listing: `pending → active`, recording the admin and
 * timestamp. Uses an atomic status guard so concurrent moderation requests
 * cannot both succeed.
 */
export async function approveListing(
  listingId: string,
  adminId: string,
): Promise<AdminListingDto> {
  const existing = await Listing.findById(listingId).select("_id status").lean();
  if (!existing) {
    throw new NotFoundError("Listing not found");
  }
  if (existing.status !== "pending") {
    throw new AlreadyDecidedError(
      `Listing is already ${existing.status} and cannot be approved`,
    );
  }

  const updated = await Listing.findOneAndUpdate(
    { _id: listingId, status: "pending" },
    {
      $set: {
        status: "active",
        approvedAt: new Date(),
        approvedBy: new Types.ObjectId(adminId),
        rejectionReason: null,
      },
    },
    { new: true, runValidators: true },
  )
    .populate("categoryId", "name slug")
    .populate("sellerId", "name image")
    .lean();

  if (!updated) {
    throw new AlreadyDecidedError("Listing is no longer pending and cannot be approved");
  }

  // Notify the seller that their listing was approved. Best-effort: a failed
  // notification never reverses a successful moderation decision.
  const sellerId = (updated.sellerId as { _id?: Types.ObjectId } | null)?._id;
  if (sellerId) {
    await createNotification({
      userId: sellerId,
      type: NotificationType.LISTING_APPROVED,
      title: "Listing approved",
      body: `Your listing “${updated.title}” has been approved and is now live on the marketplace.`,
      relatedId: updated._id,
    });
  }

  return toAdminListingDto(updated as unknown as PopulatedListingDoc);
}

/**
 * Reject a pending listing: `pending → rejected` with a required reason.
 * Approval fields are cleared so a rejected listing never carries approval
 * metadata.
 */
export async function rejectListing(
  listingId: string,
  reason: string,
): Promise<AdminListingDto> {
  const existing = await Listing.findById(listingId).select("_id status").lean();
  if (!existing) {
    throw new NotFoundError("Listing not found");
  }
  if (existing.status !== "pending") {
    throw new AlreadyDecidedError(
      `Listing is already ${existing.status} and cannot be rejected`,
    );
  }

  const updated = await Listing.findOneAndUpdate(
    { _id: listingId, status: "pending" },
    {
      $set: {
        status: "rejected",
        rejectionReason: reason,
        approvedAt: null,
        approvedBy: null,
      },
    },
    { new: true, runValidators: true },
  )
    .populate("categoryId", "name slug")
    .populate("sellerId", "name image")
    .lean();

  if (!updated) {
    throw new AlreadyDecidedError("Listing is no longer pending and cannot be rejected");
  }

  // Notify the seller that their listing was rejected. Best-effort: a failed
  // notification never reverses a successful moderation decision.
  const sellerId = (updated.sellerId as { _id?: Types.ObjectId } | null)?._id;
  if (sellerId) {
    await createNotification({
      userId: sellerId,
      type: NotificationType.LISTING_REJECTED,
      title: "Listing rejected",
      body: `Your listing “${updated.title}” was rejected. Reason: ${reason}`,
      relatedId: updated._id,
    });
  }

  return toAdminListingDto(updated as unknown as PopulatedListingDoc);
}
