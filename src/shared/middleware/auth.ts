/**
 * Authentication and authorization types.
 * Shared types for the auth middleware chain.
 */

import type { Request } from "express";
import { USER_ROLES, SELLER_STATUSES, type UserRole, type SellerStatus } from "../../models/user.ts";

export type { UserRole, SellerStatus };
export { USER_ROLES, SELLER_STATUSES };

/**
 * Minimal marketplace user profile attached to req.user after authentication.
 * Only includes fields needed for authorization decisions.
 */
export interface AuthUser {
  _id: string;
  authUserId: string;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
  sellerStatus: SellerStatus;
  isBanned: boolean;
  /** Seller-only suspension (absent on legacy profiles = not suspended). */
  isSellerSuspended?: boolean;
}

/**
 * Express Request extended with authenticated user.
 */
export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

/**
 * Type guard to check if a user has one of the allowed roles.
 */
export function hasRole(user: AuthUser | undefined, ...allowedRoles: UserRole[]): boolean {
  if (!user) return false;
  return allowedRoles.includes(user.role);
}

/**
 * Type guard to check if a user is an approved seller.
 */
export function isApprovedSeller(user: AuthUser | undefined): boolean {
  if (!user) return false;
  // A suspended seller keeps buyer access (authenticate still passes) but is
  // rejected by every seller-only guard.
  return (
    user.role === "seller" &&
    user.sellerStatus === "approved" &&
    user.isSellerSuspended !== true
  );
}

/**
 * Role constants for use in route definitions.
 */
export const ROLES = {
  USER: "user" as const,
  SELLER: "seller" as const,
  ADMIN: "admin" as const,
} as const;

/**
 * Seller status constants.
 */
export const SELLER_STATUS = {
  NONE: "none" as const,
  PENDING: "pending" as const,
  APPROVED: "approved" as const,
  REJECTED: "rejected" as const,
} as const;