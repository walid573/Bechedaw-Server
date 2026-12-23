import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import {
  listAdminListings,
  listPendingListings,
  approveListing,
  rejectListing,
  setListingFeatured,
  removeListing,
} from "../services/admin-listing.ts";

const router = Router();

// Every endpoint under /api/v1/admin/listings requires an admin account.
// Deliberately NOT requireApprovedSeller — admin moderation is role-gated.
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const listAllQuerySchema = z.object({
  status: z.enum(["pending", "active", "sold", "rejected", "removed"]).optional(),
  search: z.string().trim().max(100).optional(),
  categoryId: objectIdString.optional(),
  sellerId: objectIdString.optional(),
  dateRange: z.enum(["all", "7d", "30d"]).default("all"),
  sort: z.enum(["newest", "oldest", "price_asc", "price_desc"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const pendingQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const listingIdParamsSchema = z.object({ id: objectIdString });

// Approve takes no request fields at all — approval metadata is server-derived.
const approveBodySchema = z.object({}).strict();

// Reject accepts only `reason`; server-managed moderation fields are rejected.
const rejectBodySchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

// Feature toggling accepts only the desired flag; the service enforces that
// only active listings can be featured.
const featureBodySchema = z
  .object({
    isFeatured: z.boolean(),
  })
  .strict();

// Removal is a soft moderation outcome and always requires a reason.
const removeBodySchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Treat a missing request body as `{}` so strict empty-body validation works. */
function normalizeEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null) {
    req.body = {};
  }
  next();
}

/** Authenticated admin attached by `authenticate`. */
function adminUser(req: Request): AuthUser {
  return (req as AuthenticatedRequest).user as AuthUser;
}

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/listings — all listings with filters              */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listAllQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listAllQuerySchema>;
    const { data, meta } = await listAdminListings(query);

    res.json(success(data, "Admin listings loaded", { ...meta }));
  }),
);

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/listings/pending — moderation queue               */
/* ------------------------------------------------------------------ */

router.get(
  "/pending",
  validate({ query: pendingQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit } = req.validatedQuery as z.infer<typeof pendingQuerySchema>;
    const { data, meta } = await listPendingListings(page, limit);

    res.json(success(data, "Pending listings loaded", { ...meta }));
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/admin/listings/:id/approve — pending → active         */
/* ------------------------------------------------------------------ */

router.patch(
  "/:id/approve",
  normalizeEmptyBody,
  validate({ params: listingIdParamsSchema, body: approveBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof listingIdParamsSchema>;

    const listing = await approveListing(id, admin._id);
    res.json(success(listing, "Listing approved successfully"));
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/admin/listings/:id/reject — pending → rejected        */
/* ------------------------------------------------------------------ */

router.patch(
  "/:id/reject",
  validate({ params: listingIdParamsSchema, body: rejectBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof listingIdParamsSchema>;
    const { reason } = req.validatedBody as z.infer<typeof rejectBodySchema>;

    const listing = await rejectListing(id, reason);
    res.json(success(listing, "Listing rejected successfully"));
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/admin/listings/:id/feature — feature/unfeature        */
/* ------------------------------------------------------------------ */

router.patch(
  "/:id/feature",
  validate({ params: listingIdParamsSchema, body: featureBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof listingIdParamsSchema>;
    const { isFeatured } = req.validatedBody as z.infer<typeof featureBodySchema>;

    const listing = await setListingFeatured(id, isFeatured);
    res.json(
      success(
        listing,
        isFeatured ? "Listing featured successfully" : "Listing unfeatured successfully",
      ),
    );
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/admin/listings/:id/remove — soft-remove active        */
/* ------------------------------------------------------------------ */

router.patch(
  "/:id/remove",
  validate({ params: listingIdParamsSchema, body: removeBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof listingIdParamsSchema>;
    const { reason } = req.validatedBody as z.infer<typeof removeBodySchema>;

    const listing = await removeListing(id, admin._id, reason);
    res.json(success(listing, "Listing removed successfully"));
  }),
);

export default router;
