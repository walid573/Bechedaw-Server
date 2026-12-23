import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { SELLER_STATUSES } from "../models/user.ts";
import { getAdminSellerDetail, listAdminSellers } from "../services/admin-seller.ts";

const router = Router();

// Seller management is admin-only, matching every other /admin/* router.
// All mutations (approve/reject/ban/role) intentionally reuse the existing
// /admin/seller-applications and /admin/users endpoints - this router is
// read-only by design so approval logic is never duplicated.
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

// Non-strict query schema, consistent with /admin/users and /admin/listings.
const listQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  sellerStatus: z.enum(SELLER_STATUSES).optional(),
  isBanned: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/sellers - combined seller + applicant view          */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listQuerySchema>;
    const { data, meta } = await listAdminSellers({
      search: query.search,
      sellerStatus: query.sellerStatus,
      isBanned: query.isBanned,
      sort: query.sort,
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "Admin sellers loaded", { ...meta }));
  }),
);

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const sellerDetailParamsSchema = z.object({ id: objectIdString });

const sellerDetailQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

/* GET /api/v1/admin/sellers/:id - full seller inspection (listings paginated) */

router.get(
  "/:id",
  validate({ params: sellerDetailParamsSchema, query: sellerDetailQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof sellerDetailParamsSchema>;
    const query = req.validatedQuery as z.infer<typeof sellerDetailQuerySchema>;
    const detail = await getAdminSellerDetail(id, {
      page: query.page,
      limit: query.limit,
    });
    res.json(success(detail, "Admin seller detail loaded"));
  }),
);

export default router;
