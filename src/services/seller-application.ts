import { Types, type ClientSession } from "mongoose";
import {
  SellerApplication,
  type SellerApplicationDocument,
} from "../models/seller-application.ts";
import { UserProfile } from "../models/user.ts";
import { createNotification, NotificationType } from "./notifications.ts";
import {
  toVerificationDocumentMetadataDto,
  type SellerVerificationDocumentMetadata,
} from "./seller-verification-document.ts";
import {
  AlreadyDecidedError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../shared/http/errors.ts";
import type { AuthUser } from "../shared/middleware/auth.ts";

export const SELLER_APPLICATION_STATUSES = ["pending", "approved", "rejected"] as const;
export type SellerApplicationStatus = (typeof SELLER_APPLICATION_STATUSES)[number];

export interface SellerApplicationDataDto {
  businessName: string;
  businessDescription: string;
  phone: string;
  city: string;
  introduction: string;
  motivation: string;
}

/** Shape returned to the applicant for their own application. */
export interface SellerApplicationOwnDto {
  id: string;
  status: SellerApplicationStatus;
  data: SellerApplicationDataDto;
  submittedAt: string;
  reviewedAt: string | null;
  reason: string | null;
  /** Safe metadata only; never exposes GridFS ids, bucket names or URLs. */
  verificationDocument: SellerVerificationDocumentMetadata | null;
}

/** Shape returned to admins: applicant contact fields + application data. */
export interface AdminSellerApplicationDto {
  id: string;
  applicant: {
    id: string;
    name: string;
    email: string;
    image: string | null;
  } | null;
  status: SellerApplicationStatus;
  data: SellerApplicationDataDto;
  submittedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reason: string | null;
  /** Safe metadata only; admins download via the admin-only document route. */
  verificationDocument: SellerVerificationDocumentMetadata | null;
  createdAt: string;
  updatedAt: string;
}

export interface SellerApplicationsPage {
  data: AdminSellerApplicationDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: {
      total: number;
      pending: number;
      approved: number;
      rejected: number;
    };
  };
}

interface PopulatedApplicant {
  _id: Types.ObjectId;
  name: string;
  email: string;
  image?: string | null;
}

interface PopulatedApplicationDoc extends Omit<SellerApplicationDocument, "userId"> {
  userId: PopulatedApplicant | Types.ObjectId | null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isPopulatedApplicant(value: unknown): value is PopulatedApplicant {
  return (
    !!value &&
    typeof value === "object" &&
    "_id" in value &&
    "name" in value &&
    "email" in value
  );
}

/** Explicit allowlist for the application `data` payload (legacy-safe). */
function toApplicationDataDto(raw: unknown): SellerApplicationDataDto {
  const source =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const text = (key: string): string =>
    typeof source[key] === "string" ? (source[key] as string) : "";
  return {
    businessName: text("businessName"),
    businessDescription: text("businessDescription"),
    phone: text("phone"),
    city: text("city"),
    introduction: text("introduction"),
    motivation: text("motivation"),
  };
}

function toOwnDto(
  doc: Pick<
    SellerApplicationDocument,
    | "_id"
    | "status"
    | "data"
    | "submittedAt"
    | "reviewedAt"
    | "reason"
    | "verificationDocument"
  >,
): SellerApplicationOwnDto {
  return {
    id: String(doc._id),
    status: doc.status,
    data: toApplicationDataDto(doc.data),
    submittedAt: toIso(doc.submittedAt) ?? new Date(0).toISOString(),
    reviewedAt: toIso(doc.reviewedAt),
    reason: doc.reason ?? null,
    verificationDocument: toVerificationDocumentMetadataDto(doc.verificationDocument),
  };
}

function toAdminDto(doc: PopulatedApplicationDoc): AdminSellerApplicationDto {
  const applicant = isPopulatedApplicant(doc.userId) ? doc.userId : null;
  return {
    id: String(doc._id),
    applicant: applicant
      ? {
          id: String(applicant._id),
          name: applicant.name,
          email: applicant.email,
          image: applicant.image ?? null,
        }
      : null,
    status: doc.status,
    data: toApplicationDataDto(doc.data),
    submittedAt: toIso(doc.submittedAt) ?? new Date(0).toISOString(),
    reviewedBy: doc.reviewedBy ? String(doc.reviewedBy) : null,
    reviewedAt: toIso(doc.reviewedAt),
    reason: doc.reason ?? null,
    verificationDocument: toVerificationDocumentMetadataDto(doc.verificationDocument),
    createdAt: toIso(doc.createdAt) ?? new Date(0).toISOString(),
    updatedAt: toIso(doc.updatedAt) ?? new Date(0).toISOString(),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function isTransactionUnsupported(error: unknown): boolean {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === 20
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes(
      "Transaction numbers are only allowed on a replica set member or mongos",
    ) ||
    message.includes("Transaction is not supported") ||
    message.includes("Transactions are not supported")
  );
}

/**
 * Runs `transactional` inside a MongoDB transaction. When the deployment does
 * not support transactions (e.g. a standalone mongod), falls back to the
 * `compensating` variant, which performs the same operations without a session
 * and relies on explicit rollback code for multi-document failures.
 */
async function runAtomic<T>(
  transactional: (session: ClientSession) => Promise<T>,
  compensating: () => Promise<T>,
): Promise<T> {
  const session = await SellerApplication.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await transactional(session);
    });
    return result as T;
  } catch (error) {
    if (!isTransactionUnsupported(error)) throw error;
  } finally {
    await session.endSession().catch(() => undefined);
  }
  return compensating();
}

