import mongoose, { Types } from "mongoose";
import {
  SellerApplication,
  type SellerApplicationDocument,
  type SellerVerificationDocumentRef,
} from "../models/seller-application.ts";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
} from "../shared/http/errors.ts";
import type { AuthUser } from "../shared/middleware/auth.ts";
import {
  parseVerificationDocument,
  VERIFICATION_DOCUMENT_TYPES,
  type VerificationDocumentContentType,
  type VerificationDocumentExtension,
} from "../shared/validation/verification-document.ts";

/**
 * Private GridFS bucket used exclusively for seller verification documents
 * (NID / identity documents). Files are never stored in public Cloudinary
 * folders and never served through the static `/api/uploads` route.
 *
 * GridFS creates `sellerVerificationDocuments.files` and
 * `sellerVerificationDocuments.chunks`; these are file-storage infrastructure,
 * not a marketplace business collection.
 */
export const SELLER_VERIFICATION_BUCKET = "sellerVerificationDocuments";

const { GridFSBucket } = mongoose.mongo;
type GridFSBucketInstance = InstanceType<typeof GridFSBucket>;
type GridFSDownloadStream = ReturnType<GridFSBucketInstance["openDownloadStream"]>;

/** Safe metadata returned to the applicant and admins. No storage identifiers. */
export interface SellerVerificationDocumentMetadata {
  contentType: VerificationDocumentContentType;
  sizeBytes: number;
  uploadedAt: string;
}

export interface AdminVerificationDocumentDownload {
  stream: GridFSDownloadStream;
  contentType: VerificationDocumentContentType;
  extension: VerificationDocumentExtension;
  sizeBytes: number;
  downloadName: string;
}

interface ApplicationDocumentRefOnly {
  _id: Types.ObjectId;
  status?: "pending" | "approved" | "rejected";
  verificationDocument?: SellerVerificationDocumentRef | null;
}

function getDatabaseHandle() {
  const db = mongoose.connection.db;
  if (!db) {
    throw new InternalError("Database connection is not ready");
  }
  return db;
}

function getVerificationBucket(): GridFSBucketInstance {
  // Reuse the existing Mongoose MongoDB connection and its native Db handle.
  const db = getDatabaseHandle();
  return new GridFSBucket(db, { bucketName: SELLER_VERIFICATION_BUCKET });
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isVerificationContentType(
  value: unknown,
): value is VerificationDocumentContentType {
  return (
    typeof value === "string" &&
    value in VERIFICATION_DOCUMENT_TYPES
  );
}

function isVerificationExtension(
  value: unknown,
): value is VerificationDocumentExtension {
  return value === "pdf" || value === "jpg" || value === "png";
}

/**
 * Explicit allowlist mapper for verification document metadata. Never returns
 * the GridFS file id, bucket name, storage filename or any URL.
 */
export function toVerificationDocumentMetadataDto(
  raw: unknown,
): SellerVerificationDocumentMetadata | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  if (!isVerificationContentType(source.contentType)) return null;
  const sizeBytes = source.sizeBytes;
  const uploadedAt = toIso(source.uploadedAt as Date | string | null | undefined);
  if (
    typeof sizeBytes !== "number" ||
    !Number.isFinite(sizeBytes) ||
    sizeBytes <= 0 ||
    !uploadedAt
  ) {
    return null;
  }
  return {
    contentType: source.contentType,
    sizeBytes,
    uploadedAt,
  };
}

function isGridFsFileNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    candidate.code === 26 ||
    (typeof candidate.message === "string" &&
      candidate.message.includes("FileNotFound"))
  );
}

function logDocumentCleanupFailure(): void {
  // Keep logs free of document identifiers, filenames and contents.
  console.error("[seller-document] Failed to clean up verification document file");
}

/**
 * Idempotent GridFS file deletion. Returns true when a file was removed,
 * false when it was already absent. Other storage errors are rethrown.
 */
