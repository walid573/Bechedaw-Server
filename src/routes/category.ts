import { Router } from "express";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { Category } from "../models/category.ts";

const router = Router();

// GET /api/v1/categories — active categories only. `$ne: false` also matches
// legacy documents that predate the field (treated as active).
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const categories = await Category.find({ isActive: { $ne: false } })
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, data: categories });
  }),
);

export default router;