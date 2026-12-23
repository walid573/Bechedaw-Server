import { Router, type Response } from "express";
import { z } from "zod";
import { success, failure } from "../shared/http/envelope.ts";
import {
  PROVIDER_PUBLIC_MESSAGES,
  ProviderError,
  formatProviderErrorForLog,
} from "../shared/http/errors.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller.ts";
import { avatarUploadRateLimit } from "../shared/middleware/avatar-upload-rate-limit.ts";
import { validate } from "../shared/middleware/validate.ts";
import type { AuthenticatedRequest } from "../shared/middleware/auth.ts";
import {
  isCloudinaryConfigured,
  uploadAvatarImage,
  uploadCategoryImage,
  uploadListingImage,
} from "../config/cloudinary.ts";
import { parseImageDataUrl } from "../shared/validation/image.ts";

const router = Router();
// Every upload route requires an authenticated, non-banned marketplace user.
// Role-specific restrictions (approved seller) are applied per-route below so
// the shared avatar endpoint works for buyers, sellers and admins alike.
router.use(authenticate);

const uploadSchema = z
  .object({
    /** Base64 data URL from the browser's FileReader. */
    image: z
      .string()
      .min(1, "Image data is required")
      .max(4_000_000, "Image data is too large"),
  })
  .strict();

async function performAvatarUpload(
  res: Response,
  image: string,
  legacyShape: boolean,
): Promise<void> {
  if (!isCloudinaryConfigured()) {
    res.status(503).json(
      failure(
        "Avatar upload is temporarily unavailable. Cloudinary is not configured.",
        "SERVICE_UNAVAILABLE",
      ),
    );
    return;
  }

  parseImageDataUrl(image, "Profile picture must be 2 MB or smaller");

  let secure_url: string;
  let public_id: string;
  try {
    const uploaded = await uploadAvatarImage(image);
    secure_url = uploaded.secure_url;
    public_id = uploaded.public_id;
  } catch (error) {
    // Log provider details server-side only and return a fixed safe message.
    console.error(
      `[upload] Cloudinary avatar upload failed: ${formatProviderErrorForLog(error)}`,
    );
    throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.upload);
  }

  // The legacy `/avatars` route keeps its { path, url } response fields so the
  // existing seller profile UI keeps working, while also exposing the shared
  // Cloudinary fields. The new `/avatar` route returns the standard upload shape.
  const data = legacyShape
    ? { path: secure_url, url: secure_url, secure_url, public_id }
    : { secure_url, public_id };

  res.json(success(data, "Avatar uploaded"));
}

/**
 * POST /api/v1/uploads/avatar - uploads the authenticated user's profile
 * avatar to Cloudinary (`bechedaw/avatars`).
 *
 * Available to any authenticated, non-banned marketplace user (buyer, seller
 * or admin). One image per request; JPEG/PNG/WebP only, max 2 MB, validated by
 * MIME type, canonical base64, decoded size and file signature. The response
 * only contains the Cloudinary HTTPS URL and public id - never credentials.
 *
 * Persist the returned URL with `PATCH /api/v1/me` (`{ image: secure_url }`).
 */
router.post(
  "/avatar",
  avatarUploadRateLimit,
  validate({ body: uploadSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    void req.user;
    const { image } = req.validatedBody as z.infer<typeof uploadSchema>;
    await performAvatarUpload(res, image, false);
  }),
);

/**
 * POST /api/v1/uploads/avatars - legacy seller avatar upload path kept as a
 * backwards-compatible alias for the existing seller profile screen. It now
 * stores the image in Cloudinary's shared `bechedaw/avatars` folder instead of
 * writing to local disk (retaining the approved-seller restriction).
 */
router.post(
  "/avatars",
  requireApprovedSeller,
  avatarUploadRateLimit,
  validate({ body: uploadSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    void req.user;
    const { image } = req.validatedBody as z.infer<typeof uploadSchema>;
    await performAvatarUpload(res, image, true);
  }),
);

/**
 * POST /api/v1/uploads/listings - uploads a listing image to Cloudinary.
 *
 * Only authenticated, approved sellers may upload. One image per request.
 * Cloudinary credentials are read exclusively from server-side environment
 * variables and are never exposed to the client.
 */
router.post(
  "/listings",
  requireApprovedSeller,
  validate({ body: uploadSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    void req.user;
    const { image } = req.validatedBody as z.infer<typeof uploadSchema>;

    if (!isCloudinaryConfigured()) {
      res.status(503).json(
        failure(
          "Listing image upload is temporarily unavailable. Cloudinary is not configured.",
          "SERVICE_UNAVAILABLE",
        ),
      );
      return;
    }

    parseImageDataUrl(image);

    let secure_url: string;
    let public_id: string;
    try {
      const uploaded = await uploadListingImage(image);
      secure_url = uploaded.secure_url;
      public_id = uploaded.public_id;
    } catch (error) {
      // Log provider details server-side only and return a fixed safe message.
      console.error(
        `[upload] Cloudinary listing image upload failed: ${formatProviderErrorForLog(error)}`,
      );
      throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.upload);
    }

    res.json(
      success({ secure_url, public_id }, "Listing image uploaded"),
    );
  }),
);

/**
 * POST /api/v1/uploads/categories - uploads a category image to Cloudinary.
 *
 * Admin-only (category management is admin-gated everywhere else). Reuses the
 * shared image validation/Cloudinary contract; the returned `secure_url` is
 * persisted via the admin category create/update endpoints.
 */
router.post(
  "/categories",
  authorize("admin"),
  validate({ body: uploadSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    void req.user;
    const { image } = req.validatedBody as z.infer<typeof uploadSchema>;

    if (!isCloudinaryConfigured()) {
      res.status(503).json(
        failure(
          "Category image upload is temporarily unavailable. Cloudinary is not configured.",
          "SERVICE_UNAVAILABLE",
        ),
      );
      return;
    }

    parseImageDataUrl(image);

    let secure_url: string;
    let public_id: string;
    try {
      const uploaded = await uploadCategoryImage(image);
      secure_url = uploaded.secure_url;
      public_id = uploaded.public_id;
    } catch (error) {
      console.error(
        `[upload] Cloudinary category image upload failed: ${formatProviderErrorForLog(error)}`,
      );
      throw new ProviderError(PROVIDER_PUBLIC_MESSAGES.upload);
    }

    res.json(
      success({ secure_url, public_id }, "Category image uploaded"),
    );
  }),
);

export default router;
