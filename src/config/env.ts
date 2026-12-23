/**
 * Environment configuration with runtime validation.
 * All required variables are validated on startup.
 * Uses Bun's native environment variable support.
 */

import { z } from "zod";

const HttpUrl = z.url({ protocol: /^https?$/ });

/**
 * Comma-separated list of http(s) origins (scheme + host + optional port, no path).
 * Parsed into a string array so CORS and Better Auth share the same normalized list.
 */
const OriginList = z
  .string()
  .min(1, "CLIENT_ORIGINS is required")
  .transform((value, ctx) => {
    const origins = value
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);

    if (origins.length === 0) {
      ctx.addIssue({ code: "custom", message: "CLIENT_ORIGINS must contain at least one origin" });
      return z.NEVER;
    }

    for (const origin of origins) {
      if (!HttpUrl.safeParse(origin).success) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid origin "${origin}" (expected http://host[:port] or https://host[:port])`,
        });
        return z.NEVER;
      }
      if (new URL(origin).origin !== origin) {
        ctx.addIssue({
          code: "custom",
          message: `Origin "${origin}" must not include a path, query, or trailing slash`,
        });
        return z.NEVER;
      }
    }

    return origins;
  });

/**
 * Schema for required environment variables.
 * - NODE_ENV: Application environment (development, production, test)
 * - PORT: HTTP server port
 * - MONGODB_URI: MongoDB connection string (required for database connectivity)
 * - MONGODB_DB_NAME: Optional database name override (extracted from URI if not provided)
 * - MONGODB_NAME: Alternative name for MONGODB_DB_NAME (for compatibility)
 * - MONGODB_PASSWORD: Password to substitute into URI placeholder
 * - JWT_ISSUER: Issuer (iss) expected in BetterAuth JWTs
 * - JWT_AUDIENCE: Audience (aud) expected in BetterAuth JWTs
 * - BETTER_AUTH_JWKS_URL: URL of the BetterAuth JWKS endpoint used to verify JWTs
 * - BETTER_AUTH_SECRET: Better Auth signing/encryption secret (min 32 chars)
 * - BETTER_AUTH_URL: Public frontend origin where Better Auth is reached (the
 *   Next.js app proxies `/api/auth/*` to this backend, so OAuth callbacks and
 *   cookies use the frontend origin)
 * - CLIENT_ORIGINS: Allowed frontend origins (comma-separated)
 * - GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET: Optional Google OAuth credentials
 * - STRIPE_SECRET_KEY: Stripe test-mode secret key (sk_test_...; live keys rejected)
 * - STRIPE_WEBHOOK_SECRET: Stripe webhook signing secret (whsec_...) from the test-mode endpoint
 * - STRIPE_SUCCESS_URL: Frontend return URL after Checkout completion
 * - STRIPE_CANCEL_URL: Frontend return URL when buyer cancels Checkout
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  MONGODB_DB_NAME: z.string().min(1).optional(),
  MONGODB_NAME: z.string().min(1).optional(),
  MONGODB_PASSWORD: z.string().min(1).optional(),
  JWT_ISSUER: z.string().min(1, "JWT_ISSUER is required"),
  JWT_AUDIENCE: z.string().min(1, "JWT_AUDIENCE is required"),
  BETTER_AUTH_JWKS_URL: z.string().min(1, "BETTER_AUTH_JWKS_URL is required"),
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: HttpUrl,
  CLIENT_ORIGINS: OriginList,

  // Google OAuth (optional; enables "Continue with Google" when both are set)
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),

  STRIPE_SECRET_KEY: z
    .string()
    .min(1)
    .refine((val) => val.startsWith("sk_test_"), {
      message: "STRIPE_SECRET_KEY must be a Stripe test key (sk_test_...); live keys are not allowed",
    })
    .optional(),
  STRIPE_WEBHOOK_SECRET: z
    .string()
    .min(1)
    .refine((val) => val.startsWith("whsec_"), {
      message: "STRIPE_WEBHOOK_SECRET must start with whsec_",
    })
    .optional(),
  STRIPE_SUCCESS_URL: HttpUrl.optional(),
  STRIPE_CANCEL_URL: HttpUrl.optional(),

  // Cloudinary - listing image and avatar storage (optional; required for uploads)
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),

  // Express "trust proxy" hops, IP/CIDR list, or preset. Empty/false trusts no
  // proxy (recommended default). Never set to true/all in production.
  TRUST_PROXY: z.string().optional(),

  // Google Gemini AI (server-side only; never exposed to frontend)
  GEMINI_API_KEY: z.string().min(1, "GEMINI_API_KEY is required"),
  GEMINI_MODEL: z.string().min(1, "GEMINI_MODEL is required").default("gemini-helium"),

  // Groq AI fallback (optional; server-side only; never exposed to frontend).
  // When GROQ_API_KEY is absent, the server behaves exactly as Gemini-only.
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().min(1, "GROQ_MODEL is required").default("openai/gpt-oss-120b"),
});

/**
 * Parse and validate environment variables.
 * If validation fails, throws a clear error message listing missing/invalid values.
 */
const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:");
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;

/**
 * Type-safe access to validated environment variables.
 * Usage: import { env } from "@/config/env";
 */
