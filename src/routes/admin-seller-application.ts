import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import {
  approveSellerApplication,
  listSellerApplications,
  rejectSellerApplication,
  SELLER_APPLICATION_STATUSES,
} from "../services/seller-application.ts";
import { getSellerVerificationDocumentForAdmin } from "../services/seller-verification-document.ts";

const router = Router();

// Every endpoint under /api/v1/admin/seller-applications requires an admin
// account. Deliberately NOT requireApprovedSeller - admin moderation is
// role-gated (same pattern as /api/v1/admin/listings).
router.use(authenticate, authorize("admin"));

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const listQuerySchema = z.object({
  status: z.enum(SELLER_APPLICATION_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const applicationIdParamsSchema = z.object({ id: objectIdString });

// Approve takes no request fields - moderation metadata is server-derived.
const approveBodySchema = z.object({}).strict();

// Reject accepts only `reason`: required, trimmed, 3-500 characters.
const rejectBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, "Rejection reason must be at least 3 characters")
      .max(500, "Rejection reason must be 500 characters or fewer"),
  })
  .strict();

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Treat a missing request body as `{}` so strict empty-body validation works. */
function normalizeEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null) {
    req.body = {};
  }
  next();
}

function adminUser(req: Request): AuthUser {
  return (req as AuthenticatedRequest).user as AuthUser;
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

// GET /api/v1/admin/seller-applications - paginated list, optional status filter
router.get(
  "/",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { status, page, limit } = req.validatedQuery as z.infer<
      typeof listQuerySchema
    >;
    const { data, meta } = await listSellerApplications({ status, page, limit });
    res.json(success(data, "Seller applications loaded", { ...meta }));
  }),
);

// GET /api/v1/admin/seller-applications/:id/document - admin-only private
// document download. Content is streamed only after admin authorization and is
// served as an attachment with nosniff + no-store headers. No storage ids or
// filenames are exposed in the response headers.
router.get(
  "/:id/document",
  validate({ params: applicationIdParamsSchema }),
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.validatedParams as z.infer<typeof applicationIdParamsSchema>;
    const download = await getSellerVerificationDocumentForAdmin(id);

    res.status(200);
    res.setHeader("Content-Type", download.contentType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${download.downloadName}"`,
    );
    res.setHeader("Content-Length", String(download.sizeBytes));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Referrer-Policy", "no-referrer");

    download.stream.on("error", (error: unknown) => {
      if (!res.headersSent) {
        next(error);
      } else {
        res.destroy(error instanceof Error ? error : undefined);
      }
    });
    download.stream.pipe(res);
  }),
);

// PATCH /api/v1/admin/seller-applications/:id/approve - pending -> approved
router.patch(
  "/:id/approve",
  normalizeEmptyBody,
  validate({ params: applicationIdParamsSchema, body: approveBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof applicationIdParamsSchema>;
    const application = await approveSellerApplication(id, admin._id);
    res.json(success(application, "Seller application approved successfully"));
  }),
);

// PATCH /api/v1/admin/seller-applications/:id/reject - pending -> rejected
router.patch(
  "/:id/reject",
  validate({ params: applicationIdParamsSchema, body: rejectBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof applicationIdParamsSchema>;
    const { reason } = req.validatedBody as z.infer<typeof rejectBodySchema>;
    const application = await rejectSellerApplication(id, reason, admin._id);
    res.json(success(application, "Seller application rejected successfully"));
  }),
);

export default router;
