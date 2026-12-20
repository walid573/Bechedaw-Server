import { Router, type Response } from "express";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { env } from "../config/env";
import { success, failure } from "../shared/http/envelope";
import { ValidationError, ProviderError } from "../shared/http/errors";
import { asyncHandler } from "../shared/middleware/error-handler";
import { authenticate } from "../shared/middleware/authenticate";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller";
import { validate } from "../shared/middleware/validate";
import type { AuthenticatedRequest } from "../shared/middleware/auth";
import {
  isCloudinaryConfigured,
  uploadListingImage,
} from "../config/cloudinary";

const router = Router();
router.use(authenticate, requireApprovedSeller);

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const uploadSchema = z
  .object({
    /** Base64 data URL from the browser's FileReader. */
    image: z
      .string()
      .min(1, "Image data is required")
      .max(4_000_000, "Image data is too large"),
  })
  .strict();

function hasValidSignature(buffer: Buffer, mime: string): boolean {
  if (mime === "image/png") {
    return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mime === "image/jpeg") {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mime === "image/webp") {
    return (
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

/**
 * Strict base64 validation.
 *
 * Buffer.from(str, "base64") is permissive — it silently ignores invalid
 * characters. This function rejects malformed, invalid, and noncanonical
 * base64 strings before they reach the decoder.
 *
 * Rules enforced:
 * - Only valid base64 alphabet characters (A-Z, a-z, 0-9, +, /, =)
 * - Length must be a multiple of 4
 * - Padding (=) may only appear at the end, at most two characters
 * - Canonical form: re-encoding the decoded buffer must reproduce the input
 */
function isValidBase64(base64: string): boolean {
  if (base64.length === 0 || base64.length % 4 !== 0) {
    return false;
  }
  if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(base64)) {
    return false;
  }
  // Padding may only be at the very end, max 2 chars
  const paddingStart = base64.indexOf("=");
  if (paddingStart !== -1 && paddingStart < base64.length - 2) {
    return false;
  }
  if (base64.endsWith("===")) {
    return false;
  }
  // Canonical form check: re-encoding must reproduce the input exactly
  try {
    const buffer = Buffer.from(base64, "base64");
    return buffer.toString("base64") === base64;
  } catch {
    return false;
  }
}

/** POST /api/v1/uploads/avatars — stores a seller avatar and returns its URL. */
router.post(
  "/avatars",
  validate({ body: uploadSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    void req.user;
    const { image } = req.validatedBody as z.infer<typeof uploadSchema>;

    const match = /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/s.exec(image);
    if (!match) {
      throw new ValidationError("Image must be a base64 PNG, JPG or WebP data URL");
    }

    const mime = match[1];
    const base64 = match[2];
    if (!mime || !base64 || !(mime in MIME_EXTENSIONS)) {
      throw new ValidationError("Image must be a base64 PNG, JPG or WebP data URL");
    }
    if (!isValidBase64(base64)) {
      throw new ValidationError("Image data contains invalid base64 encoding");
    }

    const buffer = Buffer.from(base64, "base64");
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new ValidationError("Profile picture must be 2 MB or smaller");
    }
    if (!hasValidSignature(buffer, mime)) {
      throw new ValidationError("The uploaded file does not look like a valid image");
    }

    const extension = MIME_EXTENSIONS[mime] as string;
    const fileName = `${randomBytes(16).toString("hex")}.${extension}`;
    const directory = path.join(process.cwd(), "public", "uploads", "avatars");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, fileName), buffer);

    const requestPath = `/api/uploads/avatars/${fileName}`;
    const url = `${env.BETTER_AUTH_URL.replace(/\/+$/, "")}${requestPath}`;
    res.json(success({ path: requestPath, url }, "Profile picture uploaded"));
  }),
);

/**
 * POST /api/v1/uploads/listings — uploads a listing image to Cloudinary.
 *
 * Only authenticated, approved sellers may upload. One image per request.
 * Cloudinary credentials are read exclusively from server-side environment
 * variables and are never exposed to the client.
 */
router.post(
  "/listings",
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

    const match = /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/s.exec(image);
    if (!match) {
      throw new ValidationError("Image must be a base64 PNG, JPG or WebP data URL");
    }

    const mime = match[1];
    const base64 = match[2];
    if (!mime || !base64 || !(mime in MIME_EXTENSIONS)) {
      throw new ValidationError("Image must be a base64 PNG, JPG or WebP data URL");
    }
    if (!isValidBase64(base64)) {
      throw new ValidationError("Image data contains invalid base64 encoding");
    }

    const buffer = Buffer.from(base64, "base64");
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new ValidationError("Image must be 2 MB or smaller");
    }
    if (!hasValidSignature(buffer, mime)) {
      throw new ValidationError("The uploaded file does not look like a valid image");
    }

    let secure_url: string;
    let public_id: string;
    try {
      const uploaded = await uploadListingImage(image);
      secure_url = uploaded.secure_url;
      public_id = uploaded.public_id;
    } catch (error) {
      throw new ProviderError(
        `Cloudinary upload failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    res.json(
      success({ secure_url, public_id }, "Listing image uploaded"),
    );
  }),
);

export default router;
