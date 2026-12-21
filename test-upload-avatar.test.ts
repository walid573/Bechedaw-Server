/**
 * Tests for the shared Cloudinary avatar upload endpoint:
 * POST /api/v1/uploads/avatar
 *
 * Auth middleware, env.ts and the Cloudinary SDK are mocked; no real
 * credentials, database or network calls are used.
 */

import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  mock,
} from "bun:test";
import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { errorHandler } from "./src/shared/middleware/error-handler";
import { resetAvatarUploadRateLimit } from "./src/shared/middleware/avatar-upload-rate-limit";

const originalEnv = { ...process.env };

let server: ReturnType<typeof createServer> | null = null;
let baseUrl = "";
let cloudinaryUploadMock: any = null;
let profileUpdateMock: any = null;
let currentUser: Record<string, unknown> | null = null;
let banned = false;

function makeEnv(cloudinaryConfigured: boolean) {
  return {
    CLOUDINARY_CLOUD_NAME: cloudinaryConfigured ? "test-cloud" : undefined,
    CLOUDINARY_API_KEY: cloudinaryConfigured ? "test-key" : undefined,
    CLOUDINARY_API_SECRET: cloudinaryConfigured ? "test-secret" : undefined,
  };
}

async function setupApp(cloudinaryConfigured: boolean, cloudinaryFail = false) {
  process.env = { ...originalEnv, ...makeEnv(cloudinaryConfigured) };
  resetAvatarUploadRateLimit();
  currentUser = {
    _id: "buyer-123",
    authUserId: "auth-buyer-123",
    name: "Buyer One",
    email: "buyer@example.com",
    image: null,
    role: "user",
    sellerStatus: "none",
    isBanned: false,
  };
  banned = false;
  profileUpdateMock = mock(async () => ({ matchedCount: 1 }));

  for (const key of Object.keys(require.cache)) {
    if (
      key.includes("config/env") ||
      key.includes("config/cloudinary") ||
      key.includes("routes/upload")
    ) {
      delete require.cache[key];
    }
  }

  mock.module("./src/config/env.ts", () => ({
    env: {
      ...makeEnv(cloudinaryConfigured),
      BETTER_AUTH_URL: "http://localhost:5000",
    },
  }));

  // Auth middleware that behaves like the real one for the cases under test:
  // missing token -> 401, banned -> 403, otherwise attaches the current user.
  mock.module("./src/shared/middleware/authenticate.ts", () => ({
    authenticate: mock(
      (
        req: { headers?: Record<string, unknown>; user?: unknown },
        res: {
          status: (code: number) => { json: (body: unknown) => void };
        },
        next: () => void,
      ) => {
        if (!req.headers?.authorization) {
          res.status(401).json({
            success: false,
            message: "Missing Authorization header",
            error: { code: "UNAUTHENTICATED" },
          });
          return;
        }
        if (banned) {
          res.status(403).json({
            success: false,
            message: "Account is banned",
            error: { code: "FORBIDDEN" },
          });
          return;
        }
        req.user = currentUser;
        next();
      },
    ),
  }));

  mock.module("./src/shared/middleware/requireApprovedSeller.ts", () => ({
    requireApprovedSeller: mock(
      (
        req: { user?: { role?: string; sellerStatus?: string } },
        res: { status: (code: number) => { json: (body: unknown) => void } },
        next: () => void,
      ) => {
        if (req.user?.role !== "seller" || req.user?.sellerStatus !== "approved") {
          res.status(403).json({
            success: false,
            message: "Access denied. Approved seller account required.",
            error: { code: "FORBIDDEN" },
          });
          return;
        }
        next();
      },
    ),
  }));

  // Spy on model writes to prove the upload-only endpoints never touch profile
  // avatars directly (persistence is done separately via PATCH /api/v1/me).
  mock.module("./src/models/user.ts", () => ({
    UserProfile: {
      findByIdAndUpdate: profileUpdateMock,
      updateOne: profileUpdateMock,
    },
  }));

  mock.module("cloudinary", () => ({
    v2: {
      config: mock(() => {}),
      uploader: {
        upload: (cloudinaryUploadMock = mock(async (dataUrl: string, options: Record<string, unknown>) => {
          if (cloudinaryFail) {
            const failure = {
              request_options: {
                auth: "test-key:test-secret",
                headers: { Authorization: "Bearer secret" },
              },
              error: { message: "Cloudinary is down", http_code: 503 },
            };
            throw failure;
          }
          void dataUrl;
          const folder = String(options?.folder ?? "");
          return {
            secure_url: `https://res.cloudinary.com/test-cloud/image/upload/v1/${folder}/avatar-public-id.png`,
            public_id: `${folder}/avatar-public-id`,
          };
        })),
      },
    },
  }));

  const { default: uploadRouter } = await import("./src/routes/upload.ts");
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use("/api/v1/uploads", uploadRouter);
  app.use(errorHandler);

  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  server = createServer(app);
  await new Promise<void>((resolve) => {
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
}

async function teardown() {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  resetAvatarUploadRateLimit();
  mock.restore();
  process.env = originalEnv;
  for (const key of Object.keys(require.cache)) {
    if (
      key.includes("config/env") ||
      key.includes("config/cloudinary") ||
      key.includes("routes/upload")
    ) {
      delete require.cache[key];
    }
  }
}

async function postJson(path: string, body: unknown, token?: string) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }
  return { status: res.status, body: data };
}

