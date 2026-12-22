/**
 * Custom error classes for the application.
 * These provide structured error handling with HTTP status codes and error codes.
 */

export abstract class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly isOperational: boolean;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;

    // Ensure proper prototype chain for instanceof checks
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

/**
 * 400 - Bad Request: Invalid input data
 */
export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 400, "VALIDATION_ERROR", details);
    Object.setPrototypeOf(this, ValidationError.prototype);
  }
}

/**
 * 401 - Unauthorized: Missing or invalid authentication
 */
export class UnauthenticatedError extends AppError {
  constructor(message = "Authentication required") {
    super(message, 401, "UNAUTHENTICATED");
    Object.setPrototypeOf(this, UnauthenticatedError.prototype);
  }
}

/**
 * 403 - Forbidden: Authenticated but not allowed
 */
export class ForbiddenError extends AppError {
  constructor(message = "Access denied") {
    super(message, 403, "FORBIDDEN");
    Object.setPrototypeOf(this, ForbiddenError.prototype);
  }
}

/**
 * 404 - Not Found: Resource does not exist
 */
export class NotFoundError extends AppError {
  constructor(resource: string, identifier?: string) {
    const message = identifier
      ? `${resource} not found: ${identifier}`
      : `${resource} not found`;
    super(message, 404, "NOT_FOUND", { resource, identifier });
    Object.setPrototypeOf(this, NotFoundError.prototype);
  }
}

/**
 * 409 - Conflict: Resource already exists or state conflict
 */
export class ConflictError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 409, "CONFLICT", details);
    Object.setPrototypeOf(this, ConflictError.prototype);
  }
}

/**
 * 429 - Too Many Requests: Rate limiting
 */
export class RateLimitError extends AppError {
  constructor(message = "Too many requests") {
    super(message, 429, "RATE_LIMITED");
    Object.setPrototypeOf(this, RateLimitError.prototype);
  }
}

/**
 * 500 - Internal Server Error: Unexpected failures
 */
export class InternalError extends AppError {
  constructor(message = "Internal server error", details?: Record<string, unknown>) {
    super(message, 500, "INTERNAL_ERROR", details);
    Object.setPrototypeOf(this, InternalError.prototype);
  }
}

/**
 * Fixed, client-safe messages for external provider failures (Stripe,
 * Cloudinary, Gemini, Groq). Raw provider SDK output must never be placed in
 * a ProviderError or returned to API clients — detailed failures are logged
 * server-side only via `formatProviderErrorForLog`.
 */
export const PROVIDER_PUBLIC_MESSAGES = {
  payment: "We couldn't start secure checkout right now. Please try again in a moment.",
  upload: "We couldn't upload your image right now. Please try again.",
  ai: "The shopping assistant is temporarily unavailable. Please try again later.",
  generic: "A service provider is temporarily unavailable. Please try again in a moment.",
} as const;

export type ProviderPublicMessage =
  (typeof PROVIDER_PUBLIC_MESSAGES)[keyof typeof PROVIDER_PUBLIC_MESSAGES];

const SAFE_PROVIDER_MESSAGES: ReadonlySet<string> = new Set(
  Object.values(PROVIDER_PUBLIC_MESSAGES),
);

/**
 * Redacts credentials, tokens and key-like values from text before it is
 * written to server logs. Never pass raw secrets to log helpers.
 */
export function redactSecretsForLog(value: string): string {
  return value
    .replace(/\b(sk|rk|pk)_(test|live)_[A-Za-z0-9]+/g, "$1_$2_[REDACTED]")
    .replace(/\bwhsec_[A-Za-z0-9]+/g, "whsec_[REDACTED]")
    .replace(/\bgsk_[A-Za-z0-9]+/g, "gsk_[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]+/g, "AIza[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/([?&](?:key|api_key|apikey|token|secret)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]");
}

/**
 * Builds a single-line, secret-redacted description of a provider error for
 * server-side logs. Only error name/type/code and a truncated message are
 * included; never request headers, payloads or credentials.
 */
export function formatProviderErrorForLog(error: unknown): string {
  let detail: string;
  if (error instanceof Error) {
    const withMeta = error as Error & {
      type?: unknown;
      code?: unknown;
      statusCode?: unknown;
    };
    const parts = [withMeta.name || "Error"];
    if (typeof withMeta.type === "string" && withMeta.type.length > 0) {
      parts.push(withMeta.type);
    }
    if (
      typeof withMeta.statusCode === "number" ||
      typeof withMeta.statusCode === "string"
    ) {
      parts.push(`status=${String(withMeta.statusCode)}`);
    } else if (
      typeof withMeta.code === "number" ||
      typeof withMeta.code === "string"
    ) {
      parts.push(`code=${String(withMeta.code)}`);
    }
    detail = redactSecretsForLog(`${parts.join(" ")}: ${withMeta.message}`);
  } else {
    detail = redactSecretsForLog(String(error));
  }
  return detail.length > 500 ? `${detail.slice(0, 500)}…` : detail;
}

/**
 * 502 - Bad Gateway: External service failure.
 *
 * The message is restricted to a fixed allowlist of client-safe strings so a
 * raw provider error can never reach an API response, even if a caller wraps
 * one by mistake. Unknown messages fall back to the generic provider message.
 */
export class ProviderError extends AppError {
  constructor(
    message: string = PROVIDER_PUBLIC_MESSAGES.generic,
    details?: Record<string, unknown>
  ) {
    const safeMessage = SAFE_PROVIDER_MESSAGES.has(message)
      ? message
      : PROVIDER_PUBLIC_MESSAGES.generic;
    super(safeMessage, 502, "PROVIDER_ERROR", details);
    Object.setPrototypeOf(this, ProviderError.prototype);
  }
}

/**
 * 403 - Not Approved: Seller not approved or listing not active
 */
export class NotApprovedError extends AppError {
  constructor(message = "Resource not approved") {
    super(message, 403, "NOT_APPROVED");
    Object.setPrototypeOf(this, NotApprovedError.prototype);
  }
}

/**
 * 403 - Invalid Order: Order missing, cancelled, or not payable
 */
export class InvalidOrderError extends AppError {
  constructor(message = "Invalid order") {
    super(message, 403, "INVALID_ORDER");
    Object.setPrototypeOf(this, InvalidOrderError.prototype);
  }
}

/**
 * 409 - Already Decided: Moderation decision already made
 */
export class AlreadyDecidedError extends AppError {
  constructor(message = "Already decided") {
    super(message, 409, "ALREADY_DECIDED");
    Object.setPrototypeOf(this, AlreadyDecidedError.prototype);
  }
}

/**
 * 409 - Already Verified: Payment already verified
 */
export class AlreadyVerifiedError extends AppError {
  constructor(message = "Payment already verified") {
    super(message, 409, "ALREADY_VERIFIED");
    Object.setPrototypeOf(this, AlreadyVerifiedError.prototype);
  }
}

/**
 * 403 - Not Delivered: Review attempted before order delivery
 */
export class NotDeliveredError extends AppError {
  constructor(message = "Order not delivered") {
    super(message, 403, "NOT_DELIVERED");
    Object.setPrototypeOf(this, NotDeliveredError.prototype);
  }
}

/**
 * Checks if an error is an operational AppError (expected vs unexpected)
 */
export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}