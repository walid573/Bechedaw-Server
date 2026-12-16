/**
 * Express application setup.
 * Configures middleware, routes, and error handling.
 * Separated from server.ts for testability and clean separation of concerns.
 */

import express from "express";
import { errorHandler, notFoundHandler } from "./shared/middleware/error-handler";
import { success } from "./shared/http/envelope";
import { env } from "./config/env";

/**
 * Creates and configures the Express application.
 * @returns Configured Express application instance
 */
export function createApp(): express.Application {
  const app = express();

  // Parse JSON bodies (limit to 1MB for security)
  app.use(express.json({ limit: "1mb" }));

  // Parse URL-encoded bodies
  app.use(express.urlencoded({ extended: true }));

  // Trust proxy for correct IP addresses behind reverse proxies
  app.set("trust proxy", true);

  // Minimal CORS - allow all origins for development
  app.use((_req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    next();
  });

  // Health check endpoint - MUST be before 404 handler
  app.get("/api/health", (_req, res) => {
    const healthData = {
      status: "ok",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: env.NODE_ENV,
    };
    res.json(success(healthData, "Service healthy"));
  });

  // 404 handler for unmatched routes
  app.use(notFoundHandler);

  // Centralized error handler (must be last middleware)
  app.use(errorHandler);

  return app;
}