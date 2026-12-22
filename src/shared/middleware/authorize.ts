/**
 * authorize middleware.
 *
 * Role-based access control for protected routes.
 * Checks the authenticated user's role against allowed roles.
 *
 * Usage:
 *   router.get("/admin", authenticate, authorize("admin"), handler);
 *   router.post("/listings", authenticate, authorize("seller", "admin"), handler);
 */

import type { Request, Response, NextFunction } from "express";
import { type AuthUser, type AuthenticatedRequest, type UserRole, hasRole } from "./auth.ts";
import { failure } from "../http/envelope.ts";

/**
 * Creates middleware that allows only users with specific roles.
 * Must be used AFTER authenticate middleware.
 *
 * @param allowedRoles - One or more roles that are permitted to access the route
 * @returns Express middleware that checks role and calls next() or returns 403
 */
export function authorize(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    // authenticate middleware should have run first and attached req.user
    const user = req.user as AuthUser | undefined;

    if (!user) {
      res.status(401).json(
        failure("Authentication required", "UNAUTHENTICATED")
      );
      return;
    }

    if (!hasRole(user, ...allowedRoles)) {
      res.status(403).json(
        failure(
          `Access denied. Required role(s): ${allowedRoles.join(", ")}`,
          "FORBIDDEN",
          { requiredRoles: allowedRoles, userRole: user.role }
        )
      );
      return;
    }

    next();
  };
}