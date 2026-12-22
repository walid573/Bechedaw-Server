import { Router, type Response } from "express";
import { z } from "zod";
import { success } from "../shared/http/envelope.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { validate } from "../shared/middleware/validate.ts";
import type { AuthUser, AuthenticatedRequest } from "../shared/middleware/auth.ts";
import {
  getMySellerApplication,
  submitSellerApplication,
  type SellerApplicationDataDto,
} from "../services/seller-application.ts";
import {
  deleteSellerVerificationDocument,
  getMyVerificationDocument,
  uploadSellerVerificationDocument,
} from "../services/seller-verification-document.ts";

const router = Router();

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

// Documented limits (Milestone 4.8 + Become a Seller onboarding):
//  - businessName: trimmed 2-100 chars
//  - businessDescription: trimmed 20-1000 chars
//  - phone: trimmed, 10-15 digits, optional +, spaces, hyphens, parentheses; max 24 chars
//  - city: trimmed 2-60 chars
//  - introduction / motivation: trimmed 10-1000 chars
//  - strict object: fullName, email and any server-managed fields are rejected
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

const applicationDataSchema = z
  .object({
    businessName: z
      .string()
      .trim()
      .min(2, "Business name must be at least 2 characters")
      .max(100, "Business name must be 100 characters or fewer"),
    businessDescription: z
      .string()
      .trim()
      .min(20, "Business description must be at least 20 characters")
      .max(1000, "Business description must be 1000 characters or fewer"),
    phone: phoneSchema,
    city: z
      .string()
      .trim()
      .min(2, "City must be at least 2 characters")
      .max(60, "City must be 60 characters or fewer"),
    introduction: z
      .string()
      .trim()
      .min(10, "Introduction must be at least 10 characters")
      .max(1000, "Introduction must be 1000 characters or fewer"),
    motivation: z
      .string()
      .trim()
      .min(10, "Motivation must be at least 10 characters")
      .max(1000, "Motivation must be 1000 characters or fewer"),
  })
  .strict();

const submitApplicationSchema = z
  .object({
    data: applicationDataSchema,
  })
  .strict();

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

// POST /api/v1/sellers/applications - authenticated `user` only
router.post(
  "/applications",
  authenticate,
  validate({ body: submitApplicationSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { data } = req.validatedBody as z.infer<typeof submitApplicationSchema>;
    const application = await submitSellerApplication(
      user,
      data as SellerApplicationDataDto,
    );
    res
      .status(201)
      .json(success(application, "Seller application submitted"));
  }),
);

// GET /api/v1/sellers/me/application - owner only; 200 with data: null when none
router.get(
  "/me/application",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const application = await getMySellerApplication(user._id);
    res.json(success(application, "Seller application loaded"));
  }),
);

/* ------------------------------------------------------------------ */
/* Private verification document (GridFS, applicant-owned)             */
/* ------------------------------------------------------------------ */

// GET /api/v1/sellers/me/application/document - own safe metadata only.
// Never returns GridFS ids, bucket names, storage filenames or URLs.
router.get(
  "/me/application/document",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const document = await getMyVerificationDocument(user._id);
    res.json(success({ document }, "Verification document metadata loaded"));
  }),
);

// POST /api/v1/sellers/me/application/document - upload or replace the
// applicant's document. Body is raw binary (PDF/JPG/PNG, max 4 MB) parsed by
// the route-scoped express.raw middleware in app.ts; content-type is verified
// against the file signature before anything is stored.
router.post(
  "/me/application/document",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const document = await uploadSellerVerificationDocument(user, {
      buffer: req.body,
      declaredMime: req.headers["content-type"],
    });
    res.json(success({ document }, "Verification document saved"));
  }),
);

// DELETE /api/v1/sellers/me/application/document - remove the applicant's
// document (idempotent). Approved sellers cannot delete their document.
router.delete(
  "/me/application/document",
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    await deleteSellerVerificationDocument(user);
    res.json(success({ document: null }, "Verification document removed"));
  }),
);

export default router;
