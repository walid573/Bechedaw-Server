/**
 * Centralized error handling middleware.
 * Converts all errors into consistent API error responses.
 */

import type { Request, Response, NextFunction } from "express";
import { failure, type ApiError } from "../http/envelope.ts";
import {
  AppError,
  isAppError,
  ValidationError,
  UnauthenticatedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  InternalError,
  ProviderError,
  NotApprovedError,
  InvalidOrderError,
  AlreadyDecidedError,
  AlreadyVerifiedError,
  NotDeliveredError,
} from "../http/errors.ts";
import { env } from "../../config/env.ts";

/**
 * Handles all errors thrown in the application.
 * Transforms them into standardized API responses.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Default error response
  let statusCode = 500;
  let errorResponse: ApiError = failure(
    "Internal server error",
    "INTERNAL_ERROR"
  );

  if (err instanceof ProviderError) {
    // Provider failures always use a fixed, client-safe message (ProviderError
    // enforces the allowlist in its constructor). This branch also keeps them
    // out of the generic Error branch below, which returns raw messages and
    // stack traces in development. Raw provider details are logged only at the
    // point of failure.
    statusCode = err.statusCode;
    errorResponse = failure(err.message, err.code, err.details);
  } else if (isAppError(err)) {
    // Known operational errors - use their status codes and codes
    statusCode = err.statusCode;
    errorResponse = failure(err.message, err.code, err.details);
  } else if (
    err &&
    typeof err === "object" &&
    (err as { type?: unknown }).type === "entity.too.large"
  ) {
    // Body-parser payload limit (e.g. verification document > 4 MB).
    statusCode = 413;
    errorResponse = failure(
      "Uploaded file is too large. The maximum size is 4 MB.",
      "PAYLOAD_TOO_LARGE",
    );
  } else if (err instanceof Error) {
    // Unknown errors - log the stack trace in development
    console.error("❌ Unexpected error:", err);
    if (env.NODE_ENV === "development") {
      errorResponse = failure(
        err.message,
        "INTERNAL_ERROR",
        { stack: err.stack }
      );
    } else {
      errorResponse = failure("Internal server error", "INTERNAL_ERROR");
    }
  } else {
    // Non-Error thrown
    console.error("❌ Unknown thrown value:", err);
    errorResponse = failure("Internal server error", "INTERNAL_ERROR");
  }

  res.status(statusCode).json(errorResponse);
}

/**
 * Async handler wrapper to avoid try/catch in route handlers.
 * Catches rejected promises and passes them to the error handler.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * 404 handler for unmatched routes.
 */
export function notFoundHandler(_req: Request, res: Response): void {
  const error = failure("Route not found", "NOT_FOUND");
  res.status(404).json(error);
}

/**
 * Predefined error creators for common scenarios.
 * These can be thrown directly in controllers/services.
 */
export const errors = {
  validation: (message: string, details?: Record<string, unknown>) =>
    new ValidationError(message, details),
  unauthenticated: (message?: string) => new UnauthenticatedError(message),
  forbidden: (message?: string) => new ForbiddenError(message),
  notFound: (resource: string, identifier?: string) =>
    new NotFoundError(resource, identifier),
  conflict: (message: string, details?: Record<string, unknown>) =>
    new ConflictError(message, details),
  rateLimit: (message?: string) => new RateLimitError(message),
  internal: (message?: string, details?: Record<string, unknown>) =>
    new InternalError(message, details),
  provider: (message: string, details?: Record<string, unknown>) =>
    new ProviderError(message, details),
  notApproved: (message?: string) => new NotApprovedError(message),
  invalidOrder: (message?: string) => new InvalidOrderError(message),
  alreadyDecided: (message?: string) => new AlreadyDecidedError(message),
  alreadyVerified: (message?: string) => new AlreadyVerifiedError(message),
  notDelivered: (message?: string) => new NotDeliveredError(message),
};