/**
 * Standardized API response envelopes.
 * All API responses follow this format for consistency.
 */

export interface ApiSuccess<T> {
  success: true;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiError {
  success: false;
  message: string;
  error: {
    code: string;
    details?: Record<string, unknown>;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

/**
 * Creates a successful API response.
 * @param data - The response payload
 * @param message - Human-readable success message
 * @param meta - Optional metadata (e.g., pagination info)
 */
export function success<T>(data: T, message = "OK", meta?: Record<string, unknown>): ApiSuccess<T> {
  return { success: true, message, data, meta };
}

/**
 * Creates an error API response.
 * @param message - Human-readable error message
 * @param code - Machine-readable error code
 * @param details - Optional additional error context
 */
export function failure(message: string, code: string, details?: Record<string, unknown>): ApiError {
  return { success: false, message, error: { code, details } };
}

/**
 * Pagination metadata helper.
 */
export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
}

/**
 * Creates pagination metadata from query params and total count.
 */
export function createPaginationMeta(
  page: number,
  limit: number,
  total: number
): PaginationMeta {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
  };
}