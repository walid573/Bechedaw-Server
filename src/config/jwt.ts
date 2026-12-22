/**
 * BetterAuth JWT verification for the Express backend.
 *
 * Uses a cached remote JWKS (from BetterAuth's /api/auth/jwks endpoint)
 * plus the jose library to verify tokens signed by BetterAuth's JWT plugin.
 *
 * No shared secret is used — the backend trusts only the public keys
 * published by BetterAuth, which supports key rotation via the JWT `kid`.
 */

import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTPayload } from "jose";
import { env } from "./env.ts";

/**
 * Cached remote JWKS. `createRemoteJWKSet` from jose caches the key set
 * and refreshes automatically when a `kid` is not found (key rotation).
 * It does NOT fetch on every verification — the cache is reused while fresh.
 */
const jwks = createRemoteJWKSet(new URL(env.BETTER_AUTH_JWKS_URL), {
  cacheMaxAge: 5 * 60 * 1000, // cache JWKS for 5 minutes
  cooldownDuration: 30 * 1000, // if key not found, cool down 30s before refetch
  timeoutDuration: 5000,
});

export interface VerifiedJwtPayload extends JWTPayload {
  sub: string;
  aud?: string | string[];
  iss?: string;
  exp?: number;
  iat?: number;
  [key: string]: unknown;
}

/**
 * Verify a BetterAuth JWT against the published JWKS.
 *
 * Enforces: signature (via JWKS key), algorithm allowlist, issuer,
 * audience, expiration (exp), and required subject (`sub`).
 *
 * @throws Error if verification fails or required claims are missing
 */
export async function verifyBetterAuthJwt(
  token: string,
): Promise<VerifiedJwtPayload> {
  const { payload } = await jwtVerify(token, jwks, {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    algorithms: ["EdDSA"], // BetterAuth default key algorithm
    clockTolerance: 5, // 5s clock skew tolerance
    requiredClaims: ["sub", "exp"],
  });

  if (!payload.sub) {
    throw new Error("JWT is missing required subject claim (sub)");
  }

  return payload as VerifiedJwtPayload;
}