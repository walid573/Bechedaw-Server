import { Router, type Response } from "express";
import { z } from "zod";
import { Types } from "mongoose";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { validate } from "../shared/middleware/validate.ts";
import { success } from "../shared/http/envelope.ts";
import { getPublicSellerProfile, PUBLIC_SELLER_SORTS } from "../services/public-seller.ts";

const router = Router();

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const paramsSchema = z.object({ sellerId: objectIdString });

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(9),
  sort: z.enum(PUBLIC_SELLER_SORTS).default("newest"),
});

/**
 * GET /api/v1/sellers/:sellerId/profile
 *
 * Public, unauthenticated seller profile with paginated active listings.
 * Only public-safe fields are returned; unavailable sellers return 404.
 */
router.get(
  "/:sellerId/profile",
  validate({ params: paramsSchema, query: querySchema }),
  asyncHandler(async (req, res: Response) => {
    const { sellerId } = req.validatedParams as z.infer<typeof paramsSchema>;
    const { page, limit, sort } = req.validatedQuery as z.infer<typeof querySchema>;

    const { data, meta } = await getPublicSellerProfile(sellerId, { page, limit, sort });
    res.json(success(data, "Seller profile loaded", { ...meta }));
  }),
);

export default router;
