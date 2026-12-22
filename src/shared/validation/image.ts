import { ValidationError } from "../http/errors.ts";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Checks that the decoded bytes start with the magic signature for the claimed MIME type. */
export function hasValidSignature(buffer: Buffer, mime: string): boolean {
  if (mime === "image/png") {
    return buffer
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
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
 * Buffer.from(str, "base64") is permissive - it silently ignores invalid
 * characters. This function rejects malformed, invalid, and noncanonical
 * base64 strings before they reach the decoder.
 */
export function isValidBase64(base64: string): boolean {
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

export interface ParsedImageDataUrl {
  mime: string;
  extension: string;
  base64: string;
  buffer: Buffer;
}

/**
 * Validates a base64 image data URL: format, MIME allowlist (JPEG/PNG/WebP),
 * strict canonical base64, decoded size limit (2 MB) and actual file signature.
 *
 * Shared by listing and avatar upload endpoints so they enforce identical
 * image safety rules.
 */
export function parseImageDataUrl(
  image: string,
  sizeErrorMessage = "Image must be 2 MB or smaller",
): ParsedImageDataUrl {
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
    throw new ValidationError(sizeErrorMessage);
  }
  if (!hasValidSignature(buffer, mime)) {
    throw new ValidationError("The uploaded file does not look like a valid image");
  }

  return {
    mime,
    extension: MIME_EXTENSIONS[mime] as string,
    base64,
    buffer,
  };
}