export async function deleteVerificationDocumentFile(
  fileId: Types.ObjectId | string,
): Promise<boolean> {
  const objectId =
    typeof fileId === "string" ? new Types.ObjectId(fileId) : fileId;
  const bucket = getVerificationBucket();
  try {
    await bucket.delete(objectId);
    return true;
  } catch (error) {
    if (!isGridFsFileNotFound(error)) throw error;
    // GridFS upload streams write chunks before the `.files` document exists.
    // If an upload failed midway (or the file document is already gone), remove
    // any remaining partial-upload artifacts idempotently.
    const db = getDatabaseHandle();
    const [chunkResult, fileResult] = await Promise.all([
      db
        .collection(`${SELLER_VERIFICATION_BUCKET}.chunks`)
        .deleteMany({ files_id: objectId }),
      db
        .collection(`${SELLER_VERIFICATION_BUCKET}.files`)
        .deleteMany({ _id: objectId }),
    ]);
    return chunkResult.deletedCount > 0 || fileResult.deletedCount > 0;
  }
}

function uploadBufferToGridFs(
  bucket: GridFSBucketInstance,
  fileId: Types.ObjectId,
  filename: string,
  buffer: Buffer,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stream = bucket.openUploadStreamWithId(fileId, filename, {
      metadata: { purpose: "seller-verification" },
    });
    stream.once("error", reject);
    stream.once("finish", () => resolve());
    stream.end(buffer);
  });
}

function assertApplicantCanWriteDocument(
  user: AuthUser,
  application: ApplicationDocumentRefOnly,
): void {
  if (user.role === "admin") {
    throw new ForbiddenError("Admins cannot upload seller verification documents");
  }
  if (
    user.role === "seller" ||
    user.sellerStatus === "approved" ||
    application.status === "approved"
  ) {
    throw new ConflictError(
      "Approved sellers cannot replace their verification document",
    );
  }
  if (
    application.status !== "pending" &&
    application.status !== "rejected"
  ) {
    throw new ConflictError(
      "Verification document can only be changed for a pending or rejected application",
    );
  }
}

/**
 * Uploads or replaces the signed-in applicant's private verification document.
 *
 * Ordering guarantees:
 * 1. Validate file + authorization before touching storage.
 * 2. Store the new file in GridFS first.
 * 3. Atomically point the application at the new file (conditional on the
 *    previous reference + editable status). On failure the new file is deleted
 *    and any previous file is preserved.
 * 4. Delete the previous file only after the database reference was updated.
 */
export async function uploadSellerVerificationDocument(
  user: AuthUser,
  input: { buffer: unknown; declaredMime: unknown },
): Promise<SellerVerificationDocumentMetadata> {
  if (user.role === "admin") {
    throw new ForbiddenError("Admins cannot upload seller verification documents");
  }

  const parsed = parseVerificationDocument(input.buffer, input.declaredMime);

  const application = await SellerApplication.findOne({ userId: user._id })
    .select("_id status verificationDocument")
    .lean<ApplicationDocumentRefOnly | null>();

  if (!application) {
    if (user.role === "seller" || user.sellerStatus === "approved") {
      throw new ConflictError(
        "Approved sellers cannot replace their verification document",
      );
    }
    throw new ConflictError(
      "Submit a seller application before uploading a verification document",
    );
  }

  assertApplicantCanWriteDocument(user, application);

  const bucket = getVerificationBucket();
  const fileId = new Types.ObjectId();
  const uploadedAt = new Date();
  const filename = `seller-verification-${application._id}-${fileId.toHexString()}.${parsed.extension}`;

  try {
    await uploadBufferToGridFs(bucket, fileId, filename, parsed.buffer);
  } catch {
    await deleteVerificationDocumentFile(fileId).catch(logDocumentCleanupFailure);
    throw new InternalError(
      "Could not store verification document. Please try again.",
    );
  }

  const newRef: SellerVerificationDocumentRef = {
    fileId,
    contentType: parsed.contentType,
    extension: parsed.extension,
    sizeBytes: parsed.sizeBytes,
    uploadedAt,
  };

  const previousFileId = application.verificationDocument?.fileId ?? null;

  let previousDoc: ApplicationDocumentRefOnly | null;
  try {
    previousDoc = await SellerApplication.findOneAndUpdate(
      {
        _id: application._id,
        status: { $in: ["pending", "rejected"] },
        "verificationDocument.fileId": previousFileId,
      },
      { $set: { verificationDocument: newRef } },
      { returnDocument: "before", runValidators: true },
    ).lean<ApplicationDocumentRefOnly | null>();
  } catch (error) {
    // Database update failed: remove the newly stored file, keep the old one.
    await deleteVerificationDocumentFile(fileId).catch(logDocumentCleanupFailure);
    throw error;
  }

  if (!previousDoc) {
    // Application changed status or another replacement won the race.
    await deleteVerificationDocumentFile(fileId).catch(logDocumentCleanupFailure);
    throw new ConflictError(
      "Your seller application changed while the document was being uploaded. Please try again.",
    );
  }

  const previousFile = previousDoc.verificationDocument?.fileId ?? null;
  if (previousFile) {
    // Only delete the superseded file after the application now references the new one.
    await deleteVerificationDocumentFile(previousFile).catch(logDocumentCleanupFailure);
  }

  const metadata = toVerificationDocumentMetadataDto(newRef);
  if (!metadata) {
    throw new InternalError("Could not read saved verification document metadata");
  }
  return metadata;
}

