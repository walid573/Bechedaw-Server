import { Router } from "express";
import { z } from "zod";
import { validate } from "../shared/middleware/validate";
import { asyncHandler } from "../shared/middleware/error-handler";
import { getListings, getListingById } from "../services/listing";
import { Category } from "../models/category";

const router = Router();

// Define query schema for GET /listings
const listingQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
  category: z.string().optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  condition: z.enum(["new", "like_new", "good", "fair"]).optional(),
  location: z.string().optional(),
  sort: z.enum(["newest", "price_asc", "price_desc", "relevance"]).default("newest"),
  q: z.string().optional(),
});

// GET /api/v1/listings
router.get(
  "/",
  validate({ query: listingQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, limit, category, minPrice, maxPrice, condition, location, sort, q } =
      req.query;

    const filter: Record<string, any> = { status: "active" };
    if (category) filter.categoryId = await Category.findOne({ slug: category }).select("_id");
    if (minPrice !== undefined) filter.price = { $gte: minPrice };
    if (maxPrice !== undefined) filter.price = { ...filter.price, $lte: maxPrice };
    if (condition) filter.condition = condition;
    if (location) filter.location = location;
    if (q) filter.$text = { $search: q };

    const sortBy: Record<string, any> = {
      newest: { createdAt: -1 },
      price_asc: { price: 1 },
      price_desc: { price: -1 },
      relevance: { score: { $meta: "textScore" } },
    };
    const sortOption = sortBy[sort];

    const [listings, total] = await Promise.all([
      getListings(filter, sortOption, page, limit),
      getListingsCount(filter),
    ]);

    const totalPages = Math.ceil(total / limit);
    const hasNext = page < totalPages;

    res.json({
      success: true,
      data: listings,
      meta: { page, limit, total, totalPages, hasNext },
    });
  }),
);

// GET /api/v1/listings/:id
router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const listing = await getListingById(req.params.id);
    if (!listing) {
      throw new NotFoundError("Listing not found");
    }
    // Public users only see active listings
    if (listing.status !== "active") {
      throw new NotFoundError("Listing not found");
    }
    res.json({ success: true, data: listing });
  }),
);

export default router;