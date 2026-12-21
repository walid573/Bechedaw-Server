/**
 * Tests for avatar/profile persistence through the existing PATCH /api/v1/me
 * endpoint. Mongoose models, auth middleware and the BetterAuth sync helper
 * are mocked; no real database or network is used.
 */

import { describe, it, expect, mock, beforeAll, afterAll, beforeEach } from "bun:test";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { errorHandler } from "./src/shared/middleware/error-handler";

const CLOUD_URL =
  "https://res.cloudinary.com/test-cloud/image/upload/v1712345678/bechedaw/avatars/avatar-123.png";
const LEGACY_LOCAL_PATH = `/api/uploads/avatars/${"a".repeat(32)}.jpg`;

let currentUser: Record<string, unknown> = {};
let userUpdateMock: ReturnType<typeof mock>;
let syncMock: ReturnType<typeof mock>;

const baseUser = {
  _id: "user-1",
  authUserId: "auth-user-1",
  name: "Test User",
  email: "user@example.com",
  image: "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/existing.png",
  phone: "+8801712345678",
  city: "Dhaka",
  bio: "Existing bio",
  language: "en",
  currency: "BDT",
  role: "user",
  sellerStatus: "none",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function resetState() {
  currentUser = {
    ...baseUser,
    authUserId: "auth-user-1",
  };
  userUpdateMock = mock((id: string, update: { $set: Record<string, unknown> }) => {
    const doc = { ...baseUser, _id: id, ...update.$set };
    return {
      select: () => ({
        lean: async () => doc,
      }),
    };
  });
  syncMock = mock(async () => undefined);
}

beforeAll(async () => {
  resetState();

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
        req.user = currentUser;
        next();
      },
    ),
  }));

  mock.module("./src/models/user.ts", () => ({
    UserProfile: {
      findByIdAndUpdate: (...args: unknown[]) => userUpdateMock(...args),
    },
  }));

  mock.module("./src/services/auth-user-sync.ts", () => ({
    syncAuthUserProfile: (...args: unknown[]) => syncMock(...args),
  }));
});

beforeEach(() => {
  resetState();
});

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const { default: meRouter } = await import("./src/routes/me.ts");
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use("/api/v1/me", meRouter);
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

