import { UserProfile, type SellerStatus, type UserRole } from "../models/user.ts";

interface AuthUserProfile {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  role?: string | null;
}

function normalizeRole(value: string | null | undefined): UserRole {
  return value === "seller" || value === "admin" ? value : "user";
}

function sellerStatusForRole(role: UserRole): SellerStatus {
  return role === "seller" ? "approved" : "none";
}

/**
 * Creates or updates the Mongoose marketplace profile linked to a Better Auth user.
 * Better Auth owns credentials/sessions; this collection holds marketplace role/state.
 *
 * Marketplace `users.image` is the canonical profile avatar. On existing
 * profiles, Better Auth user updates must NOT write its `image` back into the
 * marketplace profile: if an earlier marketplace→BetterAuth avatar sync failed
 * (or was delayed), a later Better Auth user update (e.g. password change)
 * would otherwise resurrect the stale auth image over the newer marketplace
 * avatar. The auth image is therefore only seeded when the marketplace profile
 * is first inserted; subsequent avatar changes flow from marketplace to
 * BetterAuth via `syncAuthUserProfile`.
 */
export async function ensureMarketplaceProfile(authUser: AuthUserProfile): Promise<void> {
  const role = normalizeRole(authUser.role);

  await UserProfile.findOneAndUpdate(
    { authUserId: authUser.id },
    {
      $set: {
        name: authUser.name,
        email: authUser.email,
      },
      $setOnInsert: {
        image: authUser.image ?? null,
        role,
        sellerStatus: sellerStatusForRole(role),
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
}
