import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { Types, default as mongoose, type SortOrder } from "mongoose";

import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller.ts";
import { verifyBetterAuthJwt } from "../config/jwt.ts";
import {
  createListing,
  listActiveListings,
  countListings,
  getActiveListingById,
  findListingById,
  recordListingView,
  updateListing,
  deleteListing,
  attachReservationFlags,
  getReservedListingIds,
  type UpdateListingInput,
} from "../services/listing.ts";
import { Category } from "../models/category.ts";
import { Listing } from "../models/listing.ts";
import { UserProfile } from "../models/user.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import { NotFoundError, ForbiddenError, ConflictError, ValidationError } from "../shared/http/errors.ts";

const router = Router();

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const conditions = ["new", "like_new", "good", "fair"] as const;

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const paramIdSchema = z.object({ id: objectIdString });

/**
 * Normalizes repeated (`?category=a&category=b`) and comma-joined
 * (`?category=a,b`) query values into a flat string array. Express parses
 * repeated keys as arrays; the browse UI appends one param per selection.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toStringArray(input: unknown): unknown {
  if (input === undefined || input === null) return input;
  const values = Array.isArray(input) ? input : [input];
  return values
    .flatMap((value) => String(value).split(","))
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

const listQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(12),
    category: z.preprocess(
      toStringArray,
      z.array(z.string().min(1)).optional(),
    ),
    minPrice: z.coerce.number().min(0).optional(),
    maxPrice: z.coerce.number().min(0).optional(),
    condition: z.preprocess(
      toStringArray,
      z.array(z.enum(conditions)).optional(),
    ),
    location: z.string().min(1).optional(),
    // `featured=true` restricts the public list to admin-featured active
    // listings (homepage Featured section). Status is always forced active.
    featured: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    sort: z
      .enum([
        "newest",
        "price_asc",
        "price_desc",
        "name_asc",
        "name_desc",
        "popularity",
        "relevance",
      ])
      .default("newest"),
    q: z.string().min(1).optional(),
  })
  .refine(
    (data) =>
      data.minPrice === undefined ||
      data.maxPrice === undefined ||
      data.minPrice <= data.maxPrice,
    {
      message: "minPrice must be less than or equal to maxPrice",
      path: ["minPrice"],
    },
  );

const createListingSchema = z
  .object({
    title: z.string().trim().min(3).max(100),
    description: z.string().trim().min(10).max(2000),
    // Minimum 1 matches the client form rule: a listing cannot be free.
    price: z.number().int().min(1),
    categoryId: objectIdString,
    condition: z.enum(conditions),
    images: z.array(z.string().url()).max(10).optional(),
    location: z.string().trim().max(200).optional(),
  })
  .strict();

// Strict: server-managed fields (sellerId, status, approvedAt, approvedBy,
// rejectionReason, views, timestamps) are rejected with 400 rather than
// silently ignored. At least one editable field must be present.
// Listing images may be absolute http(s) URLs (Cloudinary uploads) OR safe
// local public-asset paths such as "/listing-books.jpg" — seeded and legacy
// listings store local paths that are served from the app's public directory.
// Reject protocol-relative (//host) and traversal (../) paths; mirror the
// admin category image rule.
const LISTING_IMAGE_PATH_PATTERN = /^\/(?!\/)[A-Za-z0-9._~%\-/]+$/;

function isValidListingImage(value: string): boolean {
  if (LISTING_IMAGE_PATH_PATTERN.test(value)) {
    return !value.split("/").some((segment) => segment === ".." || segment === ".");
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

const updateListingSchema = z
  .object({
    title: z.string().trim().min(3).max(100).optional(),
    description: z.string().trim().min(10).max(2000).optional(),
    // Same floor as creation so edits cannot set a zero price either.
    price: z.number().int().min(1).optional(),
    categoryId: objectIdString.optional(),
    condition: z.enum(conditions).optional(),
    images: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(2048)
          .refine(isValidListingImage, {
            message: "Each image must be an uploaded image URL or a local asset path",
          }),
      )
      .max(10)
      .optional(),
    location: z.string().trim().max(200).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided for update",
  });

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Remove Mongoose internals from a listing before sending it out. */
function toSafeListing(doc: object): Record<string, unknown> {
  const safe = { ...(doc as Record<string, unknown>) };
  delete safe.__v;
  return safe;
}

/** Authenticated marketplace user attached by `authenticate`. */
function authUser(req: Request): AuthUser {
  return (req as AuthenticatedRequest).user as AuthUser;
}

/** True when the authenticated marketplace user owns the listing. */
function isOwner(listingSellerId: unknown, userId: string): boolean {
  return String(listingSellerId) === String(userId);
}