async function patchMe(body: unknown, token = "token") {
  const res = await fetch(`${baseUrl}/api/v1/me`, {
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

describe("PATCH /api/v1/me avatar persistence", () => {
  it("persists a Cloudinary avatar URL on the authenticated user's own profile and syncs BetterAuth", async () => {
    const { status, body } = await patchMe({ image: CLOUD_URL });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.user.image).toBe(CLOUD_URL);

    expect(userUpdateMock.mock.calls.length).toBe(1);
    const [id, update, options] = userUpdateMock.mock.calls[0] as unknown as [
      string,
      { $set: Record<string, unknown> },
      Record<string, unknown>,
    ];
    expect(id).toBe("user-1");
    expect(update.$set).toEqual({ image: CLOUD_URL });
    expect(options.returnDocument).toBe("after");

    expect(syncMock.mock.calls.length).toBe(1);
    expect(syncMock.mock.calls[0]).toEqual(["auth-user-1", { image: CLOUD_URL }]);
  });

  it("supports buyer, seller and admin roles", async () => {
    for (const [role, sellerStatus] of [
      ["user", "none"],
      ["seller", "approved"],
      ["admin", "none"],
    ] as const) {
      resetState();
      currentUser = {
        ...baseUser,
        _id: `${role}-id`,
        authUserId: `auth-${role}-id`,
        role,
        sellerStatus,
      };
      const { status, body } = await patchMe({ image: CLOUD_URL });
      expect(status).toBe(200);
      expect(body.data.user.image).toBe(CLOUD_URL);
      expect(userUpdateMock.mock.calls[0]?.[0]).toBe(`${role}-id`);
    }
  });

  it("requires authentication", async () => {
    const res = await fetch(`${baseUrl}/api/v1/me`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: CLOUD_URL }),
    });
    expect(res.status).toBe(401);
    expect(userUpdateMock.mock.calls.length).toBe(0);
  });

  it("does not report a saved avatar when profile persistence fails", async () => {
    userUpdateMock = mock(() => {
      throw new Error("database write failed");
    });
    const originalError = console.error;
    console.error = mock(() => {}) as unknown as typeof console.error;
    let response: { status: number; body: Record<string, any> };
    try {
      response = await patchMe({ image: CLOUD_URL });
    } finally {
      console.error = originalError;
    }
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(response.body.success).toBe(false);
    expect(JSON.stringify(response.body)).not.toContain("avatar-123.png");
    expect(syncMock.mock.calls.length).toBe(0);
  });

  it("does not report success or sync when the marketplace profile is missing", async () => {
    userUpdateMock = mock(() => ({
      select: () => ({
        lean: async () => null,
      }),
    }));
    const response = await patchMe({ image: CLOUD_URL });
    expect(response.status).toBe(404);
    expect(response.body.success).toBe(false);
    expect(syncMock.mock.calls.length).toBe(0);
  });

  it("does not allow updating another user's avatar via client-supplied identifiers", async () => {
    for (const payload of [
      { image: CLOUD_URL, userId: "victim-id" },
      { image: CLOUD_URL, _id: "victim-id" },
      { image: CLOUD_URL, id: "victim-id" },
      { image: CLOUD_URL, authUserId: "victim-auth-id" },
    ]) {
      const { status, body } = await patchMe(payload);
      expect(status).toBe(400);
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(userUpdateMock.mock.calls.length).toBe(0);
    expect(syncMock.mock.calls.length).toBe(0);
  });

  it("rejects protected profile fields", async () => {
    const protectedPayloads: Array<Record<string, unknown>> = [
      { email: "attacker@example.com" },
      { role: "admin" },
      { sellerStatus: "approved" },
      { authUserId: "someone-else" },
      { isBanned: false },
      { wishlist: [] },
      { notifications: [] },
      { password: "hacked-password" },
    ];
    for (const payload of protectedPayloads) {
      const { status, body } = await patchMe(payload);
      expect(status).toBe(400);
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(userUpdateMock.mock.calls.length).toBe(0);
  });

  it("rejects arbitrary external URLs, other folders and other Cloudinary clouds", async () => {
    const badUrls = [
      "https://evil.example.com/avatar.png",
      "http://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/a.png",
      "https://res.cloudinary.com/other-cloud/image/upload/v1/bechedaw/avatars/a.png",
      "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/listings/a.png",
      "https://res.cloudinary.com/test-cloud/image/upload/v1/other/avatars/a.png",
      "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/a.png?x=1",
      "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/a.png#frag",
      "https://user:pass@res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/a.png",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "/listing-placeholder.svg",
    ];
    for (const image of badUrls) {
      const { status, body } = await patchMe({ image });
      expect(status).toBe(400);
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(userUpdateMock.mock.calls.length).toBe(0);
    expect(syncMock.mock.calls.length).toBe(0);
  });

  it("accepts Cloudinary avatar URLs without a version and legacy local avatar paths", async () => {
    const urls = [
      "https://res.cloudinary.com/test-cloud/image/upload/bechedaw/avatars/a.webp",
      LEGACY_LOCAL_PATH,
      `http://localhost:5000${LEGACY_LOCAL_PATH}`,
    ];
    for (const image of urls) {
      resetState();
      const { status, body } = await patchMe({ image });
      expect(status).toBe(200);
      expect(body.data.user.image).toBe(image);
    }
  });

  it("clears the avatar with an empty string and syncs null to BetterAuth", async () => {
    const { status, body } = await patchMe({ image: "" });
    expect(status).toBe(200);
    expect(userUpdateMock.mock.calls[0]?.[1]).toEqual({ $set: { image: null } });
    expect(body.data.user.image).toBeNull();
    expect(syncMock.mock.calls[0]).toEqual(["auth-user-1", { image: null }]);
  });

  it("keeps existing validation for other profile fields", async () => {
    const invalidName = await patchMe({ name: "A" });
    expect(invalidName.status).toBe(400);
    expect(invalidName.body.error?.code).toBe("VALIDATION_ERROR");

    const invalidPhone = await patchMe({ phone: "123" });
    expect(invalidPhone.status).toBe(400);
    expect(invalidPhone.body.error?.code).toBe("VALIDATION_ERROR");

    const longBio = await patchMe({ bio: "x".repeat(301) });
    expect(longBio.status).toBe(400);
    expect(userUpdateMock.mock.calls.length).toBe(0);

    const valid = await patchMe({
      name: "Updated Name",
      phone: "+880 1712-345678",
      city: "Chattogram",
      bio: "Updated bio",
      language: "bn",
      currency: "USD",
    });
    expect(valid.status).toBe(200);
    expect(valid.body.data.user.name).toBe("Updated Name");
    expect(userUpdateMock.mock.calls[0]?.[1]).toEqual({
      $set: {
        name: "Updated Name",
        phone: "+880 1712-345678",
        city: "Chattogram",
        bio: "Updated bio",
        language: "bn",
        currency: "USD",
      },
    });
    // Name changes are mirrored to BetterAuth too; no image field in this PATCH.
    expect(syncMock.mock.calls[0]).toEqual(["auth-user-1", { name: "Updated Name" }]);
  });

  it("rejects an oversized image URL string", async () => {
    const longUrl = `https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/${"a".repeat(500)}.png`;
    const { status, body } = await patchMe({ image: longUrl });
    expect(status).toBe(400);
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });
});
