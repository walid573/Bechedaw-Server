import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { authenticate } from "../shared/middleware/authenticate";
import { authorize } from "../shared/middleware/authorize";
import { validate } from "../shared/middleware/validate";
import { asyncHandler } from "../shared/middleware/error-handler";
import { success } from "../shared/http/envelope";
import { listAdminPayments, PAYMENT_STATUSES } from "../services/admin-payment";

const router = Router();

// Every endpoint under /api/v1/admin/payments requires an admin account.
// Deliberately NOT requireApprovedSeller — admin inspection is role-gated.
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

// Non-strict query schemas match /api/v1/admin/listings and /admin/orders.
const listPaymentsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  provider: z.enum(["stripe"]).optional(),
  requiresManualReview: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  dateRange: z.enum(["all", "7d", "30d", "90d"]).default("all"),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/payments — all marketplace payment records         */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: listPaymentsQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listPaymentsQuerySchema>;
    const { data, meta } = await listAdminPayments(query);

    res.json(success(data, "Admin payments loaded", { ...meta }));
  }),
);

export default router;
