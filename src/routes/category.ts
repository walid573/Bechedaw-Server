import { Router } from "express";
import { asyncHandler } from "../shared/middleware/error-handler";
import { Category } from "../models/category";

const router = Router();

// GET /api/v1/categories
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const categories = await Category.find({}).sort({ name: 1 }).lean();
    res.json({ success: true, data: categories });
  }),
);

export default router;