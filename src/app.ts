import express from "express";
import cors from "cors";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./config/auth.ts";
import { env } from "./config/env.ts";
import { errorHandler, notFoundHandler } from "./shared/middleware/error-handler.ts";
import { parseTrustProxySetting } from "./config/trust-proxy.ts";
import { success, failure } from "./shared/http/envelope.ts";
import {
  connectToDatabase,
  getConnectionState,
  isDatabaseReady,
} from "./config/mongoose.ts";
import categoryRouter from "./routes/category.ts";
import listingRouter from "./routes/listing.ts";
import sellerRouter from "./routes/seller.ts";
import orderRouter from "./routes/order.ts";
import uploadRouter from "./routes/upload.ts";
import adminListingRouter from "./routes/admin-listing.ts";
import adminOrderRouter from "./routes/admin-order.ts";
import adminPaymentRouter from "./routes/admin-payment.ts";
import adminUserRouter from "./routes/admin-user.ts";
import sellerApplicationRouter from "./routes/seller-application.ts";
import sellerPublicRouter from "./routes/seller-public.ts";
import adminSellerApplicationRouter from "./routes/admin-seller-application.ts";
import notificationRouter from "./routes/notification.ts";
import adminOverviewRouter from "./routes/admin-overview.ts";
import adminCategoryRouter from "./routes/admin-category.ts";
import adminReviewRouter from "./routes/admin-review.ts";
import adminSellerRouter from "./routes/admin-seller.ts";
import meRouter from "./routes/me.ts";
import reviewRouter from "./routes/review.ts";
import webhookRouter from "./routes/webhook.ts";
import aiRouter from "./routes/ai.ts";
import wishlistRouter from "./routes/wishlist.ts";

