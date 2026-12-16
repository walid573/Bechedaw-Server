/**
 * Environment configuration with runtime validation.
 * All required variables are validated on startup.
 * Uses Bun's native environment variable support.
 */

import { z } from "zod";

/**
 * Schema for required environment variables.
 * - NODE_ENV: Application environment (development, production, test)
 * - PORT: HTTP server port
 * - MONGODB_URI: MongoDB connection string (placeholder for future milestones)
 * - JWT_SECRET: Secret for signing backend JWT tokens
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  MONGODB_URI: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
});

/**
 * Parse and validate environment variables.
 * If validation fails, throws a clear error message listing missing/invalid values.
 */
const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment variables:");
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;

/**
 * Type-safe access to validated environment variables.
 * Usage: import { env } from "@/config/env";
 *        const port = env.PORT;
 */