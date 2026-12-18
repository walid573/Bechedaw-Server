import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { MongoClient } from "mongodb";
import { env } from "./env";

// Reuse the exact URI/database resolution your Mongoose config uses
// (including MONGODB_DB_NAME / MONGODB_NAME / placeholder substitution).
const resolvedMongoUri = env.MONGODB_URI;
const mongoClient = new MongoClient(resolvedMongoUri);
const dbName = env.MONGODB_DB_NAME || env.MONGODB_NAME;
const authDb = dbName ? mongoClient.db(dbName) : mongoClient.db();

export const auth = betterAuth({
  database: mongodbAdapter(authDb), // pass { client: mongoClient } when using a replica set/Atlas for transactions
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: env.CLIENT_ORIGINS.split(",").map((origin) => origin.trim()),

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
      },
    },
  },
});