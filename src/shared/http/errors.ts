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
 * 502 - Bad Gateway: External service failure
 */
export class ProviderError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 502, "PROVIDER_ERROR", details);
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