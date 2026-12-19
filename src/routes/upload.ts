import { Router, type Response } from "express";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { env } from "../config/env";
import { success } from "../shared/http/envelope";
import { ValidationError } from "../shared/http/errors";
import { asyncHandler } from "../shared/middleware/error-handler";
import { authenticate } from "../shared/middleware/authenticate";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller";
import { validate } from "../shared/middleware/validate";
import type { AuthenticatedRequest } from "../shared/middleware/auth";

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

export default router;
