import { Router, type Response } from "express";
import { z } from "zod";
import { success } from "../shared/http/envelope.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { validate } from "../shared/middleware/validate.ts";
import { NotFoundError } from "../shared/http/errors.ts";
import type { AuthUser, AuthenticatedRequest } from "../shared/middleware/auth.ts";
import { UserProfile } from "../models/user.ts";
import { isAllowedAvatarUrl, normalizeAvatarUpdate } from "../shared/validation/avatar.ts";
import { syncAuthUserProfile } from "../services/auth-user-sync.ts";

const router = Router();
router.use(authenticate);

interface MeProfileDoc {
  _id: unknown;
  name?: string;
  email?: string;
  image?: string | null;
  phone?: string;
  city?: string;
  bio?: string;
  language?: "en" | "bn";
  currency?: "BDT" | "USD";
  role?: string;
  sellerStatus?: string;
  isSellerSuspended?: boolean;
  sellerSuspendedAt?: Date | string | null;
  sellerSuspensionReason?: string | null;
  createdAt?: Date | string;
}

function formatMeDto(doc: MeProfileDoc) {
  return {
    id: String(doc._id),
    name: doc.name ?? "",
    email: doc.email ?? "",
    image: doc.image ?? null,
    phone: doc.phone ?? "",
    city: doc.city ?? "",
    bio: doc.bio ?? "",
    language: doc.language ?? "en",
    currency: doc.currency ?? "BDT",
    role: doc.role ?? "user",
    sellerStatus: doc.sellerStatus ?? "none",
    // Own-account seller suspension state (never writable via PATCH /me).
    isSellerSuspended: doc.isSellerSuspended === true,
    sellerSuspendedAt: doc.sellerSuspendedAt
      ? new Date(doc.sellerSuspendedAt).toISOString()
      : null,
    sellerSuspensionReason: doc.sellerSuspensionReason ?? null,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
  };
}

const phoneSchema = z
  .string()
  .trim()
  .max(24, "Phone number is too long")
  .refine(
    (value) => {
      if (value === "") return true;
      if (!/^\+?[0-9\s\-()]+$/.test(value)) return false;
      const digits = value.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15;
    },
    { message: "Enter a valid phone number (10-15 digits)" },
  );

// Strict: rejects role, sellerStatus, authUserId, isBanned, email, wishlist, notifications.
const updateMeSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(80).optional(),
    phone: phoneSchema.optional(),
    city: z.string().trim().max(60, "City name is too long").optional(),
    bio: z.string().trim().max(300, "Bio must be 300 characters or fewer").optional(),
    language: z.enum(["en", "bn"]).optional(),
    currency: z.enum(["BDT", "USD"]).optional(),
    // Avatars must be URLs produced by our Cloudinary avatar upload (or empty
    // to reset to the placeholder). Arbitrary external URLs are rejected.
    image: z
      .string()
      .trim()
      .max(500, "Image URL is too long")
      .refine((value) => value === "" || isAllowedAvatarUrl(value), {
        message: "Image must be an uploaded Cloudinary avatar URL or empty to clear it",
      })
      .nullable()
      .optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one profile field to update",
  });

/**
 * GET /api/v1/me - authoritative marketplace profile for the authenticated
 * caller. The frontend refreshes through this endpoint after seller-application
 * approval and uses the returned `role` for dashboard navigation instead of a
 * possibly stale BetterAuth session role.
 *
 * Explicit allowlist: never returns `authUserId`, `wishlist`, `notifications`,
 * or `isBanned`.
 */
router.get(
  "/",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const doc = await UserProfile.findById(user._id)
      .select(
        "name email image phone city bio language currency role sellerStatus isSellerSuspended sellerSuspendedAt sellerSuspensionReason createdAt",
      )
      .lean<MeProfileDoc | null>();

    if (!doc) throw new NotFoundError("Marketplace profile");

    res.json(
      success(
        {
          user: formatMeDto(doc),
        },
        "Marketplace profile loaded",
      ),
    );
  }),
);

/**
 * PATCH /api/v1/me — updates allowlisted non-role marketplace profile fields
 * for the authenticated caller.
 */
router.patch(
  "/",
  validate({ body: updateMeSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const input = req.validatedBody as z.infer<typeof updateMeSchema>;
    const update: Record<string, unknown> = {};
    if (input.name !== undefined) update.name = input.name;
    if (input.phone !== undefined) update.phone = input.phone;
    if (input.city !== undefined) update.city = input.city;
    if (input.bio !== undefined) update.bio = input.bio;
    if (input.language !== undefined) update.language = input.language;
    if (input.currency !== undefined) update.currency = input.currency;
    if (input.image !== undefined) update.image = normalizeAvatarUpdate(input.image);

    const doc = await UserProfile.findByIdAndUpdate(
      user._id,
      { $set: update },
      { returnDocument: "after", runValidators: true },
    )
      .select(
        "name email image phone city bio language currency role sellerStatus isSellerSuspended sellerSuspendedAt sellerSuspensionReason createdAt",
      )
      .lean<MeProfileDoc | null>();

    if (!doc) throw new NotFoundError("Marketplace profile");

    // Keep BetterAuth's user record in sync for avatar/name updates so a later
    // BetterAuth update hook cannot overwrite the marketplace avatar.
    if (input.image !== undefined || input.name !== undefined) {
      await syncAuthUserProfile(user.authUserId, {
        ...(input.name !== undefined ? { name: doc.name ?? input.name } : {}),
        ...(input.image !== undefined ? { image: (update.image as string | null) } : {}),
      });
    }

    res.json(success({ user: formatMeDto(doc) }, "Profile updated successfully"));
  }),
);

export default router;
