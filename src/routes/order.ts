import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { authenticate } from "../shared/middleware/authenticate";
import { asyncHandler } from "../shared/middleware/error-handler";
import { validate } from "../shared/middleware/validate";
import { success } from "../shared/http/envelope";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth";
import {
  cancelOrder,
  createOrder,
  getBuyerOrderSummary,
  getOrderById,
  listBuyerOrders,
  markOrderDelivered,
  ORDER_STATUSES,
  type OrderStatus,
} from "../services/order";
import { createCheckoutSessionForOrder } from "../services/payment";

const router = Router();

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

// Strict: reject client-supplied buyerId, sellerId, amount, currency, status,
// orderNumber, paymentId, paidAt, deliveredAt, cancelledAt, or any extra field.
const createOrderSchema = z
  .object({
    listingId: objectIdString,
  })
  .strict();

const listBuyerOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const orderIdParamsSchema = z.object({ id: objectIdString });

// Strict empty body for checkout-session: reject client-supplied amount/currency.
const checkoutSessionBodySchema = z.object({}).strict();

function normalizeEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null) {
    req.body = {};
  }
  next();
}

/* ------------------------------------------------------------------ */
/* Routes (order matters: /me MUST be mounted before /:id)             */
/* ------------------------------------------------------------------ */

// POST /api/v1/orders — authenticated buyer creates a pending order
router.post(
  "/",
  authenticate,
  validate({ body: createOrderSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { listingId } = req.validatedBody as z.infer<typeof createOrderSchema>;
    const order = await createOrder(listingId, user);
    res.status(201).json(success(order, "Order created successfully"));
  }),
);

// GET /api/v1/orders/me/summary — authoritative buyer order counts & spent
router.get(
  "/me/summary",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const summary = await getBuyerOrderSummary(user._id);
    res.json(success(summary, "Buyer order summary loaded"));
  }),
);

// GET /api/v1/orders/me — authenticated buyer's paginated orders
router.get(
  "/me",
  authenticate,
  validate({ query: listBuyerOrdersQuerySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const query = req.validatedQuery as z.infer<typeof listBuyerOrdersQuerySchema>;
    const { data, meta } = await listBuyerOrders(user._id, {
      status: query.status as OrderStatus | undefined,
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "Buyer orders loaded", { ...meta }));
  }),
);

// GET /api/v1/orders/:id — buyer, seller, or admin (404 otherwise)
router.get(
  "/:id",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const order = await getOrderById(id, user);
    res.json(success(order, "Order loaded"));
  }),
);

// POST /api/v1/orders/:id/cancel — owning buyer only (pending → cancelled)
router.post(
  "/:id/cancel",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const data = await cancelOrder(id, user);
    res.json(success(data, "Order cancelled successfully"));
  }),
);

// POST /api/v1/orders/:id/deliver — owning seller only (paid → delivered)
router.post(
  "/:id/deliver",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const data = await markOrderDelivered(id, user);
    res.json(success(data, "Order marked as delivered"));
  }),
);

// POST /api/v1/orders/:id/checkout-session — owning buyer initiates Stripe Checkout
router.post(
  "/:id/checkout-session",
  authenticate,
  normalizeEmptyBody,
  validate({ params: orderIdParamsSchema, body: checkoutSessionBodySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const { dto, reused } = await createCheckoutSessionForOrder(id, user);
    res
      .status(reused ? 200 : 201)
      .json(
        success(
          dto,
          reused
            ? "Existing checkout session loaded"
            : "Checkout session created successfully",
        ),
      );
  }),
);

export default router;
