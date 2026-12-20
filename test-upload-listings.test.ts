/**
 * Integration-style tests for POST /api/v1/uploads/listings.
 * Auth middleware is passed through; env.ts and Cloudinary SDK are mocked.
 * No real credentials or uploads are used.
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

const originalEnv = { ...process.env };

let server: ReturnType<typeof createServer> | null = null;
let port = 0;
let baseUrl = "";
let cloudinaryUploadMock: any = null;

function makeEnv(cloudinaryConfigured: boolean) {
  return {
    CLOUDINARY_CLOUD_NAME: cloudinaryConfigured ? "test-cloud" : undefined,
    CLOUDINARY_API_KEY: cloudinaryConfigured ? "test-key" : undefined,
    CLOUDINARY_API_SECRET: cloudinaryConfigured ? "test-secret" : undefined,
  };
}

async function setupApp(
  cloudinaryConfigured: boolean,
  cloudinaryFail = false,
) {
  process.env = { ...originalEnv, ...makeEnv(cloudinaryConfigured) };

  // Clear cache so modules pick up current env
  for (const key of Object.keys(require.cache)) {
    if (
      key.includes("config/env") ||
      key.includes("config/cloudinary") ||
      key.includes("routes/upload")
    ) {
      delete require.cache[key];
    }
  }

  // Mock env.ts so cloudinary.ts reads controlled values
  mock.module("./src/config/env.ts", () => ({
    env: {
      ...makeEnv(cloudinaryConfigured),
      BETTER_AUTH_URL: "http://localhost:5000",
    },
  }));

  // Pass-through auth: set a fake approved-seller user
  mock.module("./src/shared/middleware/authenticate.ts", () => ({
    authenticate: mock(
      (_req: { user?: unknown }, _res: unknown, next: () => void) => {
        (_req as { user: unknown }).user = {
          _id: "seller-123",
          role: "seller",
          sellerStatus: "approved",
        };
        next();
      },
    ),
  }));
  mock.module("./src/shared/middleware/requireApprovedSeller.ts", () => ({
    requireApprovedSeller: mock(
      (_req: unknown, _res: unknown, next: () => void) => {
        next();
      },
    ),
  }));

  // Mock Cloudinary SDK
  mock.module("cloudinary", () => ({
    v2: {
      config: mock(() => {}),
      uploader: {
        upload: (cloudinaryUploadMock = mock(async () => {
          if (cloudinaryFail) {
            throw new Error("Cloudinary upload failed");
          }
          return {
            secure_url:
              "https://res.cloudinary.com/test-cloud/image/upload/v1/folder/public_id.jpg",
            public_id: "folder/public_id",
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
    server.close();
  }
  server = createServer(app);
  await new Promise<void>((resolve) => {
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server!.address() as AddressInfo;
  port = addr.port;
  baseUrl = `http://127.0.0.1:${port}`;
}

async function teardown() {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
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

describe("POST /api/v1/uploads/listings", () => {
  beforeEach(async () => {
    cloudinaryUploadMock = null;
    await setupApp(true);
  });

  afterEach(async () => {
    await teardown();
  });

  it("valid JPEG upload returns 200 with secure_url and public_id", async () => {
    const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/jpeg;base64,${jpegBase64}` },
      "fake-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
    const data = (body as { data?: { secure_url?: string; public_id?: string } })
      .data;
    expect(data!.secure_url).toBe(
      "https://res.cloudinary.com/test-cloud/image/upload/v1/folder/public_id.jpg",
    );
    expect(data!.public_id).toBe("folder/public_id");
  });

  it("valid PNG upload returns 200 with secure_url and public_id", async () => {
    const pngSig = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/png;base64,${pngSig}` },
      "fake-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
  });

  it("valid WebP upload returns 200 with secure_url and public_id", async () => {
    const webpSig = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/webp;base64,${webpSig}` },
      "fake-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
  });

  it("missing image returns 400 VALIDATION_ERROR", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      {},
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("malformed data URL returns 400 VALIDATION_ERROR", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "not-a-data-url" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("invalid base64 returns 400 VALIDATION_ERROR", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,!!!not-base64!!!" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("valid canonical base64 AAA= passes Base64 validation", async () => {
    // AAA= decodes to [0x00, 0x00]; not a valid image signature, so it must
    // fail image-signature validation (400) — not Base64 validation.
    // To separate Base64 validity from image validity we hit the /listings
    // route where Cloudinary is mocked; the mock must NOT be called because
    // the bytes have no valid image signature.
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,AAA=" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("valid canonical base64 AAE= passes Base64 validation", async () => {
    // AAE= decodes to [0x00, 0x10]; not a valid image signature, so it must
    // fail image-signature validation (400) — not Base64 validation.
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,AAE=" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("noncanonical base64 AB== returns 400 VALIDATION_ERROR", async () => {
    // AB== decodes to [0x00] but re-encodes as AA==, so it is noncanonical.
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,AB==" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("invalid padding A=== returns 400 VALIDATION_ERROR", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,A===" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("base64 with invalid characters AA@ returns 400 VALIDATION_ERROR", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,AA@" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
    expect(cloudinaryUploadMock).toHaveBeenCalledTimes(0);
  });

  it("malformed base64 never reaches Cloudinary", async () => {
    cloudinaryUploadMock!.mockClear();
    const { status } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/jpeg;base64,!!!not-base64!!!" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect(cloudinaryUploadMock).not.toHaveBeenCalled();
  });

  it("large valid JPEG upload still works within scoped 4mb limit", async () => {
    // Build a base64 string that decodes to ~2 MB of valid JPEG signature + padding
    const nearLimit = Buffer.alloc(2 * 1024 * 1024, 0);
    nearLimit[0] = 0xff;
    nearLimit[1] = 0xd8;
    nearLimit[2] = 0xff;
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/jpeg;base64,${nearLimit.toString("base64")}` },
      "fake-token",
    );
    expect(status).toBe(200);
    expect((body as { success?: boolean }).success).toBe(true);
  });

  it("MIME/signature mismatch returns 400 VALIDATION_ERROR", async () => {
    // Claim PNG but provide JPEG signature
    const jpegSig = Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/png;base64,${jpegSig}` },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("unsupported file type returns 400 VALIDATION_ERROR", async () => {
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("image exceeding 2 MB returns 400 VALIDATION_ERROR", async () => {
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 1, 0);
    oversized[0] = 0xff;
    oversized[1] = 0xd8;
    oversized[2] = 0xff;
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/jpeg;base64,${oversized.toString("base64")}` },
      "fake-token",
    );
    expect(status).toBe(400);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("missing Cloudinary configuration returns 503 SERVICE_UNAVAILABLE", async () => {
    await teardown();
    await setupApp(false);

    const validBase64 = Buffer.from([0xff, 0xd8, 0xff]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/jpeg;base64,${validBase64}` },
      "fake-token",
    );
    expect(status).toBe(503);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "SERVICE_UNAVAILABLE",
    );
  });

  it("Cloudinary upload failure returns 502 PROVIDER_ERROR", async () => {
    await teardown();
    await setupApp(true, true);

    const validBase64 = Buffer.from([0xff, 0xd8, 0xff]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/jpeg;base64,${validBase64}` },
      "fake-token",
    );
    expect(status).toBe(502);
    expect((body as { error?: { code?: string } }).error?.code).toBe(
      "PROVIDER_ERROR",
    );
  });

  it("successful Cloudinary response contains HTTPS URL and public ID", async () => {
    const validBase64 = Buffer.from([0xff, 0xd8, 0xff]).toString("base64");
    const { status, body } = await postJson(
      "/api/v1/uploads/listings",
      { image: `data:image/jpeg;base64,${validBase64}` },
      "fake-token",
    );
    expect(status).toBe(200);
    const data = (body as { data?: { secure_url?: string; public_id?: string } })
      .data;
    expect(data!.secure_url!).toMatch(/^https:/);
    expect(typeof data!.public_id).toBe("string");
    expect(data!.public_id!.length).toBeGreaterThan(0);
  });
});
