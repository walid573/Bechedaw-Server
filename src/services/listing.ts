import type { HydratedDocument, SortOrder } from "mongoose";
import { Listing, type ListingDocument } from "../models/listing";

export type ListingDoc = HydratedDocument<ListingDocument>;

export interface CreateListingInput {
  sellerId: string;
  categoryId: string;
  title: string;
  description: string;
  price: number;
  condition: "new" | "like_new" | "good" | "fair";
  images: string[];
  location?: string | null;
}

export interface UpdateListingInput {
  title?: string;
  description?: string;
  price?: number;
  condition?: "new" | "like_new" | "good" | "fair";
  images?: string[];
  location?: string;
}

/**
 * Create a listing. Server-managed fields are always forced here — never
 * taken from the request body. New listings start as `pending`.
 */
export async function createListing(
  input: CreateListingInput,
): Promise<Record<string, unknown>> {
  const listing = new Listing({
    ...input,
    status: "pending",
    approvedAt: null,
    approvedBy: null,
    rejectionReason: null,
  });
  await listing.save();
  return listing.toObject() as unknown as Record<string, unknown>;
}

/** Paginated active listings with safe category/seller projections. */
export async function listActiveListings(
  filter: Record<string, unknown>,
  sort: Record<string, SortOrder>,
  page: number,
  limit: number,
) {
  return Listing.find(filter)
    .sort(sort)
    .skip((page - 1) * limit)
    .limit(limit)
    .populate("categoryId", "name slug")
    .populate("sellerId", "name image")
    .lean();
}

export async function countListings(filter: Record<string, unknown>): Promise<number> {
  return Listing.countDocuments(filter);
}

/** Public single-listing read: only active listings are visible. */
export async function getActiveListingById(id: string) {
  return Listing.findOne({ _id: id, status: "active" })
    .populate("categoryId", "name slug")
    .populate("sellerId", "name image")
    .lean();
}

/** Find any listing by id (used for owner operations). */
export async function findListingById(id: string): Promise<ListingDoc | null> {
  return Listing.findById(id);
}

/**
 * Apply an already-validated partial update. Only allowlisted fields are
 * assigned here; moderation fields are never taken from the request.
 *
 * A `rejected` listing that its owner edits re-enters the moderation queue
 * (`pending`, previous rejection reason cleared) because the edited content
 * has never been reviewed. Without this the listing would stay invisible to
 * the public marketplace forever, and the seller dashboard already tells
 * sellers to "edit to resubmit". Every other status (`pending`, `active`,
 * `sold`) is preserved exactly as it was.
 */
export async function updateListing(
  listing: ListingDoc,
  updates: UpdateListingInput,
): Promise<Record<string, unknown>> {
  if (updates.title !== undefined) listing.title = updates.title;
  if (updates.description !== undefined) listing.description = updates.description;
  if (updates.price !== undefined) listing.price = updates.price;
  if (updates.condition !== undefined) listing.condition = updates.condition;
  if (updates.images !== undefined) listing.images = updates.images;
  if (updates.location !== undefined) listing.location = updates.location;

  if (listing.status === "rejected") {
    listing.status = "pending";
    listing.rejectionReason = null;
    listing.approvedAt = null;
    listing.approvedBy = null;
  }

  await listing.save();
  return listing.toObject() as unknown as Record<string, unknown>;
}

/** Hard delete guarded by dependency checks performed in the route. */
export async function deleteListing(listing: ListingDoc): Promise<void> {
  await listing.deleteOne();
}