import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { validate } from "../shared/middleware/validate.ts";
import { success } from "../shared/http/envelope.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import {
  cancelOrder,
  confirmDelivery,
  confirmOrder,
  createOrder,
  getBuyerOrderSummary,
  getOrderById,
  getOrderReceipt,
  listBuyerOrders,
  shipOrder,
  ORDER_STATUSES,
  type OrderStatus,
} from "../services/order.ts";
import { createCheckoutSessionForOrder } from "../services/payment.ts";

const router = Router();

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

// Shipping address snapshot collected before order creation. Server-managed
// order fields (amount, seller, status, payment) are never accepted here.
const phoneSchema = z
  .string()
  .trim()
  .min(1, "Phone number is required")
  .max(24, "Phone number must be 24 characters or fewer")
  .refine(
    (value) => {
      if (!/^\+?[0-9\s\-()]+$/.test(value)) return false;
      const digits = value.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15;
    },
    { message: "Enter a valid phone number (10-15 digits)" },
  );

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : null));

const shippingAddressSchema = z
  .object({
    recipientName: z
      .string()
      .trim()
      .min(2, "Recipient name must be at least 2 characters")
      .max(80, "Recipient name must be 80 characters or fewer"),
    phone: phoneSchema,
    streetAddress: z
      .string()
      .trim()
      .min(3, "Street address is required")
      .max(300, "Street address must be 300 characters or fewer"),
    city: z
      .string()
      .trim()
      .min(2, "City must be at least 2 characters")
      .max(60, "City must be 60 characters or fewer"),
    district: z
      .string()
      .trim()
      .min(2, "District must be at least 2 characters")
      .max(60, "District must be 60 characters or fewer"),
    postalCode: optionalText(20),
    deliveryInstructions: optionalText(500),
  })
  .strict();

// Strict: reject client-supplied buyerId, sellerId, amount, currency, status,
// orderNumber, paymentId, paidAt, confirmedAt, shippedAt, deliveredAt,
// cancelledAt, or any extra field. Only listingId + shippingAddress accepted.
const createOrderSchema = z
  .object({
    listingId: objectIdString,
    shippingAddress: shippingAddressSchema,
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
    const { listingId, shippingAddress } = req.validatedBody as z.infer<
      typeof createOrderSchema
    >;
    const order = await createOrder(listingId, user, shippingAddress);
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

// GET /api/v1/orders/:id/receipt — owning buyer only, paid orders only
router.get(
  "/:id/receipt",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const receipt = await getOrderReceipt(id, user);
    res.json(success(receipt, "Order receipt loaded"));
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

// POST /api/v1/orders/:id/confirm — owning seller confirms a paid order
// (pending → confirmed; listing committed active → sold)
router.post(
  "/:id/confirm",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const data = await confirmOrder(id, user);
    res.json(success(data, "Order confirmed successfully"));
  }),
);

// POST /api/v1/orders/:id/ship — owning seller ships a confirmed order
router.post(
  "/:id/ship",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const data = await shipOrder(id, user);
    res.json(success(data, "Order shipped successfully"));
  }),
);

// POST /api/v1/orders/:id/confirm-delivery — owning buyer confirms receipt
// of a shipped order (shipped → delivered). Sellers can no longer mark
// orders delivered themselves; there is intentionally no deliver route.
router.post(
  "/:id/confirm-delivery",
  authenticate,
  validate({ params: orderIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof orderIdParamsSchema>;
    const data = await confirmDelivery(id, user);
    res.json(success(data, "Order delivery confirmed"));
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
