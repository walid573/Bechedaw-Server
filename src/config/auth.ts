import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { MongoClient } from "mongodb";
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
