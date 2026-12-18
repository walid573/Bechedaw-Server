import { Router, type Request, type Response } from "express";
import { verifyBetterAuthJwt } from "../config/jwt";
import { UserProfile } from "../models/user";
import { failure, success } from "../shared/http/envelope";
import { env } from "../config/env";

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
 * Demo protected route — accepts a BetterAuth JWT in the Authorization header
 * and returns the trusted marketplace profile loaded from Mongoose.
 *
 * The `authenticate` middleware runs before this handler and attaches
 * `req.user`. In production this handler is replaced by feature routes that
 * also use `authorize` for role checks.
 */
interface MarketplaceUserInfo {
  _id: string;
  email: string;
  name: string;
  role: string;
  sellerStatus: string;
}

router.get("/me", async (req: Request, res: Response) => {
  const user = (req as Request & { user?: MarketplaceUserInfo }).user;
  if (!user) {
    res.status(401).json(failure("Not authenticated", "UNAUTHENTICATED"));
    return;
  }
  res.json(success({ user }));
});

export default router;