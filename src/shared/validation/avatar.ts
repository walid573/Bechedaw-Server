import { env } from "../../config/env.ts";

const LEGACY_LOCAL_AVATAR_PATH = /^\/api\/uploads\/avatars\/[a-f0-9]{32}\.(jpg|png|webp)$/;
const CLOUDINARY_AVATAR_PATH =
  /^\/[^/]+\/image\/upload\/(?:v\d+\/)?bechedaw\/avatars\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * True when `value` is an avatar URL our backend considers safe to store.
 *
 * Accepted forms:
 * - Cloudinary HTTPS image URLs for the dedicated `bechedaw/avatars` folder
 *   (and the configured cloud when `CLOUDINARY_CLOUD_NAME` is set)
 * - Legacy local avatar paths `/api/uploads/avatars/<32 hex>.<ext>` and their
 *   absolute equivalent on `BETTER_AUTH_URL` so pre-existing avatars stay valid
 *
 * Arbitrary external URLs (including other hosts, other Cloudinary folders,
 * other Cloudinary clouds, non-HTTPS URLs, credentials or query strings) are
 * rejected so clients cannot impersonate uploaded avatar files.
 */
export function isAllowedAvatarUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;

  if (LEGACY_LOCAL_AVATAR_PATH.test(trimmed)) return true;

  const authBase = env.BETTER_AUTH_URL?.replace(/\/+$/, "");
  if (authBase && trimmed.startsWith(`${authBase}/api/uploads/avatars/`)) {
    return LEGACY_LOCAL_AVATAR_PATH.test(trimmed.slice(authBase.length));
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username || url.password || url.port || url.search || url.hash) return false;
  if (url.hostname !== "res.cloudinary.com") return false;

  const cloudSegment = url.pathname.split("/")[1] ?? "";
  const configuredCloud = env.CLOUDINARY_CLOUD_NAME?.trim();
  if (configuredCloud && cloudSegment !== configuredCloud) return false;
  if (!cloudSegment) return false;

  return CLOUDINARY_AVATAR_PATH.test(url.pathname);
}

/**
 * Normalizes an avatar update value: empty string clears the avatar to null.
 * Returns `undefined` when the field was not supplied.
 */
export function normalizeAvatarUpdate(
  value: string | null | undefined,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
