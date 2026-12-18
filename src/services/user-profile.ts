import { UserProfile, type SellerStatus, type UserRole } from "../models/user";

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
 */
export async function ensureMarketplaceProfile(authUser: AuthUserProfile): Promise<void> {
  const role = normalizeRole(authUser.role);

  await UserProfile.findOneAndUpdate(
    { authUserId: authUser.id },
    {
      $set: {
        name: authUser.name,
        email: authUser.email,
        image: authUser.image ?? null,
      },
      $setOnInsert: {
        role,
        sellerStatus: sellerStatusForRole(role),
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
}
