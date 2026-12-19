import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { Types, default as mongoose, type SortOrder } from "mongoose";

import { validate } from "../shared/middleware/validate";
import { asyncHandler } from "../shared/middleware/error-handler";
import { authenticate } from "../shared/middleware/authenticate";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller";
import { verifyBetterAuthJwt } from "../config/jwt";
import {
  createListing,
  listActiveListings,
  countListings,
  getActiveListingById,
  findListingById,
  updateListing,
  deleteListing,
  type UpdateListingInput,
} from "../services/listing";
import { Category } from "../models/category";
import { Listing } from "../models/listing";
import { UserProfile } from "../models/user";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth";
import { NotFoundError, ForbiddenError, ConflictError } from "../shared/http/errors";

const router = Router();

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const conditions = ["new", "like_new", "good", "fair"] as const;

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const paramIdSchema = z.object({ id: objectIdString });

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
  category: z.string().min(1).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  condition: z.enum(conditions).optional(),
  location: z.string().min(1).optional(),
  sort: z.enum(["newest", "price_asc", "price_desc", "relevance"]).default("newest"),
  q: z.string().min(1).optional(),
});

const createListingSchema = z
  .object({
    title: z.string().trim().min(3).max(100),
    description: z.string().trim().min(10).max(2000),
    price: z.number().int().min(0),
    categoryId: objectIdString,
    condition: z.enum(conditions),
    images: z.array(z.string().url()).max(10).optional(),
    location: z.string().trim().max(200).optional(),
  })
  .strict();

// Strict: server-managed fields (sellerId, status, approvedAt, approvedBy,
// rejectionReason, views, timestamps) are rejected with 400 rather than
// silently ignored. At least one editable field must be present.
const updateListingSchema = z
  .object({
    title: z.string().trim().min(3).max(100).optional(),
    description: z.string().trim().min(10).max(2000).optional(),
    price: z.number().int().min(0).optional(),
    categoryId: objectIdString.optional(),
    condition: z.enum(conditions).optional(),
    images: z.array(z.string().url()).max(10).optional(),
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

/**
 * A listing that has been referenced by an order, payment, or review must not
 * be hard-deleted (historical records are retained per doc 03 §5).
 */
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
    const { page, limit, category, minPrice, maxPrice, condition, location, sort, q } =
      req.validatedQuery as z.infer<typeof listQuerySchema>;

    const filter: Record<string, unknown> = { status: "active" };

    if (category) {
      const categoryDoc = await Category.findOne({ slug: category }).select("_id").lean();
      if (!categoryDoc) {
        res.json({
          success: true,
          message: "OK",
          data: [],
          meta: { page, limit, total: 0, totalPages: 0, hasNext: false },
        });
        return;
      }
      filter.categoryId = categoryDoc._id;
    }

    if (minPrice !== undefined || maxPrice !== undefined) {
      const priceFilter: Record<string, number> = {};
      if (minPrice !== undefined) priceFilter.$gte = minPrice;
      if (maxPrice !== undefined) priceFilter.$lte = maxPrice;
      filter.price = priceFilter;
    }

    if (condition) filter.condition = condition;
    if (location) filter.location = location;
    if (q) filter.$text = { $search: q };

    let sortOption: Record<string, SortOrder> = { createdAt: -1 };
    if (sort === "price_asc") sortOption = { price: 1 };
    else if (sort === "price_desc") sortOption = { price: -1 };
    else if (sort === "relevance" && q) {
      sortOption = { score: { $meta: "textScore" } } as unknown as Record<string, SortOrder>;
    }

    const [listings, total] = await Promise.all([
      listActiveListings(filter, sortOption, page, limit),
      countListings(filter),
    ]);

    const totalPages = Math.ceil(total / limit);

    res.json({
      success: true,
      message: "OK",
      data: listings.map((l) => toSafeListing(l as object)),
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
      res.json({
        success: true,
        message: "OK",
        data: toSafeListing(listing as object),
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

    res.json({
      success: true,
      message: "OK",
      data: toSafeListing(nonActive as object),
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

    const category = await Category.findById(body.categoryId).select("_id").lean();
    if (!category) {
      throw new NotFoundError("Category not found");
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

    const { categoryId, ...updates } = body;

    if (categoryId) {
      const category = await Category.findById(categoryId).select("_id").lean();
      if (!category) {
        throw new NotFoundError("Category not found");
      }
      listing.categoryId = new Types.ObjectId(categoryId);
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
