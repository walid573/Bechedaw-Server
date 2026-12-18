import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { MongoClient } from "mongodb";
import { jwt } from "better-auth/plugins/jwt";
import { env } from "./env";
import { buildConnectionUri, getDatabaseName } from "./mongoose";
import { ensureMarketplaceProfile } from "../services/user-profile";

// Better Auth uses its own native MongoClient (separate from Mongoose), but
// reuses the same placeholder-resolved URI and database name.
const mongoClient = new MongoClient(buildConnectionUri());
const dbName = getDatabaseName();
const authDb = dbName ? mongoClient.db(dbName) : mongoClient.db();

export const auth = betterAuth({
  appName: "Bechedaw",
  database: mongodbAdapter(authDb),
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: env.CLIENT_ORIGINS,

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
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