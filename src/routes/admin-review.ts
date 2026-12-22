import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import {
  deleteAdminReview,
  listAdminReviews,
} from "../services/admin-review.ts";

const router = Router();

// Review moderation is admin-only, matching every other /admin/* router.
router.use(authenticate, authorize("admin"));

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

// Non-strict query schema, consistent with /admin/users and /admin/listings.
const listQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  sort: z.enum(["newest", "oldest", "rating_desc", "rating_asc"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const reviewIdParamsSchema = z.object({ id: objectIdString });

// Strict: the moderation reason is mandatory and the only accepted field.
const deleteBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, "A moderation reason of at least 3 characters is required")
      .max(500, "Moderation reason must be 500 characters or fewer"),
  })
  .strict();

/** Treat a missing request body as `{}` so strict empty-body validation works. */
function normalizeEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null) {
    req.body = {};
  }
  next();
}

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/reviews - moderation list                          */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listQuerySchema>;
    const { data, meta } = await listAdminReviews({
      search: query.search,
      rating: query.rating,
      sort: query.sort,
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "Admin reviews loaded", { ...meta }));
  }),
);

/* ------------------------------------------------------------------ */
/* DELETE /api/v1/admin/reviews/:id - remove with a mandatory reason     */
/* ------------------------------------------------------------------ */

router.delete(
  "/:id",
  normalizeEmptyBody,
  validate({ params: reviewIdParamsSchema, body: deleteBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof reviewIdParamsSchema>;
    const { reason } = req.validatedBody as z.infer<typeof deleteBodySchema>;

    const result = await deleteAdminReview({ reviewId: id, reason });
    res.json(success(result, "Review removed successfully"));
  }),
);

export default router;
