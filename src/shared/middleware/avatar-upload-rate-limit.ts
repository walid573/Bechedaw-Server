import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "./auth.ts";
import { failure } from "../http/envelope.ts";

/**
 * Lightweight in-memory, per-user rate limit for avatar uploads.
 *
 * The backend has no shared rate-limit middleware/store today, so this adds an
 * upload-specific limit without introducing a dependency.
 *
 * IMPORTANT: this limiter is process-local. On Vercel/serverless or any
 * multi-instance deployment each cold start gets a fresh map and concurrent
 * instances do not share counters, so it is NOT reliable global protection.
 * It only helps within a single warm instance. A shared store (e.g. a managed
 * Redis/Upstash backend or platform WAF/rate-limit) is required for real
 * distributed enforcement.
 */
export const AVATAR_UPLOAD_WINDOW_MS = 10 * 60 * 1000;
export const AVATAR_UPLOAD_MAX_PER_WINDOW = 30;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

export function avatarUploadRateLimit(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const user = req.user;
  const key = user?._id ?? user?.authUserId ?? req.ip ?? "anonymous";
  const now = Date.now();
  const bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + AVATAR_UPLOAD_WINDOW_MS });
    if (buckets.size > 10_000) {
      for (const [bucketKey, value] of buckets) {
        if (value.resetAt <= now) buckets.delete(bucketKey);
      }
    }
    next();
    return;
  }

  if (bucket.count >= AVATAR_UPLOAD_MAX_PER_WINDOW) {
    res.status(429).json(
      failure("Too many avatar upload attempts. Please try again later.", "RATE_LIMITED"),
    );
    return;
  }

  bucket.count += 1;
  next();
}

/** Test helper to reset in-memory rate-limit buckets between cases. */
export function resetAvatarUploadRateLimit(): void {
  buckets.clear();
}
