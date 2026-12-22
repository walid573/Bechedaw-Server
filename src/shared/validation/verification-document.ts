import { ValidationError } from "../http/errors.ts";

/** Seller verification documents are private and capped at 4 MB. */
export const MAX_VERIFICATION_DOCUMENT_BYTES = 4 * 1024 * 1024;

export const VERIFICATION_DOCUMENT_TYPES = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
} as const;

export type VerificationDocumentContentType =
  keyof typeof VERIFICATION_DOCUMENT_TYPES;
export type VerificationDocumentExtension =
  (typeof VERIFICATION_DOCUMENT_TYPES)[VerificationDocumentContentType];

export interface ParsedVerificationDocument {
  buffer: Buffer;
  contentType: VerificationDocumentContentType;
  extension: VerificationDocumentExtension;
  sizeBytes: number;
}

function normalizeDeclaredMime(value: unknown): string {
  if (typeof value !== "string") return "";
  return (value.split(";")[0] ?? "").trim().toLowerCase();
}

function isVerificationContentType(
  value: string,
): value is VerificationDocumentContentType {
  return value in VERIFICATION_DOCUMENT_TYPES;
}

/** Detects the real file type from magic bytes; ignores browser claims. */
export function detectVerificationDocumentType(
  buffer: Buffer,
): VerificationDocumentContentType | null {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }

  // JPEG/JPG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }

  // PDF: starts with "%PDF-" and contains an EOF marker in the tail.
  if (buffer.length >= 8 && buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    const tail = buffer.subarray(Math.max(0, buffer.length - 1024)).toString("latin1");
    if (tail.includes("%%EOF")) return "application/pdf";
  }

  return null;
}

/**
 * Validates a verification document buffer:
 * - non-empty and <= 4 MB
 * - declared MIME is PDF, JPG/JPEG or PNG
 * - actual signature matches the declared type
 *
 * Throws `ValidationError` (400) with a safe message on any failure.
 */
export function parseVerificationDocument(
  buffer: unknown,
  declaredMime: unknown,
): ParsedVerificationDocument {
  const declared = normalizeDeclaredMime(declaredMime);
  if (!isVerificationContentType(declared)) {
    throw new ValidationError(
      "Verification document must be a PDF, JPG or PNG file",
    );
  }

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ValidationError("Verification document is empty");
  }
  if (buffer.length > MAX_VERIFICATION_DOCUMENT_BYTES) {
    throw new ValidationError("Verification document must be 4 MB or smaller");
  }

  const detected = detectVerificationDocumentType(buffer);
  if (!detected) {
    throw new ValidationError(
      "The uploaded file does not look like a valid PDF, JPG or PNG",
    );
  }
  if (detected !== declared) {
    throw new ValidationError(
      "The file content does not match its declared type",
    );
  }

  return {
    buffer,
    contentType: detected,
    extension: VERIFICATION_DOCUMENT_TYPES[detected],
    sizeBytes: buffer.length,
  };
}
