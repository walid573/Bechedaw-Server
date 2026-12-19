import { Router, type Response } from "express";
import { authenticate } from "../shared/middleware/authenticate";
import { asyncHandler } from "../shared/middleware/error-handler";
import { success } from "../shared/http/envelope";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth";
import { markOrderDelivered } from "../services/order";

const router = Router();

// POST /api/v1/orders/:id/deliver — seller who owns the order only
router.post(
  "/:id/deliver",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const orderId = String(req.params.id ?? "");
    const data = await markOrderDelivered(orderId, user);
    res.json(success(data, "Order marked as delivered"));
  }),
);

export default router;
