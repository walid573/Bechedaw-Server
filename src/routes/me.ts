import { Router, type Response } from "express";
import { success } from "../shared/http/envelope";
import { asyncHandler } from "../shared/middleware/error-handler";
import { authenticate } from "../shared/middleware/authenticate";
import { NotFoundError } from "../shared/http/errors";
import type { AuthUser, AuthenticatedRequest } from "../shared/middleware/auth";
import { UserProfile } from "../models/user";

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
  createdAt?: Date | string;
}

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
        "name email image phone city bio language currency role sellerStatus createdAt",
      )
      .lean<MeProfileDoc | null>();

    if (!doc) throw new NotFoundError("Marketplace profile");

    res.json(
      success(
        {
          user: {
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
            createdAt: doc.createdAt
              ? new Date(doc.createdAt).toISOString()
              : null,
          },
        },
        "Marketplace profile loaded",
      ),
    );
  }),
);

export default router;
