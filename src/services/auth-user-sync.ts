import { isDatabaseReady } from "../config/mongoose.ts";

export interface AuthUserSyncUpdate {
  name?: string;
  image?: string | null;
}

/**
 * Mirrors marketplace profile changes (avatar and optionally name) into
 * BetterAuth's own `user` record.
 *
 * Why this is needed:
 * - Keeps the BetterAuth session image (used by the frontend as a fallback
 *   before the marketplace profile loads) and the auth user record consistent
 *   with the canonical marketplace avatar.
 * - `ensureMarketplaceProfile` no longer overwrites `users.image` on BetterAuth
 *   user updates, so a failed sync here cannot later resurrect a stale auth
 *   image over the marketplace avatar. Failure is still logged safely.
 *
 * The marketplace profile remains canonical for profile data. Sync is
 * best-effort: a sync failure must not roll back a successful marketplace
 * profile update. The auth user write goes through BetterAuth's internal
 * adapter, so BetterAuth remains the only writer of auth collections.
 */
export async function syncAuthUserProfile(
  authUserId: string,
  update: AuthUserSyncUpdate,
): Promise<void> {
  if (!authUserId) return;
  const hasName = update.name !== undefined;
  const hasImage = update.image !== undefined;
  if (!hasName && !hasImage) return;

  // Unit tests and non-DB contexts skip the BetterAuth write; in the running
  // server a successful marketplace UserProfile write implies DB readiness.
  if (!isDatabaseReady()) return;

  try {
    const { auth } = await import("../config/auth.ts");
    const context = await auth.$context;
    const data: Record<string, unknown> = {};
    if (hasName) data.name = update.name;
    if (hasImage) data.image = update.image;
    await context.internalAdapter.updateUser(authUserId, data);
  } catch {
    // Keep logs free of provider/DB error payloads, credentials and user data.
    console.error("[auth-sync] Failed to sync auth user profile");
  }
}
