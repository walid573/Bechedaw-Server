import type { Response, NextFunction } from "express";
import { failure } from "../http/envelope";

/**
 * Lightweight in-memory, per-IP rate limit for the AI assistant endpoint.
 *
 * IMPORTANT: this limiter is process-local. On multi-instance deployments
 * (or serverless) each instance gets a fresh map and concurrent instances do
 * not share counters, so it is NOT reliable global protection. It only helps
 * within a single warm instance. A shared store (e.g. Redis/Upstash) or a
 * platform rate-limit/WAF is required for real distributed enforcement.
 *
 * The forwarded IP is taken from `req.ip`, which respects Express's trust
 * proxy configuration only when the server is explicitly configured to trust
 * a known proxy. Arbitrary `X-Forwarded-For` headers are NOT trusted.
 */
export const AI_RATE_LIMIT_WINDOW_MS = 60_000;
export const AI_RATE_LIMIT_MAX_PER_WINDOW = 10;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

export function aiRateLimit(
  req: import("express").Request,
  res: Response,
  next: NextFunction,
): void {
  // Use req.ip (respects trust proxy if configured) rather than raw headers.
  const key = req.ip ?? req.socket?.remoteAddress ?? "anonymous";
  const now = Date.now();
  const bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + AI_RATE_LIMIT_WINDOW_MS });
    if (buckets.size > 10_000) {
      for (const [bucketKey, value] of buckets) {
        if (value.resetAt <= now) buckets.delete(bucketKey);
      }
    }
    next();
    return;
  }

  if (bucket.count >= AI_RATE_LIMIT_MAX_PER_WINDOW) {
    res.status(429).json(
      failure(
        "Too many assistant requests. Please try again later.",
        "RATE_LIMITED",
        { retryAfterSeconds: AI_RATE_LIMIT_WINDOW_MS },
      ),
    );
    return;
  }

  bucket.count += 1;
  next();
}

/** Test helper to reset in-memory rate-limit buckets between cases. */
export function resetAiRateLimit(): void {
  buckets.clear();
}
