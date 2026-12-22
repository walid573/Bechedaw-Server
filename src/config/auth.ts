import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { MongoClient } from "mongodb";
import { jwt } from "better-auth/plugins/jwt";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { env } from "./env.ts";
import { buildConnectionUri, getDatabaseName } from "./mongoose.ts";
import { ensureMarketplaceProfile } from "../services/user-profile.ts";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordPolicyError,
} from "../shared/validation/password.ts";

// Better Auth uses its own native MongoClient (separate from Mongoose), but
// reuses the same placeholder-resolved URI and database name.
const mongoClient = new MongoClient(buildConnectionUri());
const dbName = getDatabaseName();
const authDb = dbName ? mongoClient.db(dbName) : mongoClient.db();

// With the frontend same-origin proxy, the canonical public auth URL is the
// frontend origin; make sure it is always trusted even if it was omitted from
// CLIENT_ORIGINS. Keep CLIENT_ORIGINS entries as configured.
const canonicalAuthOrigin = new URL(env.BETTER_AUTH_URL).origin;
const trustedOrigins = Array.from(new Set([canonicalAuthOrigin, ...env.CLIENT_ORIGINS]));

export const auth = betterAuth({
  appName: "Bechedaw",
  database: mongodbAdapter(authDb),
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins,

  emailAndPassword: {
    enabled: true,
    minPasswordLength: PASSWORD_MIN_LENGTH,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
  },

  // Google OAuth (optional). Enabled only when both credentials are present
  // so local email/password auth continues to work without Google setup.
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? {
        socialProviders: {
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          },
        },
      }
    : {}),

  // Authoritative server-side password policy. Runs before BetterAuth handles
  // signup or any credential-setting route so direct API calls cannot bypass
  // the complexity rules displayed by the signup UI. Sign-in is not affected:
  // pre-existing accounts keep working with their current passwords.
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      let candidate: unknown;
      if (ctx.path === "/sign-up/email") {
        candidate = (ctx.body as { password?: unknown } | undefined)?.password;
      } else if (
        ctx.path === "/change-password" ||
        ctx.path === "/reset-password" ||
        ctx.path === "/set-password"
      ) {
        candidate = (ctx.body as { newPassword?: unknown } | undefined)?.newPassword;
      } else {
        return;
      }

      if (typeof candidate !== "string") return;
      const policyError = passwordPolicyError(candidate);
      if (policyError) {
        throw APIError.from("BAD_REQUEST", {
          message: policyError,
          code: "PASSWORD_POLICY_VIOLATION",
        });
      }
    }),
  },

  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        input: false, // critical: users must not be able to submit role=admin at signup
      },
    },
  },

  // JWT plugin issues BetterAuth-signed tokens and exposes a JWKS endpoint
  // for independent verification (e.g. in Express). BetterAuth remains the
  // single issuer; Express only verifies public keys. No shared secret.
  plugins: [
    jwt({
      jwt: {
        // Stable issuer/audience must match what Express expects.
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        // 15-minute JWT lifetime; the session cookie stays longer for browser auth.
        expirationTime: "15m",
        // Minimal, safe payload: identity + claims the backend needs.
        // The marketplace `users` collection remains the authority for role/sellerStatus.
        definePayload: ({ user }) => ({
          sub: user.id,
          email: user.email,
          name: user.name,
        }),
        getSubject: ({ user }) => user.id,
      },
      jwks: {
        // EdDSA/Ed25519 keys (BetterAuth default). Rotate every 24h; keys
        // remain verifiable for the 30-day grace period after rotation.
        keyPairConfig: { alg: "EdDSA", crv: "Ed25519" },
        rotationInterval: 86400, // 1 day (seconds)
        gracePeriod: 2592000, // 30 days (seconds)
        // Default path is "/jwks" -> mounted at /api/auth/jwks by Express.
      },
    }),
  ],

  databaseHooks: {
    user: {
      create: {
        before: async (user) => ({
          data: { ...user, role: "user" },
        }),
        after: async (user) => {
          await ensureMarketplaceProfile(user);
        },
      },
      update: {
        after: async (user) => {
          await ensureMarketplaceProfile(user);
        },
      },
    },
  },
});