/* ------------------------------------------------------------------ */
/* Applicant operations                                                */
/* ------------------------------------------------------------------ */

/** Own application lookup. Returns `null` when the caller has none. */
export async function getMySellerApplication(
  userId: string,
): Promise<SellerApplicationOwnDto | null> {
  const doc = await SellerApplication.findOne({ userId }).lean<
    SellerApplicationDocument | null
  >();
  return doc ? toOwnDto(doc) : null;
}

/**
 * Submits a seller application for an authenticated `user`.
 * - First application: creates the single `pending` document.
 * - Rejected applicant, or an approved seller whose access was later revoked
 *   by an admin demotion: resets the existing document in place to `pending`,
 *   overwriting previous details (approved policy).
 * - Pending applications (and currently active approved sellers) are
 *   rejected with `409`.
 * Also mirrors `users.sellerStatus = pending` in the same transaction.
 */
export async function submitSellerApplication(
  user: AuthUser,
  input: SellerApplicationDataDto,
): Promise<SellerApplicationOwnDto> {
  if (user.role === "admin") {
    throw new ForbiddenError("Admins cannot apply to become a seller");
  }
  if (user.role === "seller" || user.sellerStatus === "approved") {
    throw new ConflictError(
      "Approved sellers cannot submit a new seller application",
    );
  }

  const now = new Date();
  const applicationData: SellerApplicationDataDto = {
    businessName: input.businessName,
    businessDescription: input.businessDescription,
    phone: input.phone,
    city: input.city,
    introduction: input.introduction,
    motivation: input.motivation,
  };
  const resetFields = {
    status: "pending" as const,
    data: applicationData,
    submittedAt: now,
    reviewedBy: null,
    reviewedAt: null,
    reason: null,
  };

  async function apply(session?: ClientSession): Promise<SellerApplicationOwnDto> {
    const existing = await SellerApplication.findOne({ userId: user._id })
      .session(session ?? null)
      .lean<SellerApplicationDocument | null>();

    if (existing?.status === "pending") {
      throw new ConflictError("A seller application is already pending review");
    }
    if (existing?.status === "approved") {
      // An approved application is historical: an admin may since have demoted
      // this account (role/sellerStatus no longer seller/approved), revoking
      // seller access. Only a currently active approved seller is blocked
      // from reapplying; a demoted account resets the application below.
      // The fresh profile is re-read inside the transaction because the
      // caller snapshot (`user`) may predate the promotion/demotion.
      const freshProfile = await UserProfile.findById(user._id)
        .select("role sellerStatus")
        .session(session ?? null)
        .lean<{ role: string; sellerStatus: string } | null>();
      if (
        freshProfile?.role === "seller" ||
        freshProfile?.sellerStatus === "approved"
      ) {
        throw new ConflictError(
          "Your seller application has already been approved",
        );
      }
    }

    if (existing) {
      // Rejected applicant (or demoted former seller) reapplying: reset the
      // single existing document in place. The status guard makes concurrent
      // reapplications race-safe (only one succeeds).
      const previous = {
        status: existing.status,
        data: existing.data,
        submittedAt: existing.submittedAt,
        reviewedBy: existing.reviewedBy ?? null,
        reviewedAt: existing.reviewedAt ?? null,
        reason: existing.reason ?? null,
      };

      const updated = await SellerApplication.findOneAndUpdate(
        { _id: existing._id, status: { $in: ["rejected", "approved"] } },
        { $set: resetFields },
        { returnDocument: "after", runValidators: true, session: session ?? null },
      ).lean<SellerApplicationDocument | null>();

      if (!updated) {
        throw new ConflictError(
          "Your seller application changed while it was being resubmitted. Please try again.",
        );
      }

      try {
        const applicant = await UserProfile.findOneAndUpdate(
          { _id: user._id },
          { $set: { sellerStatus: "pending" } },
          { returnDocument: "after", runValidators: true, session: session ?? null },
        ).lean();
        if (!applicant) throw new NotFoundError("Applicant profile");
      } catch (error) {
        if (!session) {
          // Explicit compensation when transactions are unavailable.
          await SellerApplication.updateOne(
            { _id: existing._id, status: "pending" },
            { $set: previous },
          ).catch(() => undefined);
        }
        throw error;
      }

      return toOwnDto(updated);
    }

    // No existing document: block an inconsistent mirror state.
    if (user.sellerStatus === "pending") {
      throw new ConflictError("A seller application is already pending review");
    }

    let created: SellerApplicationDocument;
    try {
      const docs = session
        ? await SellerApplication.create(
            [{ userId: user._id, ...resetFields }],
            { session },
          )
        : await SellerApplication.create([{ userId: user._id, ...resetFields }]);
      const first = docs[0];
      if (!first) throw new Error("Failed to create seller application");
      created = first.toObject() as unknown as SellerApplicationDocument;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictError(
          "A seller application for this account already exists",
        );
      }
      throw error;
    }

    try {
      const applicant = await UserProfile.findOneAndUpdate(
        { _id: user._id },
        { $set: { sellerStatus: "pending" } },
        { returnDocument: "after", runValidators: true, session: session ?? null },
      ).lean();
      if (!applicant) throw new NotFoundError("Applicant profile");
    } catch (error) {
      if (!session) {
        // Explicit compensation: remove the application created in this attempt.
        await SellerApplication.deleteOne({
          _id: created._id,
          status: "pending",
        }).catch(() => undefined);
      }
      throw error;
    }

    return toOwnDto(created);
  }

  return runAtomic(
    (session) => apply(session),
    () => apply(),
  );
}

