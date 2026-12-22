import type { Request, Response, NextFunction } from "express";
import { failure } from "../http/envelope.ts";

/**
 * Lightweight in-memory, per-client-IP rate limit for the AI assistant endpoint.
 *
 * IMPORTANT: this limiter is process-local. On multi-instance deployments
 * (or serverless) each instance gets a fresh map and concurrent instances do
 * not share counters, so it is NOT reliable global protection. It only helps
 * within a single warm instance. A shared store (e.g. Redis/Upstash) or a
 * platform rate-limit/WAF is a deployment requirement for real distributed
 * enforcement.
 *
 * Client identity comes from Express's resolved `req.ip` / socket address.
 * `X-Forwarded-For` only affects `req.ip` when Express's `trust proxy` is
 * explicitly configured with trusted proxy IPs/CIDRs/hops in `TRUST_PROXY`
 * (default: false, so raw client-supplied forwarding headers are ignored).
 * This middleware never reads client identity headers directly.
 */
export const AI_RATE_LIMIT_WINDOW_MS = 60_000;
export const AI_RATE_LIMIT_MAX_PER_WINDOW = 10;
export const AI_RATE_LIMIT_RETRY_AFTER_SECONDS = AI_RATE_LIMIT_WINDOW_MS / 1000;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

export interface AiRateLimitIdentitySource {
  ip?: string;
  socket?: { remoteAddress?: string };
  headers?: Record<string, unknown>;
}

/** Normalizes IPv4-mapped IPv6 addresses so the same client maps to one bucket. */
export function normalizeAiClientIp(ip: string): string {
  const trimmed = ip.trim();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

/**
 * Resolves the rate-limit bucket key from the transport/trusted-proxy identity.
 * Any raw request headers on the source object are intentionally ignored.
 */
export function resolveAiRateLimitKey(req: AiRateLimitIdentitySource): string {
  const raw = req.ip ?? req.socket?.remoteAddress;
  return raw ? normalizeAiClientIp(raw) : "anonymous";
}

export function aiRateLimit(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const key = resolveAiRateLimitKey(req);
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
    res.set("Retry-After", String(AI_RATE_LIMIT_RETRY_AFTER_SECONDS));
    res.status(429).json(
      failure(
        "Too many assistant requests. Please try again later.",
        "RATE_LIMITED",
        { retryAfterSeconds: AI_RATE_LIMIT_RETRY_AFTER_SECONDS },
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
