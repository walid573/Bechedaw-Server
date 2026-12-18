/**
 * Express application setup.
 * Configures middleware, routes, and error handling.
 * Separated from server.ts for testability and clean separation of concerns.
 */

import express from "express";
import { errorHandler, notFoundHandler } from "./shared/middleware/error-handler";
import { success, failure, type ApiResponse } from "./shared/http/envelope";
import { env } from "./config/env";
import { getConnectionState, isDatabaseReady } from "./config/mongoose";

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

  // Liveness endpoint - confirms the server process is running
  // This should ALWAYS return 200 if the process is alive
  app.get("/api/health/live", (_req, res) => {
    const livenessData = {
      status: "alive",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
    res.json(success(livenessData, "Service is alive"));
  });

  // Readiness endpoint - confirms the server can accept requests
  // Returns 200 only if database is connected and ready
  // Returns 503 if database is not ready
  app.get("/api/health/ready", (_req, res) => {
    const dbState = getConnectionState();
    const ready = isDatabaseReady();

    const readinessData = {
      status: ready ? "ready" : "not ready",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      database: {
        connected: dbState.isConnected,
        connecting: dbState.isConnecting,
        error: dbState.error ? dbState.error.message : null,
      },
      environment: env.NODE_ENV,
    };

    if (ready) {
      res.json(success(readinessData, "Service is ready"));
    } else {
      res.status(503).json(failure("Service not ready", "SERVICE_NOT_READY", readinessData));
    }
  });

  // Combined health check endpoint (backward compatible)
  // Provides both liveness and readiness info in one response
  app.get("/api/health", (_req, res) => {
    const dbState = getConnectionState();
    const ready = isDatabaseReady();

    const healthData = {
      status: ready ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: env.NODE_ENV,
      liveness: {
        status: "alive",
      },
      readiness: {
        status: ready ? "ready" : "not ready",
        database: {
          connected: dbState.isConnected,
          connecting: dbState.isConnecting,
          error: dbState.error ? dbState.error.message : null,
        },
      },
    };

    // Return 200 if ready, 503 if not ready (but still alive)
    const statusCode = ready ? 200 : 503;
    res.status(statusCode).json(success(healthData, ready ? "Service healthy" : "Service degraded"));
  });

  // 404 handler for unmatched routes
  app.use(notFoundHandler);

  // Centralized error handler (must be last middleware)
  app.use(errorHandler);

  return app;
}