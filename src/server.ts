/**
 * HTTP server entry point.
 * Separates server startup from application configuration.
 * Uses Express's built-in listen method (works natively in Bun).
 */

import type { Server } from "node:http";
import { createApp } from "./app";
import { env } from "./config/env";

/**
 * Starts the HTTP server using Express's built-in listen method.
 * This is the simplest and most reliable approach for Bun + Express.
 */
export function startServer(): Server {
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
 * Closes the HTTP server cleanly on SIGINT / SIGTERM.
 */
export function setupGracefulShutdown(server: Server): void {
  const shutdown = (signal: string): void => {
    console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
    server.close((err) => {
      if (err) {
        console.error("❌ Error during shutdown:", err);
        process.exit(1);
      }
      console.log("✅ Server stopped");
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

// Start server if this file is run directly
if (import.meta.main) {
  const server = startServer();
  setupGracefulShutdown(server);
}
