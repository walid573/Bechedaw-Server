import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import {
  createAdminCategory,
  deleteAdminCategory,
  listAdminCategories,
  updateAdminCategory,
} from "../services/admin-category.ts";

const router = Router();

// Category management is admin-only, matching every other /admin/* router.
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
  sort: z.enum(["name_asc", "name_desc", "newest", "oldest"]).default("name_asc"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const categoryIdParamsSchema = z.object({ id: objectIdString });

// Strict: unknown fields (listingCount, parentId, _id) are rejected with 400.
// `image` is an uploaded Cloudinary URL (https), a safe local public-asset path
// such as `/category-home.jpg`, or null to clear it. `isActive` toggles
// public visibility without touching referenced listings.
const SAFE_LOCAL_IMAGE_PATH = /^\/(?!\/)[A-Za-z0-9._~%\-/]+$/;

function isValidCategoryImage(value: string): boolean {
  if (SAFE_LOCAL_IMAGE_PATH.test(value)) {
    return !value.split("/").some((segment) => segment === ".." || segment === ".");
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

const categoryImageSchema = z
  .string()
  .trim()
  .max(2048, "Image URL is too long")
  .refine(isValidCategoryImage, {
    message: "Image must be an https URL or a safe local path starting with /",
  })
  .nullable();

const createBodySchema = z
  .object({
    name: z.string().trim().min(3, "Name must be at least 3 characters").max(60),
    description: z.string().trim().max(500).optional(),
    slug: z.string().trim().max(80).optional(),
    image: categoryImageSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const updateBodySchema = z
  .object({
    name: z.string().trim().min(3, "Name must be at least 3 characters").max(60).optional(),
    description: z.string().trim().max(500).optional(),
    slug: z.string().trim().max(80).optional(),
    image: categoryImageSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided for update",
  });

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/categories - paginated list with reference counts  */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listQuerySchema>;
    const { data, meta } = await listAdminCategories({
      search: query.search,
      sort: query.sort,
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "Admin categories loaded", { ...meta }));
  }),
);

/* ------------------------------------------------------------------ */
/* POST /api/v1/admin/categories - create                               */
/* ------------------------------------------------------------------ */

router.post(
  "/",
  validate({ body: createBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.validatedBody as z.infer<typeof createBodySchema>;
    const category = await createAdminCategory({
      name: body.name,
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.slug !== undefined ? { slug: body.slug } : {}),
      ...(body.image !== undefined ? { image: body.image } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    });
    res.status(201).json(success(category, "Category created successfully"));
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/admin/categories/:id - update                          */
/* ------------------------------------------------------------------ */

router.patch(
  "/:id",
  validate({ params: categoryIdParamsSchema, body: updateBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof categoryIdParamsSchema>;
    const body = req.validatedBody as z.infer<typeof updateBodySchema>;
    const category = await updateAdminCategory(id, body);
    res.json(success(category, "Category updated successfully"));
  }),
);

/* ------------------------------------------------------------------ */
/* DELETE /api/v1/admin/categories/:id - delete only when unreferenced  */
/* ------------------------------------------------------------------ */

router.delete(
  "/:id",
  validate({ params: categoryIdParamsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof categoryIdParamsSchema>;
    const result = await deleteAdminCategory(id);
    res.json(success(result, "Category deleted successfully"));
  }),
);

export default router;
