/**
 * Tests for seller profile avatar validation and BetterAuth sync in the
 * existing PATCH /api/v1/sellers/me/profile route. Service/model writes and
 * sync are mocked; no database or network is used.
 */

import { describe, it, expect, mock, beforeAll, afterAll, beforeEach } from "bun:test";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { errorHandler } from "./src/shared/middleware/error-handler";

const CLOUD_URL =
  "https://res.cloudinary.com/test-cloud/image/upload/v1712345678/bechedaw/avatars/seller-avatar.png";
const LEGACY_LOCAL_PATH = `/api/uploads/avatars/${"b".repeat(32)}.png`;

let updateSellerProfileMock: ReturnType<typeof mock>;
let syncMock: ReturnType<typeof mock>;

const approvedSeller = {
  _id: "seller-id-1",
  authUserId: "auth-seller-1",
  name: "Rafi Ahmed",
  email: "seller@example.com",
  image: null,
  role: "seller",
  sellerStatus: "approved",
  isBanned: false,
};

const updatedProfile = {
  id: "seller-id-1",
  name: "Rafi Ahmed",
  email: "seller@example.com",
  phone: "+880 1712-345678",
  city: "Dhaka",
  location: "Dhaka, BD",
  bio: "Bio",
  avatar: CLOUD_URL,
  memberSince: "2026-01-01T00:00:00.000Z",
  sellerStatus: "approved",
  accountStatus: "active",
  language: "en",
  currency: "BDT",
};

beforeAll(async () => {
  updateSellerProfileMock = mock(async () => updatedProfile);
  syncMock = mock(async () => undefined);

  mock.module("./src/config/env.ts", () => ({
    env: {
      NODE_ENV: "test",
      CLOUDINARY_CLOUD_NAME: "test-cloud",
      CLOUDINARY_API_KEY: "test-key",
      CLOUDINARY_API_SECRET: "test-secret",
      BETTER_AUTH_URL: "http://localhost:5000",
    },
  }));

  mock.module("./src/shared/middleware/authenticate.ts", () => ({
    authenticate: mock(
      (
        req: { headers?: Record<string, unknown>; user?: unknown },
        res: { status: (code: number) => { json: (body: unknown) => void } },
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
        req.user = approvedSeller;
        next();
      },
    ),
  }));

  mock.module("./src/shared/middleware/requireApprovedSeller.ts", () => ({
    requireApprovedSeller: mock((_req: unknown, _res: unknown, next: () => void) =>
      next(),
    ),
  }));

  mock.module("./src/services/auth-user-sync.ts", () => ({
    syncAuthUserProfile: (...args: unknown[]) => syncMock(...args),
  }));

  mock.module("./src/services/seller.ts", () => ({
    buildSellerProfile: mock(async () => updatedProfile),
    getSellerDashboard: mock(async () => ({})),
    getSellerListings: mock(async () => ({})),
    getSellerOrders: mock(async () => ({})),
    updateSellerProfile: (...args: unknown[]) => updateSellerProfileMock(...args),
  }));
});

beforeEach(() => {
  updateSellerProfileMock.mockClear();
  updateSellerProfileMock.mockImplementation(async () => updatedProfile);
  syncMock.mockClear();
});

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const { default: sellerRouter } = await import("./src/routes/seller.ts");
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use("/api/v1/sellers/me", sellerRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  mock.restore();
});

async function patchSellerProfile(body: unknown, token = "token") {
  const res = await fetch(`${baseUrl}/api/v1/sellers/me/profile`, {
    method: "PATCH",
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
  return { status: res.status, body: data as Record<string, any> };
}

describe("PATCH /api/v1/sellers/me/profile avatar validation", () => {
  it("accepts a Cloudinary avatar URL, updates the profile and syncs BetterAuth", async () => {
    const { status, body } = await patchSellerProfile({ image: CLOUD_URL });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(updateSellerProfileMock.mock.calls.length).toBe(1);
    expect(updateSellerProfileMock.mock.calls[0]?.[1]).toEqual({ image: CLOUD_URL });
    expect(syncMock.mock.calls[0]).toEqual(["auth-seller-1", { image: CLOUD_URL }]);
  });

  it("syncs both name and image when both are updated", async () => {
    const { status } = await patchSellerProfile({
      name: "Rafi Ahmed",
      image: CLOUD_URL,
    });
    expect(status).toBe(200);
    expect(syncMock.mock.calls[0]).toEqual([
      "auth-seller-1",
      { name: "Rafi Ahmed", image: CLOUD_URL },
    ]);
  });

  it("accepts legacy local avatar paths and empty string to clear the avatar", async () => {
    const legacy = await patchSellerProfile({ image: LEGACY_LOCAL_PATH });
    expect(legacy.status).toBe(200);
    expect(syncMock.mock.calls[0]).toEqual([
      "auth-seller-1",
      { image: LEGACY_LOCAL_PATH },
    ]);

    updateSellerProfileMock.mockClear();
    syncMock.mockClear();
    const cleared = await patchSellerProfile({ image: "" });
    expect(cleared.status).toBe(200);
    expect(updateSellerProfileMock.mock.calls[0]?.[1]).toEqual({ image: "" });
    expect(syncMock.mock.calls[0]).toEqual(["auth-seller-1", { image: null }]);
  });

  it("rejects arbitrary external URLs, other folders and other clouds", async () => {
    for (const image of [
      "https://evil.example.com/avatar.png",
      "http://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/a.png",
      "https://res.cloudinary.com/other-cloud/image/upload/v1/bechedaw/avatars/a.png",
      "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/listings/a.png",
      "javascript:alert(1)",
    ]) {
      const { status, body } = await patchSellerProfile({ image });
      expect(status).toBe(400);
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(updateSellerProfileMock.mock.calls.length).toBe(0);
    expect(syncMock.mock.calls.length).toBe(0);
  });

  it("rejects protected fields and invalid profile values", async () => {
    for (const payload of [
      { email: "attacker@example.com" },
      { role: "admin" },
      { sellerStatus: "approved" },
      { authUserId: "someone-else" },
      { isBanned: false },
      { name: "A" },
      { phone: "123" },
      { bio: "x".repeat(301) },
    ]) {
      const { status, body } = await patchSellerProfile(payload);
      expect(status).toBe(400);
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(updateSellerProfileMock.mock.calls.length).toBe(0);
  });

  it("does not sync BetterAuth when only non-identity fields change", async () => {
    const { status } = await patchSellerProfile({ bio: "New bio" });
    expect(status).toBe(200);
    expect(updateSellerProfileMock.mock.calls[0]?.[1]).toEqual({ bio: "New bio" });
    expect(syncMock.mock.calls.length).toBe(0);
  });

  it("requires authentication", async () => {
    const res = await fetch(`${baseUrl}/api/v1/sellers/me/profile`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: CLOUD_URL }),
    });
    expect(res.status).toBe(401);
    expect(updateSellerProfileMock.mock.calls.length).toBe(0);
  });

  it("does not report success or sync when seller profile persistence fails", async () => {
    updateSellerProfileMock.mockImplementation(async () => {
      throw new Error("database write failed");
    });
    const originalError = console.error;
    console.error = mock(() => {}) as unknown as typeof console.error;
    let response: { status: number; body: Record<string, any> };
    try {
      response = await patchSellerProfile({ image: CLOUD_URL });
    } finally {
      console.error = originalError;
    }
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(response.body.success).toBe(false);
    expect(syncMock.mock.calls.length).toBe(0);
  });
});