export function createApp(): express.Application {
  const app = express();

  // Only trust explicitly configured proxies (TRUST_PROXY). Trusting every
  // proxy lets any direct client spoof X-Forwarded-For and bypass per-IP
  // limits such as the AI assistant rate limiter.
  app.set("trust proxy", parseTrustProxySetting(env.TRUST_PROXY));

  // 1. CORS first (credentials: true requires explicit origins, not "*")
  app.use(
    cors({
      origin: env.CLIENT_ORIGINS,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );

  // 2. Better Auth BEFORE body parsers (it reads the raw request stream)
  app.all("/api/auth/{*any}", toNodeHandler(auth)); // Express 5
  // Express 4 would be: app.all("/api/auth/*", toNodeHandler(auth));

  // 2.5. Stripe webhooks BEFORE express.json() — signature verification
  //      requires the untouched raw Buffer body.
  app.use("/api/v1/webhooks", webhookRouter);

  // 3. Body parsers AFTER auth & raw webhooks
  //    Image uploads need a larger limit (base64-encoded 2 MB images produce
  //    ~2.7 MB payloads, within Vercel's 4.5 MB request-body limit).
  //    Scope the larger limit to upload routes only; keep 1mb for all other
  //    endpoints to limit exposure to large-body attacks.
  app.use("/api/v1/uploads/listings", express.json({ limit: "4mb" }));
  app.use("/api/v1/uploads/avatar", express.json({ limit: "4mb" }));
  app.use("/api/v1/uploads/avatars", express.json({ limit: "4mb" }));
  // Private seller verification documents are sent as raw binary (PDF/JPG/PNG)
  // so the 4 MB limit is not inflated by base64 encoding. Only the declared
  // document MIME types are parsed; the route verifies the actual file signature.
  app.use(
    "/api/v1/sellers/me/application/document",
    express.raw({
      type: ["application/pdf", "image/jpeg", "image/png"],
      limit: "4mb",
    }),
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));

  // Legacy local avatars uploaded before Cloudinary avatars are still served
  // from disk under /api/uploads so existing stored avatar URLs keep working.
  const uploadRoot = path.join(process.cwd(), "public", "uploads");
  mkdirSync(path.join(uploadRoot, "avatars"), { recursive: true });
  app.use("/api/uploads", express.static(uploadRoot, { maxAge: "1h" }));

  // 4. Health routes (unchanged)
  app.get("/api/health/live", (_req, res) => {
    res.json(
      success(
        { status: "alive", timestamp: new Date().toISOString(), uptime: process.uptime() },
        "Service is alive",
      ),
    );
  });

  app.get("/api/health/ready", (_req, res) => {
    const dbState = getConnectionState();
    const ready = isDatabaseReady();
    const data = {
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
    if (ready) res.json(success(data, "Service is ready"));
    else res.status(503).json(failure("Service not ready", "SERVICE_NOT_READY", data));
  });

  app.get("/api/health", (_req, res) => {
    const dbState = getConnectionState();
    const ready = isDatabaseReady();
    const data = {
      status: ready ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: env.NODE_ENV,
      liveness: { status: "alive" },
      readiness: {
        status: ready ? "ready" : "not ready",
        database: {
          connected: dbState.isConnected,
          connecting: dbState.isConnecting,
          error: dbState.error ? dbState.error.message : null,
        },
      },
    };
    res
      .status(ready ? 200 : 503)
      .json(success(data, ready ? "Service healthy" : "Service degraded"));
  });

  // 5. API v1 routes — authenticate is applied per-route in the routers
  //    (not globally) so public endpoints remain accessible
  app.use("/api/v1/me", meRouter);
  app.use("/api/v1/users", wishlistRouter);
  app.use("/api/v1/reviews", reviewRouter);
  app.use("/api/v1/categories", categoryRouter);
  app.use("/api/v1/listings", listingRouter);
  // Applicant routes live under /api/v1/sellers/applications and
  // /api/v1/sellers/me/application. Mounted BEFORE the sellerRouter
  // (/api/v1/sellers/me), which applies requireApprovedSeller at router level
  // and would otherwise block non-sellers from reaching /me/application.
  app.use("/api/v1/sellers", sellerApplicationRouter);
  app.use("/api/v1/sellers/me", sellerRouter);
  // Public seller profiles: mounted after /sellers/me so authenticated seller
  // dashboard routes always take precedence, and never requires auth.
  app.use("/api/v1/sellers", sellerPublicRouter);
  app.use("/api/v1/orders", orderRouter);
  app.use("/api/v1/uploads", uploadRouter);
  app.use("/api/v1/admin/users", adminUserRouter);
  app.use("/api/v1/admin/seller-applications", adminSellerApplicationRouter);
  app.use("/api/v1/notifications", notificationRouter);
  app.use("/api/v1/admin/listings", adminListingRouter);
  app.use("/api/v1/admin/orders", adminOrderRouter);
  app.use("/api/v1/admin/payments", adminPaymentRouter);
  app.use("/api/v1/admin/overview", adminOverviewRouter);
  app.use("/api/v1/admin/categories", adminCategoryRouter);
  app.use("/api/v1/admin/reviews", adminReviewRouter);
  app.use("/api/v1/admin/sellers", adminSellerRouter);
  app.use("/api/v1/ai", aiRouter);

  // 6. 404 handler for unmatched routes
  app.use(notFoundHandler);

  // 7. Centralized error handler (must be last middleware)
  app.use(errorHandler);

  return app;
}

// Vercel's Express preset executes this module and requires the Express
// application instance as the DEFAULT export ("a function or server").
// The named createApp factory remains the entry for the Bun runtime
// (server.ts).
//
// Serverless cold start: server.ts's startServer() never runs on Vercel, so
// without initializing here the lambda would serve requests with no database
// connection attempt at all (readiness stuck on {connected:false,
// connecting:false, error:null}). connectToDatabase() is idempotent (its
// isConnected/isConnecting guards prevent duplicate connections) and records
// failures in its connection state — surfaced by /api/health/ready — instead
// of crashing the cold start.
try {
  await connectToDatabase();
} catch (error) {
  console.error(
    "❌ MongoDB initialization failed:",
    error instanceof Error ? error.message : error,
  );
}

export default createApp();