/**
 * Resolves the caller from an optional `Authorization: Bearer <jwt>` header.
 * Used by the single-listing GET which is public for active listings but lets
 * the owner or an admin read non-public listings.
 */
async function getOptionalViewer(req: Request): Promise<AuthUser | null> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return null;

  try {
    const payload = await verifyBetterAuthJwt(token);
    const profile = await UserProfile.findOne({
      authUserId: String(payload.sub ?? ""),
    }).lean<AuthUser>();
    if (!profile || profile.isBanned) return null;
    return { ...profile, _id: profile._id.toString() };
  } catch {
    return null;
  }
}

/** Escapes a literal string for safe use inside an anchored RegExp. */
function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds an anchored, case-insensitive location matcher. A selected city
 * matches either the city itself or the city as the first comma-delimited
 * segment of a stored "City, Area" location (e.g. "Dhaka, Dhanmondi").
 * Only two spellings are unified (Chattogram/Chittagong); everything else
 * is matched literally (apart from case) so free-text locations keep working
 * without broad substring matching.
 */
function locationFilterPattern(location: string): RegExp {
  const normalized = location.trim().toLowerCase();
  const cityPattern =
    normalized === "chattogram" || normalized === "chittagong"
      ? "(?:chattogram|chittagong)"
      : escapeRegExpLiteral(location.trim());
  return new RegExp(`^\\s*${cityPattern}(?:\\s*,.*)?\\s*$`, "i");
}

/**
 * Deduplication identity for popularity view recording. The Next.js proxy
 * forwards a per-browser `x-viewer-key`; signed-in callers key by subject;
 * everyone else falls back to source IP. This is a best-effort inflation
 * guard only — never a security boundary.
 */
async function listingViewerKey(req: Request): Promise<string> {
  const forwardedKey = req.headers["x-viewer-key"];
  if (typeof forwardedKey === "string" && forwardedKey.trim().length > 0) {
    return `k:${forwardedKey.trim().slice(0, 128)}`;
  }

  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    try {
      const payload = await verifyBetterAuthJwt(header.slice("Bearer ".length).trim());
      const subject = String(payload.sub ?? "").trim();
      if (subject) return `u:${subject}`;
    } catch {
      // Fall through to IP-based keying.
    }
  }

  return `ip:${req.ip ?? "unknown"}`;
}

/**
 * A listing that has been referenced by an order, payment, or review must not
 * be hard-deleted (historical records are retained per doc 03 §5).
 */
/**
 * Orders that are mid-fulfilment for this listing. While any exist, the
 * seller must not change critical listing content (title, description,
 * price, images) out from under the buyer — the order keeps its amount
 * snapshot, but the listing the buyer purchased must stay recognisable.
 */
async function hasInProgressOrders(listingId: unknown): Promise<boolean> {
  const db = mongoose.connection.db;
  if (!db) return false;
  const count = await db
    .collection("orders")
    .countDocuments({ listingId, status: { $in: ["confirmed", "shipped"] } });
  return count > 0;
}

const CRITICAL_EDIT_FIELDS = ["title", "description", "price", "images"] as const;

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** True when the update actually changes a critical field (not a same-value resend). */
function changesCriticalFields(
  listing: { title: string; description: string; price: number; images: string[] },
  updates: Partial<Record<(typeof CRITICAL_EDIT_FIELDS)[number], unknown>>,
): boolean {
  if (updates.title !== undefined && String(updates.title).trim() !== listing.title) return true;
  if (
    updates.description !== undefined &&
    String(updates.description).trim() !== listing.description
  ) {
    return true;
  }
  if (updates.price !== undefined && Number(updates.price) !== listing.price) return true;
  if (
    updates.images !== undefined &&
    (!Array.isArray(updates.images) ||
      !sameStringArray(updates.images as string[], listing.images ?? []))
  ) {
    return true;
  }
  return false;
}

async function hasProtectedDependencies(listingId: unknown): Promise<boolean> {
  const db = mongoose.connection.db;
  if (!db) return false;

  const [orders, payments, reviews] = await Promise.all([
    db.collection("orders").countDocuments({ listingId }),
    db.collection("payments").countDocuments({ listingId: listingId }),
    db.collection("reviews").countDocuments({ listingId: listingId }),
  ]);

  return orders > 0 || payments > 0 || reviews > 0;
}

