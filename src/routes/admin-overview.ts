import { Router, type Request, type Response } from "express";

import { authenticate } from "../shared/middleware/authenticate";
import { authorize } from "../shared/middleware/authorize";
import { asyncHandler } from "../shared/middleware/error-handler";
import { success } from "../shared/http/envelope";
import { getAdminOverview } from "../services/admin-overview";

const router = Router();

// Platform-wide statistics are admin-only. Deliberately NOT
// requireApprovedSeller - this is a role-gated moderation surface, matching
// /admin/users, /admin/listings, /admin/orders and /admin/payments.
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* GET /api/v1/admin/overview - aggregated marketplace statistics       */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  asyncHandler(async (_req: Request, res: Response) => {
    const overview = await getAdminOverview();
    res.json(success(overview, "Admin overview loaded"));
  }),
);

export default router;