/**
 * Returns the signed-in applicant's own verification document metadata
 * (or null when no application/document exists). No storage identifiers.
 */
export async function getMyVerificationDocument(
  userId: string,
): Promise<SellerVerificationDocumentMetadata | null> {
  const application = await SellerApplication.findOne({ userId })
    .select("verificationDocument")
    .lean<ApplicationDocumentRefOnly | null>();
  return toVerificationDocumentMetadataDto(application?.verificationDocument);
}

/**
 * Deletes the signed-in applicant's current verification document. Idempotent:
 * returns normally when no document is stored. Approved sellers cannot delete.
 */
export async function deleteSellerVerificationDocument(
  user: AuthUser,
): Promise<null> {
  if (user.role === "admin") {
    throw new ForbiddenError("Admins cannot delete applicant verification documents");
  }

  const application = await SellerApplication.findOne({ userId: user._id })
    .select("_id status verificationDocument")
    .lean<ApplicationDocumentRefOnly | null>();

  if (!application) return null;

  if (
    user.role === "seller" ||
    user.sellerStatus === "approved" ||
    application.status === "approved"
  ) {
    throw new ConflictError(
      "Approved sellers cannot delete their verification document",
    );
  }
  if (application.status !== "pending" && application.status !== "rejected") {
    throw new ConflictError(
      "Verification document can only be changed for a pending or rejected application",
    );
  }

  const current = application.verificationDocument;
  if (!current?.fileId) return null;

  const updated = await SellerApplication.findOneAndUpdate(
    {
      _id: application._id,
      "verificationDocument.fileId": current.fileId,
    },
    { $set: { verificationDocument: null } },
    { returnDocument: "after", runValidators: true },
  ).lean<ApplicationDocumentRefOnly | null>();

  if (!updated) {
    throw new ConflictError(
      "Your seller application changed while the document was being removed. Please try again.",
    );
  }

  await deleteVerificationDocumentFile(current.fileId).catch(logDocumentCleanupFailure);
  return null;
}

/**
 * Admin-only download lookup. Authorization (admin role) is enforced by the
 * admin router; this function only resolves an existing stored document into a
 * private stream with safe headers.
 */
export async function getSellerVerificationDocumentForAdmin(
  applicationId: string,
): Promise<AdminVerificationDocumentDownload> {
  if (!Types.ObjectId.isValid(applicationId)) {
    throw new NotFoundError("Seller application");
  }

  const application = await SellerApplication.findById(applicationId)
    .select("_id verificationDocument")
    .lean<ApplicationDocumentRefOnly | null>();
  if (!application) {
    throw new NotFoundError("Seller application");
  }

  const ref = application.verificationDocument;
  if (!ref?.fileId || !isVerificationContentType(ref.contentType)) {
    throw new NotFoundError("Verification document");
  }

  const bucket = getVerificationBucket();
  const files = await bucket.find({ _id: ref.fileId }).limit(1).toArray();
  const file = files[0];
  if (!file) {
    throw new NotFoundError("Verification document");
  }

  const extension: VerificationDocumentExtension = isVerificationExtension(
    ref.extension,
  )
    ? ref.extension
    : VERIFICATION_DOCUMENT_TYPES[ref.contentType];

  const stream = bucket.openDownloadStream(ref.fileId);

  return {
    stream,
    contentType: ref.contentType,
    extension,
    sizeBytes:
      typeof file.length === "number" && Number.isFinite(file.length)
        ? file.length
        : ref.sizeBytes,
    downloadName: `verification-document-${String(application._id)}.${extension}`,
  };
}

/** Exposed for the seller-application status DTOs. */
export function getSafeVerificationMetadata(
  doc: Pick<SellerApplicationDocument, "verificationDocument">,
): SellerVerificationDocumentMetadata | null {
  return toVerificationDocumentMetadataDto(doc.verificationDocument);
}