/* ------------------------------------------------------------------ */
/* GET /api/v1/listings — public, active only                          */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit, category, minPrice, maxPrice, condition, location, featured, sort, q } =
      req.validatedQuery as z.infer<typeof listQuerySchema>;

    const filter: Record<string, unknown> = { status: "active" };
    if (featured === true) filter.isFeatured = true;

    if (category && category.length > 0) {
      const categoryDocs = await Category.find({ slug: { $in: category } })
        .select("_id slug")
        .lean<Array<{ _id: unknown; slug?: string }>>();
      const foundSlugs = new Set(categoryDocs.map((doc) => doc.slug));
      const unknownSlugs = category.filter((slug) => !foundSlugs.has(slug));
      if (unknownSlugs.length > 0) {
        // Never silently return an empty page for a mistyped/stale slug:
        // surface a validation error the client can distinguish from
        // genuinely zero matching listings.
        throw new ValidationError(
          `Unknown category: ${unknownSlugs.join(", ")}`,
          { unknownSlugs },
        );
      }
      filter.categoryId = { $in: categoryDocs.map((doc) => doc._id) };
    }

    if (minPrice !== undefined || maxPrice !== undefined) {
      const priceFilter: Record<string, number> = {};
      if (minPrice !== undefined) priceFilter.$gte = minPrice;
      if (maxPrice !== undefined) priceFilter.$lte = maxPrice;
      filter.price = priceFilter;
    }

    if (condition && condition.length > 0) {
      filter.condition = { $in: condition };
    }
    if (location) filter.location = locationFilterPattern(location);
    if (q) filter.$text = { $search: q };

    let sortOption: Record<string, SortOrder> = { createdAt: -1, _id: -1 };
    let collation: { locale: string; strength: number } | undefined;
    if (sort === "price_asc") {
      sortOption = { price: 1, createdAt: -1, _id: -1 };
    } else if (sort === "price_desc") {
      sortOption = { price: -1, createdAt: -1, _id: -1 };
    } else if (sort === "name_asc") {
      sortOption = { title: 1, _id: -1 };
      collation = { locale: "en", strength: 2 };
    } else if (sort === "name_desc") {
      sortOption = { title: -1, _id: -1 };
      collation = { locale: "en", strength: 2 };
    } else if (sort === "popularity") {
      sortOption = { views: -1, createdAt: -1, _id: -1 };
    } else if (sort === "relevance" && q) {
      sortOption = { score: { $meta: "textScore" } } as unknown as Record<string, SortOrder>;
    }

    const [listings, total] = await Promise.all([
      listActiveListings(filter, sortOption, page, limit, { collation }),
      countListings(filter),
    ]);

    // Derived reservation flag (one batched indexed query for the page):
    // lets other buyers see "Reserved" while a pending order holds the item.
    const listingsWithReservation = await attachReservationFlags(listings);

    const totalPages = Math.ceil(total / limit);

    res.json({
      success: true,
      message: "OK",
      data: listingsWithReservation.map((l) => toSafeListing(l as object)),
      meta: { page, limit, total, totalPages, hasNext: page < totalPages },
    });
  }),
);

/* ------------------------------------------------------------------ */
/* GET /api/v1/listings/:id — public if active, otherwise Owner/Admin  */
/* ------------------------------------------------------------------ */

router.get(
  "/:id",
  validate({ params: paramIdSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof paramIdSchema>;
    const listing = await getActiveListingById(id);

    if (listing) {
      // Lets the owner edit form lock critical fields while an order is
      // mid-fulfilment. Boolean only — no order details are exposed.
      const inProgress = await hasInProgressOrders(listing._id);
      // Derived reservation flag from actual pending orders (single indexed
      // query). No buyer or order information is exposed alongside it.
      const reservedIds = await getReservedListingIds([listing._id]);
      const isReserved = reservedIds.has(String(listing._id));
      res.json({
        success: true,
        message: "OK",
        data: {
          ...toSafeListing(listing as object),
          isReserved,
          hasInProgressOrders: inProgress,
        },
      });
      return;
    }

    // Non-active (pending / rejected / sold) listings are visible only to
    // their owner or an admin; everyone else gets the same 404 as missing.
    const nonActive = await Listing.findById(id).lean();
    if (!nonActive) {
      throw new NotFoundError("Listing not found");
    }

    const viewer = await getOptionalViewer(req);
    const canView =
      viewer !== null &&
      (isOwner(nonActive.sellerId, viewer._id) || viewer.role === "admin");
    if (!canView) {
      throw new NotFoundError("Listing not found");
    }

    const inProgress = await hasInProgressOrders(nonActive._id);
    res.json({
      success: true,
      message: "OK",
      data: { ...toSafeListing(nonActive as object), hasInProgressOrders: inProgress },
    });
  }),
);

/* ------------------------------------------------------------------ */
/* POST /api/v1/listings/:id/view — popularity recording (public)      */
/* ------------------------------------------------------------------ */

