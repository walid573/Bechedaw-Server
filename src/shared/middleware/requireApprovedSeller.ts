/**
 * requireApprovedSeller middleware.
 *
 * Ensures the authenticated user is a seller with approved status.
 * Must be used AFTER authenticate middleware.
 *
 * Usage:
 *   router.post("/listings", authenticate, requireApprovedSeller, handler);
 */

import type { Request, Response, NextFunction } from "express";
import { type AuthUser, type AuthenticatedRequest, isApprovedSeller } from "./auth.ts";
import { failure } from "../http/envelope.ts";

/**
 * Middleware that allows only approved sellers.
 * Returns 403 for:
 * - Unauthenticated users
 * - Non-seller roles (user, admin)
 * - Sellers with status: none, pending, rejected
 */
export function requireApprovedSeller(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const user = req.user as AuthUser | undefined;

  if (!user) {
    res.status(401).json(
      failure("Authentication required", "UNAUTHENTICATED")
    );
    return;
  }

  if (!isApprovedSeller(user)) {
    // Detailed error message for debugging, but don't leak sensitive info
    let reason = "";
    if (user.role !== "seller") {
      reason = `User role is '${user.role}', not 'seller'`;
    } else if (user.isSellerSuspended === true) {
      reason = "Seller account is suspended";
    } else {
      reason = `Seller status is '${user.sellerStatus}', not 'approved'`;
    }

    res.status(403).json(
      failure(
        "Access denied. Approved seller account required.",
        "FORBIDDEN",
        {
          userRole: user.role,
          sellerStatus: user.sellerStatus,
          reason,
        }
      )
    );
    return;
  }

  next();
}