function pngDataUrl(extraBytes = 0): string {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const bytes = extraBytes > 0 ? Buffer.concat([pngSig, Buffer.alloc(extraBytes, 0)]) : pngSig;
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function jpegDataUrl(extraBytes = 0): string {
  const jpegSig = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  const bytes = extraBytes > 0 ? Buffer.concat([jpegSig, Buffer.alloc(extraBytes, 0)]) : jpegSig;
  return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}

function webpDataUrl(): string {
  const webpSig = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  return `data:image/webp;base64,${webpSig.toString("base64")}`;
}

describe("POST /api/v1/uploads/avatar", () => {
  beforeEach(async () => {
    cloudinaryUploadMock = null;
    await setupApp(true);
  });

  afterEach(async () => {
    await teardown();
  });

  it("rejects unauthenticated requests with 401", async () => {
    const { status, body } = await postJson("/api/v1/uploads/avatar", {
      image: pngDataUrl(),
    });
    expect(status).toBe(401);
    expect((body as { error?: { code?: string } }).error?.code).toBe("UNAUTHENTICATED");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
    expect(profileUpdateMock).toHaveBeenCalledTimes(0);
  });

  it("rejects banned users with 403", async () => {
    banned = true;
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: pngDataUrl() },
      "fake-token",
    );
    expect(status).toBe(403);
    expect((body as { error?: { code?: string } }).error?.code).toBe("FORBIDDEN");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("allows a buyer to upload an avatar to the bechedaw/avatars folder", async () => {
    currentUser = {
      _id: "buyer-123",
      authUserId: "auth-buyer-123",
      name: "Buyer One",
      email: "buyer@example.com",
      image: null,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    };
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: pngDataUrl() },
      "buyer-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
    const data = (body as { data?: Record<string, unknown> }).data!;
    expect(Object.keys(data).sort()).toEqual(["public_id", "secure_url"]);
    expect(String(data.secure_url)).toBe(
      "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/avatar-public-id.png",
    );
    expect(String(data.secure_url).startsWith("https://")).toBe(true);
    expect(data.public_id).toBe("bechedaw/avatars/avatar-public-id");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(1);
    const [, options] = cloudinaryUploadMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.folder).toBe("bechedaw/avatars");
    expect(options.resource_type).toBe("image");
    // Upload endpoint does not modify the profile by itself; PATCH /me persists.
    expect(profileUpdateMock).toHaveBeenCalledTimes(0);
  });

  it("allows a seller to upload an avatar", async () => {
    currentUser = {
      _id: "seller-123",
      authUserId: "auth-seller-123",
      name: "Seller One",
      email: "seller@example.com",
      image: null,
      role: "seller",
      sellerStatus: "approved",
      isBanned: false,
    };
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: jpegDataUrl() },
      "seller-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(1);
  });

  it("allows an admin to upload an avatar", async () => {
    currentUser = {
      _id: "admin-123",
      authUserId: "auth-admin-123",
      name: "Admin One",
      email: "admin@example.com",
      image: null,
      role: "admin",
      sellerStatus: "none",
      isBanned: false,
    };
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: webpDataUrl() },
      "admin-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an unsupported MIME type (GIF) with 400", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      {
        image:
          "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      },
      "buyer-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe("VALIDATION_ERROR");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("rejects non-image data URLs and missing image with 400", async () => {
    for (const payload of [
      {},
      { image: "not-a-data-url" },
      { image: "data:text/plain;base64,aGVsbG8=" },
      { image: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
    ]) {
      const { status, body } = await postJson("/api/v1/uploads/avatar", payload, "buyer-token");
      expect(status).toBe(400);
      expect((body as { error?: { code?: string } }).error?.code).toBe("VALIDATION_ERROR");
    }
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("rejects a file whose bytes do not match the claimed image signature", async () => {
    // Claim JPEG but provide PNG signature bytes.
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mismatch = `data:image/jpeg;base64,${pngSig.toString("base64")}`;
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: mismatch },
      "buyer-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe("VALIDATION_ERROR");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);

    // Claim PNG but provide plain text bytes.
    const plainText = Buffer.from("not an image").toString("base64");
    const fake = await postJson(
      "/api/v1/uploads/avatar",
      { image: `data:image/png;base64,${plainText}` },
      "buyer-token",
    );
    expect(fake.status).toBe(400);
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("rejects malformed and noncanonical base64 before calling Cloudinary", async () => {
    for (const image of [
      "data:image/jpeg;base64,!!!not-base64!!!",
      "data:image/jpeg;base64,AAA", // invalid length
      "data:image/jpeg;base64,AB==", // noncanonical
      "data:image/jpeg;base64,A===", // invalid padding
    ]) {
      const { status, body } = await postJson(
        "/api/v1/uploads/avatar",
        { image },
        "buyer-token",
      );
      expect(status).toBe(400);
      expect((body as { error?: { code?: string } }).error?.code).toBe("VALIDATION_ERROR");
    }
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("rejects an image larger than 2 MB with 400", async () => {
    const oversized = jpegDataUrl(2 * 1024 * 1024 + 1);
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: oversized },
      "buyer-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe("VALIDATION_ERROR");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("accepts an image at the 2 MB boundary", async () => {
    const exact = jpegDataUrl(2 * 1024 * 1024 - 4);
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: exact },
      "buyer-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
  });

  it("rejects a client-supplied user id field (strict body schema)", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      {
        image: pngDataUrl(),
        userId: "another-user-id",
        authUserId: "another-auth-id",
      },
      "buyer-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe("VALIDATION_ERROR");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("returns 503 SERVICE_UNAVAILABLE when Cloudinary is not configured", async () => {
    await teardown();
    await setupApp(false);

    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: pngDataUrl() },
      "buyer-token",
    );
    expect(status).toBe(503);
    expect((body as { error?: { code?: string } }).error?.code).toBe("SERVICE_UNAVAILABLE");
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("returns a safe 502 PROVIDER_ERROR on Cloudinary failure without leaking secrets", async () => {
    await teardown();
    await setupApp(true, true);

    const { status, body } = await postJson(
      "/api/v1/uploads/avatar",
      { image: pngDataUrl() },
      "buyer-token",
    );
    expect(status).toBe(502);
    expect((body as { error?: { code?: string } }).error?.code).toBe("PROVIDER_ERROR");
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("test-secret");
    expect(serialized).not.toContain("test-key");
    expect(serialized).not.toContain("Bearer secret");
    expect(serialized).not.toContain("data:image");
    expect(serialized).not.toContain("base64");
    // No profile update happens on a failed upload.
    expect(profileUpdateMock).toHaveBeenCalledTimes(0);
  });

  it("limits excessive avatar upload attempts per user with 429", async () => {
    for (let i = 0; i < 30; i += 1) {
      const res = await postJson(
        "/api/v1/uploads/avatar",
        { image: jpegDataUrl() },
        "buyer-token",
      );
      expect(res.status).toBe(200);
    }
    const limited = await postJson(
      "/api/v1/uploads/avatar",
      { image: jpegDataUrl() },
      "buyer-token",
    );
    expect(limited.status).toBe(429);
    expect((limited.body as { error?: { code?: string } }).error?.code).toBe("RATE_LIMITED");
  });

  it("keeps the legacy /uploads/avatars route as an approved-seller Cloudinary alias", async () => {
    currentUser = {
      _id: "buyer-123",
      authUserId: "auth-buyer-123",
      name: "Buyer One",
      email: "buyer@example.com",
      image: null,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    };
    const forbidden = await postJson(
      "/api/v1/uploads/avatars",
      { image: pngDataUrl() },
      "buyer-token",
    );
    expect(forbidden.status).toBe(403);

    currentUser = {
      _id: "seller-123",
      authUserId: "auth-seller-123",
      name: "Seller One",
      email: "seller@example.com",
      image: null,
      role: "seller",
      sellerStatus: "approved",
      isBanned: false,
    };
    const allowed = await postJson(
      "/api/v1/uploads/avatars",
      { image: pngDataUrl() },
      "seller-token",
    );
    expect(allowed.status).toBe(200);
    const data = (allowed.body as { data?: Record<string, unknown> }).data!;
    expect(String(data.url)).toBe(
      "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/avatar-public-id.png",
    );
    expect(data.secure_url).toBe(data.url);
    expect(data.public_id).toBe("bechedaw/avatars/avatar-public-id");
  });
});
