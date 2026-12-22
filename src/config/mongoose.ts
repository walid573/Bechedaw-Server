/**
 * MongoDB connection module using Mongoose.
 * Handles connection lifecycle, graceful shutdown, and readiness state.
 * Separated from Express routes for clean architecture.
 */

import mongoose from "mongoose";
import { env } from "./env.ts";

/**
 * Connection state tracking
 */
export interface ConnectionState {
  isConnected: boolean;
  isConnecting: boolean;
  error: Error | null;
}

/**
 * Current connection state
 */
let connectionState: ConnectionState = {
  isConnected: false,
  isConnecting: false,
  error: null,
};

/**
 * Builds the full MongoDB connection URI with optional database name override.
 * If MONGODB_DB_NAME is provided, it replaces the database in the URI.
 * Also substitutes MONGODB_NAME and MONGODB_PASSWORD placeholders if present.
 */
export function buildConnectionUri(): string {
  let baseUri = env.MONGODB_URI;

  // Substitute placeholders from environment variables if present
  // This allows using MONGODB_NAME and MONGODB_PASSWORD env vars in the URI
  if (env.MONGODB_NAME) {
    baseUri = baseUri.replace("MONGODB_NAME", env.MONGODB_NAME);
  }
  if (env.MONGODB_PASSWORD) {
    baseUri = baseUri.replace("MONGODB_PASSWORD", env.MONGODB_PASSWORD);
  }

  return baseUri;
}

/**
 * Database name used by both Mongoose and Better Auth.
 */
export function getDatabaseName(): string | undefined {
  return env.MONGODB_DB_NAME || env.MONGODB_NAME;
}

/**
 * Connects to MongoDB using Mongoose.
 * Reads connection string and database name from environment variables.
 * Returns a promise that resolves when connected or rejects on failure.
 */
export async function connectToDatabase(): Promise<void> {
  // Prevent multiple simultaneous connection attempts
  if (connectionState.isConnecting) {
    console.log("🔄 Database connection already in progress...");
    return;
  }

  if (connectionState.isConnected) {
    console.log("✅ Database already connected");
    return;
  }

  const mongodbUri = buildConnectionUri();
  // Use MONGODB_DB_NAME as primary, fall back to MONGODB_NAME for compatibility
  const dbName = getDatabaseName();

  connectionState.isConnecting = true;
  connectionState.error = null;

  try {
    console.log("🔌 Connecting to MongoDB...");

    // Mongoose connection options (supported by Mongoose v8+)
    // Use dbName option for Atlas SRV strings where database is not in URI
    const connectOptions: mongoose.ConnectOptions = {
      // Connection pool settings
      maxPoolSize: 10,
      minPoolSize: 2,

      // Timeout settings
      serverSelectionTimeoutMS: 10000, // How long to try selecting a server
      socketTimeoutMS: 45000, // How long a socket can be inactive before closing

      // Heartbeat settings
      heartbeatFrequencyMS: 10000, // How often to check server status

      // Retry settings
      retryWrites: true,
      retryReads: true,

      // Compression
      compressors: ["zlib"],

      // Auto-index in development (disabled in production for performance)
      autoIndex: env.NODE_ENV === "development",
    };

    // Add database name if specified (important for Atlas SRV connections)
    if (dbName) {
      connectOptions.dbName = dbName;
    }

    await mongoose.connect(mongodbUri, connectOptions);

    connectionState.isConnected = true;
    connectionState.isConnecting = false;
    connectionState.error = null;

    console.log("✅ MongoDB connected successfully");
    console.log(`📍 Database: ${mongoose.connection.name}`);
    console.log(`🔗 Host: ${mongoose.connection.host}:${mongoose.connection.port}`);
  } catch (error) {
    connectionState.isConnecting = false;
    connectionState.isConnected = false;
    connectionState.error = error instanceof Error ? error : new Error(String(error));

    console.error("❌ MongoDB connection failed:", connectionState.error.message);
    throw connectionState.error;
  }
}

/**
 * Disconnects from MongoDB gracefully.
 * Returns a promise that resolves when disconnected.
 */
export async function disconnectFromDatabase(): Promise<void> {
  if (!connectionState.isConnected && !connectionState.isConnecting) {
    console.log("📴 Database already disconnected");
    return;
  }

  console.log("🔌 Disconnecting from MongoDB...");

  try {
    await mongoose.disconnect();
    connectionState.isConnected = false;
    connectionState.isConnecting = false;
    console.log("✅ MongoDB disconnected gracefully");
  } catch (error) {
    console.error("❌ Error during MongoDB disconnect:", error);
    throw error;
  }
}

/**
 * Returns the current connection state.
 * Used by health checks and readiness probes.
 */
export function getConnectionState(): Readonly<ConnectionState> {
  return { ...connectionState };
}

/**
 * Checks if the database is ready to accept requests.
 * Returns true only when connected and not in an error state.
 */
export function isDatabaseReady(): boolean {
  return connectionState.isConnected && connectionState.error === null;
}

/**
 * Sets up Mongoose connection event listeners for monitoring.
 * These help track connection lifecycle in production.
 */
export function setupConnectionListeners(): void {
  mongoose.connection.on("connected", () => {
    connectionState.isConnected = true;
    connectionState.error = null;
    console.log("📡 Mongoose: connected to MongoDB");
  });

  mongoose.connection.on("disconnected", () => {
    connectionState.isConnected = false;
    console.log("📡 Mongoose: disconnected from MongoDB");
  });

  mongoose.connection.on("error", (error) => {
    connectionState.error = error;
    connectionState.isConnected = false;
    console.error("📡 Mongoose: connection error:", error.message);
  });

  mongoose.connection.on("reconnected", () => {
    connectionState.isConnected = true;
    connectionState.error = null;
    console.log("📡 Mongoose: reconnected to MongoDB");
  });

  mongoose.connection.on("close", () => {
    connectionState.isConnected = false;
    console.log("📡 Mongoose: connection closed");
  });
}

// Initialize listeners on module load
setupConnectionListeners();

/**
 * Gets the Mongoose connection instance for direct access if needed.
 * Use sparingly - prefer Mongoose models for database operations.
 */
export function getMongooseConnection() {
  return mongoose.connection;
}