// Records one deduplicated view for an active listing. Fired by the listing
// detail page client component (once per visit) via the Next.js proxy —
// never by list fetches, server renders, or previews, so internal data
// reads cannot inflate counts. The view count itself is not writable any
// other way: create/update schemas are strict and reject `views`.
router.post(
  "/:id/view",
  validate({ params: paramIdSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof paramIdSchema>;
    const viewerKey = await listingViewerKey(req);
    const recorded = await recordListingView(id, viewerKey);
    if (!recorded) {
      throw new NotFoundError("Listing not found");
    }
    res.json({
      success: true,
      message: recorded.counted ? "Listing view recorded" : "Listing view already counted",
      data: { id, views: recorded.views, counted: recorded.counted },
    });
  }),
);

/* ------------------------------------------------------------------ */
/* POST /api/v1/listings — approved seller creates a pending listing   */
/* ------------------------------------------------------------------ */

router.post(
  "/",
  authenticate,
  requireApprovedSeller,
  validate({ body: createListingSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const sellerId = authUser(req)._id;
    const body = req.validatedBody as z.infer<typeof createListingSchema>;

    const category = await Category.findById(body.categoryId).select("_id isActive").lean();
    if (!category) {
      throw new NotFoundError("Category not found");
    }
    if (category.isActive === false) {
      throw new ValidationError("This category is not available for new listings");
    }

    const listing = await createListing({
      sellerId,
      categoryId: body.categoryId,
      title: body.title,
      description: body.description,
      price: body.price,
      condition: body.condition,
      images: body.images ?? [],
      location: body.location ?? null,
    });

    res.status(201).json({
      success: true,
      message: "Listing created successfully",
      data: toSafeListing(listing),
    });
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/listings/:id — owner edits allowlisted fields only    */
/* ------------------------------------------------------------------ */

router.patch(
  "/:id",
  authenticate,
  requireApprovedSeller,
  validate({ params: paramIdSchema, body: updateListingSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = authUser(req)._id;
    const { id } = req.validatedParams as z.infer<typeof paramIdSchema>;
    const body = req.validatedBody as z.infer<typeof updateListingSchema>;

    const listing = await findListingById(id);
    if (!listing) {
      throw new NotFoundError("Listing not found");
    }

    if (!isOwner(listing.sellerId, userId)) {
      throw new ForbiddenError("You do not own this listing");
    }

    // Removed listings are final moderation outcomes and cannot be edited
    // back into the catalogue (unlike rejected listings, which resubmit).
    if (listing.status === "removed") {
      throw new ConflictError("This listing was removed by an administrator and cannot be edited");
    }

    const { categoryId, ...updates } = body;

    if (categoryId) {
      const category = await Category.findById(categoryId).select("_id isActive").lean();
      if (!category) {
        throw new NotFoundError("Category not found");
      }
      if (category.isActive === false) {
        throw new ValidationError("This category is not available for new listings");
      }
      listing.categoryId = new Types.ObjectId(categoryId);
    }

    // While an order is confirmed/shipped, critical content is locked so the
    // item the buyer paid for cannot change mid-fulfilment. Non-critical
    // fields (condition, location, category) remain editable.
    if (
      listing.status === "active" &&
      changesCriticalFields(listing, updates) &&
      (await hasInProgressOrders(listing._id))
    ) {
      throw new ConflictError(
        "This listing has an order in progress, so its title, description, price and photos can't be changed until the order is delivered or cancelled. You can still update the condition, location and category.",
        { hasInProgressOrders: true },
      );
    }

    const updated = await updateListing(listing, updates as UpdateListingInput);

    res.json({
      success: true,
      message: "Listing updated successfully",
      data: toSafeListing(updated),
    });
  }),
);

/* ------------------------------------------------------------------ */
/* DELETE /api/v1/listings/:id — owner deletes, dependencies guarded   */
/* ------------------------------------------------------------------ */

router.delete(
  "/:id",
  authenticate,
  requireApprovedSeller,
  validate({ params: paramIdSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = authUser(req)._id;
    const { id } = req.validatedParams as z.infer<typeof paramIdSchema>;

    const listing = await findListingById(id);
    if (!listing) {
      throw new NotFoundError("Listing not found");
    }

    if (!isOwner(listing.sellerId, userId)) {
      throw new ForbiddenError("You do not own this listing");
    }

    if (await hasProtectedDependencies(listing._id)) {
      throw new ConflictError(
        "Listing has associated orders, payments, or reviews and cannot be deleted",
      );
    }

    await deleteListing(listing);
    res.status(204).send();
  }),
);

export default router;
