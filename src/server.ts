/**
 * HTTP server entry point.
 * Separates server startup from application configuration.
 * Uses Express's built-in listen method (works natively in Bun).
 */

import type { Server } from "node:http";
import { createApp } from "./app.ts";
import { env } from "./config/env.ts";
import { connectToDatabase, disconnectFromDatabase } from "./config/mongoose.ts";

/**
 * Starts the HTTP server using Express's built-in listen method.
 * This is the simplest and most reliable approach for Bun + Express.
 * Connects to MongoDB before accepting requests.
 */
export async function startServer(): Promise<Server> {
  // Connect to database first - server won't accept requests without DB
  await connectToDatabase();

  const app = createApp();

  const server = app.listen(env.PORT, "0.0.0.0", () => {
    console.log(`🚀 Server running on http://localhost:${env.PORT}`);
    console.log(`📍 Environment: ${env.NODE_ENV}`);
    console.log(`❤️  Health check: http://localhost:${env.PORT}/api/health`);
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(`\n❌ Port ${env.PORT} is already in use. Please stop any running instances and try again.\n`);
      process.exit(1);
    } else {
      console.error("❌ Server error:", error);
    }
  });

  return server;
}

/**
 * Graceful shutdown handler.
 * Closes the HTTP server and database connection cleanly on SIGINT / SIGTERM.
 */
export function setupGracefulShutdown(server: Server): void {
  const shutdown = async (signal: string): Promise<void> => {
    console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
    server.close(async (err) => {
      if (err) {
        console.error("❌ Error during server shutdown:", err);
        process.exit(1);
      }
      console.log("✅ HTTP server stopped");

      // Disconnect from database
      try {
        await disconnectFromDatabase();
      } catch (dbErr) {
        console.error("❌ Error during database disconnect:", dbErr);
        process.exit(1);
      }

      console.log("✅ Graceful shutdown complete");
      process.exit(0);
    });

    // Force shutdown after 30 seconds if graceful shutdown hangs
    setTimeout(() => {
      console.error("❌ Forced shutdown after timeout");
      process.exit(1);
    }, 30000);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

// Start server if this file is run directly
if (import.meta.main) {
  startServer()
    .then((server) => setupGracefulShutdown(server))
    .catch((error) => {
      console.error("❌ Failed to start server:", error);
      process.exit(1);
    });
}
