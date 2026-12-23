import { default as mongoose, type HydratedDocument, type SortOrder } from "mongoose";
import { Listing, type ListingDocument } from "../models/listing.ts";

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
    isFeatured: false,
    removedAt: null,
    removedBy: null,
    removalReason: null,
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
  options?: { collation?: { locale: string; strength: number } },
) {
  let query = Listing.find(filter).sort(sort).skip((page - 1) * limit).limit(limit);
  if (options?.collation) {
    query = query.collation(options.collation);
  }
  return query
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

/* ------------------------------------------------------------------ */
/* Reservation indicator                                               */
/* ------------------------------------------------------------------ */

/**
 * Which of the given listings currently have a pending order.
 *
 * The pending order IS the reservation: a listing stays `active` in its own
 * lifecycle, but while a `pending` order references it, no second buyer can
 * start checkout (the `one_pending_order_per_listing` partial unique index on
 * `orders` is the authoritative protection). When that order is cancelled,
 * fails, or expires, the pending document disappears and the listing becomes
 * available again automatically — no denormalised flag to maintain.
 *
 * Performance: ONE batched query per page/detail read, served by the
 * `one_pending_order_per_listing` partial index ({listingId: 1} where
 * status: "pending"). No per-card queries. Only `listingId` is projected, so
 * no buyer, amount, or other private order data is ever touched.
 */
export async function getReservedListingIds(
  listingIds: unknown[],
): Promise<Set<string>> {
  const db = mongoose.connection.db;
  if (!db || listingIds.length === 0) return new Set();

  const pending = await db
    .collection("orders")
    .find(
      { listingId: { $in: listingIds }, status: "pending" },
      { projection: { listingId: 1 } },
    )
    .toArray();
  return new Set(pending.map((order) => String(order.listingId)));
}

/**
 * Attaches the derived `isReserved` flag to listing documents/DTOs.
 * Calculated from actual pending orders — never from client input.
 */
export async function attachReservationFlags<
  T extends { _id: unknown },
>(docs: T[]): Promise<Array<T & { isReserved: boolean }>> {
  const reservedIds = await getReservedListingIds(
    docs.map((doc) => doc._id),
  );
  return docs.map((doc) => ({
    ...doc,
    isReserved: reservedIds.has(String(doc._id)),
  }));
}

/* ------------------------------------------------------------------ */
/* Popularity view recording                                           */
/* ------------------------------------------------------------------ */

/**
 * How long a single viewer is deduplicated per listing. Views are recorded
 * only through `recordListingView` (fired by the detail page client, never by
 * server renders or list fetches), and repeat views from the same viewer
 * within this window do not inflate the count. The store is process-local —
 * a best-effort guard for the single-instance deployment, not a security
 * boundary; the count itself is only ever mutated here.
 */
export const VIEW_DEDUP_TTL_MS = 30 * 60 * 1000;
const VIEW_DEDUP_MAX_ENTRIES = 1000;
const recentViewers = new Map<string, number>();

function pruneRecentViewers(now: number): void {
  if (recentViewers.size <= VIEW_DEDUP_MAX_ENTRIES) return;
  for (const [key, seenAt] of recentViewers) {
    if (now - seenAt >= VIEW_DEDUP_TTL_MS || recentViewers.size > VIEW_DEDUP_MAX_ENTRIES) {
      recentViewers.delete(key);
    }
  }
}

export interface RecordedListingView {
  counted: boolean;
  views: number;
}

/**
 * Atomically increments an active listing's view count unless the same viewer
 * was already counted within the dedup window. Returns null when the listing
 * does not exist or is not active. Legacy documents without `views` start
 * from the schema default / `$inc` creation (treated as 0).
 */
export async function recordListingView(
  listingId: string,
  viewerKey: string,
): Promise<RecordedListingView | null> {
  const now = Date.now();
  pruneRecentViewers(now);
  const dedupKey = `${listingId}:${viewerKey}`;
  const seenAt = recentViewers.get(dedupKey);

  if (seenAt !== undefined && now - seenAt < VIEW_DEDUP_TTL_MS) {
    const existing = await Listing.findOne({ _id: listingId, status: "active" })
      .select("views")
      .lean<{ views?: number } | null>();
    return existing ? { counted: false, views: existing.views ?? 0 } : null;
  }

  const updated = await Listing.findOneAndUpdate(
    { _id: listingId, status: "active" },
    { $inc: { views: 1 } },
    { returnDocument: "after" },
  )
    .select("views")
    .lean<{ views?: number } | null>();

  if (!updated) return null;

  recentViewers.set(dedupKey, now);
  return { counted: true, views: updated.views ?? 0 };
}