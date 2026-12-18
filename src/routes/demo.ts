import { Router, type Request, type Response } from "express";
import { env } from "../config/env";
import { success, failure } from "../shared/http/envelope";
import { authenticate } from "../shared/middleware/authenticate";
import { authorize } from "../shared/middleware/authorize";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller";
import { type AuthenticatedRequest, type AuthUser } from "../shared/middleware/auth";

const router = Router();

/**
 * Public JWKS passthrough — useful for debugging and confirming the endpoint
 * is reachable by Express.
 */
router.get("/jwks", async (_req: Request, res: Response) => {
  const response = await fetch(`${env.BETTER_AUTH_URL}/api/auth/jwks`);
  res.status(response.status).json(await response.json());
});

/**
 * Demo protected route — requires authentication.
 * Returns the trusted marketplace profile from JWT.
 */
router.get("/me", authenticate, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user as AuthUser | undefined;
  if (!user) {
    res.status(401).json(failure("Not authenticated", "UNAUTHENTICATED"));
    return;
  }
  res.json(success({ user }));
});

/**
 * Admin-only route.
 * Tests: authorize("admin")
 */
router.get("/admin-only", authenticate, authorize("admin"), async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user as AuthUser | undefined;
  res.json(success({ message: "Admin access granted", user }));
});

/**
 * Seller or Admin route.
 * Tests: authorize("seller", "admin")
 */
router.get("/seller-or-admin", authenticate, authorize("seller", "admin"), async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user as AuthUser | undefined;
  res.json(success({ message: "Seller/Admin access granted", user }));
});

/**
 * Approved seller only route.
 * Tests: requireApprovedSeller
 */
router.get("/approved-seller-only", authenticate, requireApprovedSeller, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user as AuthUser | undefined;
  res.json(success({ message: "Approved seller access granted", user }));
});

/**
 * Public route (no authentication required).
 * This must remain accessible without JWT.
 */
router.get("/public", async (_req: Request, res: Response) => {
  res.json(success({ message: "Public endpoint accessible" }));
});

export default router;