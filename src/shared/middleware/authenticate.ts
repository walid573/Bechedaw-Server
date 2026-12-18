/**
 * authenticate middleware.
 *
 * Verifies the BetterAuth JWT sent as `Authorization: Bearer <token>`,
 * then loads the corresponding Mongoose marketplace profile (by authUserId).
 * The marketplace profile — not the JWT — is the authority for role and
 * sellerStatus. Attaches `req.user` for downstream handlers.
 *
 * Usage:
 *   router.use(authenticate); // apply to all routes in this router
 *
 * Requires:
 *   src/config/jwt.ts — JWKS-backed JWT verification
 *   src/models/user.ts — Mongoose UserProfile model
 */

import type { Request, Response, NextFunction } from "express";
import {
  verifyBetterAuthJwt,
  type VerifiedJwtPayload,
} from "../../config/jwt";
import { UserProfile } from "../../models/user";
import { failure } from "../http/envelope";

/**
 * Extends Express Request with an authenticated marketplace user.
 */
export interface AuthenticatedRequest extends Request {
  user?: {
    _id: string;
    authUserId: string;
    name: string;
    email: string;
    image: string | null;
    role: string;
    sellerStatus: string;
    isBanned: boolean;
  };
}

/**
 * Middleware factory: verifies JWT and loads marketplace profile.
 */
export function authenticate(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json(
      failure("Missing Authorization header", "UNAUTHENTICATED"),
    );
    return;
  }

  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer") {
    res.status(401).json(
      failure("Malformed Authorization header. Use: Bearer <token>", "UNAUTHENTICATED"),
    );
    return;
  }

  const token = parts[1];
  if (!token) {
    res.status(401).json(failure("Missing Authorization header", "UNAUTHENTICATED"));
    return;
  }

  void verifyBetterAuthJwt(token).then(
    async (payload: unknown) => {
      const verified = payload as VerifiedJwtPayload;
      const subjectId = String(verified.sub ?? "");
      // Look up the marketplace profile linked to this BetterAuth user.
      // We do NOT trust role claims inside the JWT — the users collection is authority.
      const profile = await UserProfile.findOne({
        authUserId: subjectId,
      }).lean<{ _id: string; authUserId: string; name: string; email: string; image: string | null; role: string; sellerStatus: string; isBanned: boolean }>();

      if (!profile) {
        res.status(401).json(
          failure("Unknown marketplace profile", "UNAUTHENTICATED"),
        );
        return;
      }

      if (profile.isBanned) {
        res.status(403).json(
          failure("Account is banned", "FORBIDDEN"),
        );
        return;
      }

      req.user = {
        ...profile,
        _id: profile._id.toString(),
      };
      next();
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("expired") || message.includes("exp")) {
        res.status(401).json(failure("Token expired", "TOKEN_EXPIRED"));
        return;
      }
      if (message.includes("issuer") || message.includes("iss")) {
        res.status(401).json(failure("Invalid issuer", "INVALID_ISSUER"));
        return;
      }
      if (message.includes("audience") || message.includes("aud")) {
        res.status(401).json(failure("Invalid audience", "INVALID_AUDIENCE"));
        return;
      }
      if (message.includes("signature") || message.includes("Signature")) {
        res.status(401).json(failure("Invalid signature", "INVALID_SIGNATURE"));
        return;
      }
      res.status(401).json(failure("Invalid token", "UNAUTHENTICATED"));
    });
}