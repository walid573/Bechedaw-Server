import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { NotFoundError } from "../shared/http/errors.ts";
import { type AuthenticatedRequest, type AuthUser } from "../shared/middleware/auth.ts";
import {
  getAdminPaymentDetail,
  listAdminPayments,
  PAYMENT_STATUSES,
  REFUND_STATUSES,
} from "../services/admin-payment.ts";
import { initiateAdminRefund } from "../services/refund.ts";

const router = Router();

// Every endpoint under /api/v1/admin/payments requires an admin account.
// Deliberately NOT requireApprovedSeller — admin inspection is role-gated.
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const paymentIdParamsSchema = z.object({ paymentId: objectIdString });

// Strict empty body: refund amount, PaymentIntent, refund id and target
// statuses are never accepted from the client — the backend derives them.
const refundBodySchema = z.object({}).strict();

function normalizeEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null) {
    req.body = {};
  }
  next();
}

// Non-strict query schemas match /api/v1/admin/listings and /admin/orders.
const listPaymentsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  provider: z.enum(["stripe"]).optional(),
  refundStatus: z.enum(REFUND_STATUSES).optional(),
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

/* ------------------------------------------------------------------ */
/* POST /api/v1/admin/payments/:paymentId/refund — admin full refund    */
/* ------------------------------------------------------------------ */

router.post(
  "/:paymentId/refund",
  normalizeEmptyBody,
  validate({ params: paymentIdParamsSchema, body: refundBodySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.user as AuthUser;
    const { paymentId } = req.validatedParams as z.infer<
      typeof paymentIdParamsSchema
    >;

    const result = await initiateAdminRefund(paymentId, admin);
    const payment = await getAdminPaymentDetail(paymentId);
    if (!payment) {
      throw new NotFoundError("Payment", paymentId);
    }

    res.status(result.outcome === "processing" ? 202 : 200).json(
      success(
        {
          payment,
          outcome: result.outcome,
          refundStatus: payment.refundStatus,
          message: result.message,
        },
        result.message,
      ),
    );
  }),
);

export default router;