/* ------------------------------------------------------------------ */
/* Admin operations                                                    */
/* ------------------------------------------------------------------ */

/** Paginated admin view of seller applications, newest submission first. */
export async function listSellerApplications(options: {
  status?: SellerApplicationStatus;
  page: number;
  limit: number;
}): Promise<SellerApplicationsPage> {
  const filter: Record<string, unknown> = {};
  if (options.status) filter.status = options.status;
  const skip = (options.page - 1) * options.limit;

  const [total, docs, totalAll, pending, approved, rejected] = await Promise.all([
    SellerApplication.countDocuments(filter),
    SellerApplication.find(filter)
      .sort({ submittedAt: -1, _id: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("userId", "name email image")
      .lean(),
    SellerApplication.countDocuments({}),
    SellerApplication.countDocuments({ status: "pending" }),
    SellerApplication.countDocuments({ status: "approved" }),
    SellerApplication.countDocuments({ status: "rejected" }),
  ]);

  const totalPages = Math.ceil(total / options.limit);

  return {
    data: docs.map((doc) =>
      toAdminDto(doc as unknown as PopulatedApplicationDoc),
    ),
    meta: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages,
      hasNext: options.page < totalPages,
      counts: {
        total: totalAll,
        pending,
        approved,
        rejected,
      },
    },
  };
}

/**
 * Approves a pending application and promotes the applicant's marketplace
 * profile (`role = seller`, `sellerStatus = approved`) in one transaction.
 */
export async function approveSellerApplication(
  applicationId: string,
  adminId: string,
): Promise<AdminSellerApplicationDto> {
  const adminObjectId = new Types.ObjectId(adminId);
  const now = new Date();

  async function apply(
    session?: ClientSession,
  ): Promise<{ dto: AdminSellerApplicationDto; applicantId: Types.ObjectId }> {
    const existing = await SellerApplication.findById(applicationId)
      .select("_id userId status")
      .session(session ?? null)
      .lean<Pick<SellerApplicationDocument, "_id" | "userId" | "status"> | null>();

    if (!existing) throw new NotFoundError("Seller application");
    if (existing.status !== "pending") {
      throw new AlreadyDecidedError(
        `Seller application is already ${existing.status} and cannot be approved`,
      );
    }

    const updated = await SellerApplication.findOneAndUpdate(
      { _id: applicationId, status: "pending" },
      {
        $set: {
          status: "approved",
          reviewedBy: adminObjectId,
          reviewedAt: now,
          reason: null,
        },
      },
      { returnDocument: "after", runValidators: true, session: session ?? null },
    )
      .populate("userId", "name email image")
      .lean<PopulatedApplicationDoc | null>();

    if (!updated) {
      throw new AlreadyDecidedError(
        "Seller application is no longer pending and cannot be approved",
      );
    }

    try {
      // The approved application becomes the canonical seller business profile.
      const business = toApplicationDataDto(updated.data);
      const applicant = await UserProfile.findOneAndUpdate(
        { _id: existing.userId },
        {
          $set: {
            role: "seller",
            sellerStatus: "approved",
            businessName: business.businessName.trim(),
            businessDescription: business.businessDescription.trim(),
          },
        },
        { returnDocument: "after", runValidators: true, session: session ?? null },
      ).lean();
      if (!applicant) throw new NotFoundError("Applicant profile");
    } catch (error) {
      if (!session) {
        // Explicit compensation when transactions are unavailable: undo the
        // application approval so the two documents never diverge.
        await SellerApplication.updateOne(
          { _id: applicationId, status: "approved" },
          {
            $set: {
              status: "pending",
              reviewedBy: null,
              reviewedAt: null,
              reason: null,
            },
          },
        ).catch(() => undefined);
      }
      throw error;
    }

    return { dto: toAdminDto(updated), applicantId: existing.userId };
  }

  const { dto, applicantId } = await runAtomic(
    (session) => apply(session),
    () => apply(),
  );

  // Notify the applicant that their seller application was approved. Fired
  // AFTER the transaction resolves: a session-less write inside the open
  // transaction aborts it, and a failed notification must never reverse a
  // successful decision anyway.
  await createNotification({
    userId: applicantId,
    type: NotificationType.SELLER_APPLICATION_APPROVED,
    title: "Seller application approved",
    body: "Congratulations! Your seller application has been approved. You can now list items on Bechedaw.",
    relatedId: applicationId,
  });

  return dto;
}

/**
 * Rejects a pending application with a required reason and mirrors
 * `users.sellerStatus = rejected` (role stays `user`) in one transaction.
 */
export async function rejectSellerApplication(
  applicationId: string,
  reason: string,
  adminId: string,
): Promise<AdminSellerApplicationDto> {
  const adminObjectId = new Types.ObjectId(adminId);
  const now = new Date();

  async function apply(
    session?: ClientSession,
  ): Promise<{ dto: AdminSellerApplicationDto; applicantId: Types.ObjectId }> {
    const existing = await SellerApplication.findById(applicationId)
      .select("_id userId status")
      .session(session ?? null)
      .lean<Pick<SellerApplicationDocument, "_id" | "userId" | "status"> | null>();

    if (!existing) throw new NotFoundError("Seller application");
    if (existing.status !== "pending") {
      throw new AlreadyDecidedError(
        `Seller application is already ${existing.status} and cannot be rejected`,
      );
    }

    const updated = await SellerApplication.findOneAndUpdate(
      { _id: applicationId, status: "pending" },
      {
        $set: {
          status: "rejected",
          reason,
          reviewedBy: adminObjectId,
          reviewedAt: now,
        },
      },
      { returnDocument: "after", runValidators: true, session: session ?? null },
    )
      .populate("userId", "name email image")
      .lean<PopulatedApplicationDoc | null>();

    if (!updated) {
      throw new AlreadyDecidedError(
        "Seller application is no longer pending and cannot be rejected",
      );
    }

    try {
      const applicant = await UserProfile.findOneAndUpdate(
        { _id: existing.userId },
        { $set: { sellerStatus: "rejected" } },
        { returnDocument: "after", runValidators: true, session: session ?? null },
      ).lean();
      if (!applicant) throw new NotFoundError("Applicant profile");
    } catch (error) {
      if (!session) {
        // Explicit compensation when transactions are unavailable.
        await SellerApplication.updateOne(
          { _id: applicationId, status: "rejected" },
          {
            $set: {
              status: "pending",
              reviewedBy: null,
              reviewedAt: null,
              reason: null,
            },
          },
        ).catch(() => undefined);
      }
      throw error;
    }

    return { dto: toAdminDto(updated), applicantId: existing.userId };
  }

  const { dto, applicantId } = await runAtomic(
    (session) => apply(session),
    () => apply(),
  );

  // Notify the applicant that their seller application was rejected. Fired
  // AFTER the transaction resolves (a session-less write inside the open
  // transaction aborts it); best-effort, never reverses the decision.
  await createNotification({
    userId: applicantId,
    type: NotificationType.SELLER_APPLICATION_REJECTED,
    title: "Seller application rejected",
    body: "Your seller application was not approved at this time. You may reapply later.",
    relatedId: applicationId,
  });

  return dto;
}
