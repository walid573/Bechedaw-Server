import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { listAdminOrders, ORDER_STATUSES } from "../services/admin-order.ts";
import { PAYMENT_STATUSES } from "../models/payment.ts";

const router = Router();

// Every endpoint under /api/v1/admin/orders requires an admin account.
// Deliberately NOT requireApprovedSeller — admin moderation is role-gated.
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

// Query schemas in this project are non-strict (unknown keys are ignored),
// matching /api/v1/admin/listings and /api/v1/admin/users.
const listOrdersQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  dateRange: z.enum(["all", "7d", "30d", "90d"]).default("all"),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/orders — all marketplace orders                    */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listOrdersQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listOrdersQuerySchema>;
    const { data, meta } = await listAdminOrders(query);

    res.json(success(data, "Admin orders loaded", { ...meta }));
  }),
);

export default router;
