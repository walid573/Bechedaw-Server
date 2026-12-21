/**
 * Regression tests for BetterAuth ↔ marketplace avatar synchronization:
 *  - databaseHooks update must not overwrite the canonical marketplace image
 *    with a stale BetterAuth image.
 *  - A failed BetterAuth sync must not throw/roll back the marketplace update,
 *    and a subsequent BetterAuth user update still cannot restore stale data.
 *  - Successful sync writes through BetterAuth's internal adapter.
 */

import { describe, it, expect, mock, beforeAll, afterAll, beforeEach } from "bun:test";

let dbReady = true;
let updateAuthUserMock: ReturnType<typeof mock>;
let findOneAndUpdateMock: ReturnType<typeof mock>;

const STALE_AUTH_IMAGE =
  "https://res.cloudinary.com/test-cloud/image/upload/v1/bechedaw/avatars/stale.png";
const NEW_MARKETPLACE_IMAGE =
  "https://res.cloudinary.com/test-cloud/image/upload/v2/bechedaw/avatars/new.png";

function authUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "auth-user-1",
    name: "Rafi Ahmed",
    email: "seller@example.com",
    image: STALE_AUTH_IMAGE,
    role: "seller",
    ...overrides,
  };
}

beforeAll(() => {
  mock.module("./src/config/mongoose.ts", () => ({
    isDatabaseReady: () => dbReady,
  }));
  mock.module("./src/config/auth.ts", () => ({
    auth: {
      $context: Promise.resolve({
        internalAdapter: {
          updateUser: (...args: unknown[]) => updateAuthUserMock(...args),
        },
      }),
    },
  }));
  mock.module("./src/models/user.ts", () => ({
    UserProfile: {
      findOneAndUpdate: (...args: unknown[]) => findOneAndUpdateMock(...args),
    },
  }));
});

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  dbReady = true;
  updateAuthUserMock = mock(async () => ({ id: "auth-user-1" }));
  findOneAndUpdateMock = mock(async () => null);
});

function firstArg(mockFn: ReturnType<typeof mock>): string {
  const call = mockFn.mock.calls[0] as unknown[] | undefined;
  return String(call?.[0] ?? "");
}

async function loadServices() {
  const [{ ensureMarketplaceProfile }, { syncAuthUserProfile }] = await Promise.all([
    import("./src/services/user-profile.ts"),
    import("./src/services/auth-user-sync.ts"),
  ]);
  return { ensureMarketplaceProfile, syncAuthUserProfile };
}

describe("ensureMarketplaceProfile avatar safety", () => {
  it("does not write BetterAuth image into existing marketplace profiles on update", async () => {
    const { ensureMarketplaceProfile } = await loadServices();

    await ensureMarketplaceProfile(authUser());

    expect(findOneAndUpdateMock.mock.calls.length).toBe(1);
    const [filter, update, options] = findOneAndUpdateMock.mock.calls[0] as unknown as [
      Record<string, unknown>,
      { $set: Record<string, unknown>; $setOnInsert: Record<string, unknown> },
      Record<string, unknown>,
    ];
    expect(filter).toEqual({ authUserId: "auth-user-1" });
    expect(update.$set).toEqual({
      name: "Rafi Ahmed",
      email: "seller@example.com",
    });
    expect("image" in update.$set).toBe(false);
    // Image is only seeded when the marketplace profile is first inserted.
    expect(update.$setOnInsert.image).toBe(STALE_AUTH_IMAGE);
    expect(update.$setOnInsert.role).toBe("seller");
    expect(update.$setOnInsert.sellerStatus).toBe("approved");
    expect(options.upsert).toBe(true);
  });

  it("keeps a newer or cleared marketplace avatar when a later BetterAuth update hook runs with stale image", async () => {
    const { ensureMarketplaceProfile } = await loadServices();

    // Minimal document simulation of an upsert: $setOnInsert on insert, $set on update.
    let stored: Record<string, unknown> | null = null;
    findOneAndUpdateMock.mockImplementation(
      (
        filter: Record<string, unknown>,
        update: { $set: Record<string, unknown>; $setOnInsert: Record<string, unknown> },
      ) => {
        if (!stored) {
          stored = { ...filter, ...update.$setOnInsert, ...update.$set };
        } else {
          Object.assign(stored, update.$set);
        }
        return Promise.resolve(stored);
      },
    );

    // Initial BetterAuth create hook seeds the initial marketplace image.
    await ensureMarketplaceProfile(authUser());
    expect(stored!.image).toBe(STALE_AUTH_IMAGE);

    // Marketplace canonical avatar update succeeds.
    stored!.image = NEW_MARKETPLACE_IMAGE;

    // BetterAuth sync fails for that marketplace update.
    updateAuthUserMock = mock(async () => {
      throw new Error("auth database unavailable");
    });
    const { syncAuthUserProfile } = await loadServices();
    const originalError = console.error;
    const errorLog = mock(() => {});
    console.error = errorLog as unknown as typeof console.error;
    try {
      await syncAuthUserProfile("auth-user-1", { image: NEW_MARKETPLACE_IMAGE });
    } finally {
      console.error = originalError;
    }
    expect(errorLog.mock.calls.length).toBe(1);
    expect(firstArg(errorLog)).toContain("Failed to sync auth user profile");

    // Later BetterAuth user update fires databaseHooks.update.after with the
    // still-stale auth image. It must not overwrite the canonical marketplace image.
    await ensureMarketplaceProfile(authUser({ image: STALE_AUTH_IMAGE }));
    expect(stored!.image).toBe(NEW_MARKETPLACE_IMAGE);

    // Clearing the marketplace avatar must also survive a later stale auth hook.
    stored!.image = null;
    await ensureMarketplaceProfile(authUser({ image: STALE_AUTH_IMAGE }));
    expect(stored!.image).toBeNull();
  });
});

describe("syncAuthUserProfile", () => {
  it("writes image/name through BetterAuth's internal adapter when DB is ready", async () => {
    const { syncAuthUserProfile } = await loadServices();

    await syncAuthUserProfile("auth-user-1", {
      name: "Updated Name",
      image: NEW_MARKETPLACE_IMAGE,
    });

    expect(updateAuthUserMock.mock.calls.length).toBe(1);
    expect(updateAuthUserMock.mock.calls[0]).toEqual([
      "auth-user-1",
      { name: "Updated Name", image: NEW_MARKETPLACE_IMAGE },
    ]);
  });

  it("syncs a cleared avatar as null", async () => {
    const { syncAuthUserProfile } = await loadServices();
    await syncAuthUserProfile("auth-user-1", { image: null });
    expect(updateAuthUserMock.mock.calls[0]).toEqual(["auth-user-1", { image: null }]);
  });

  it("does not throw or leak sensitive error details when BetterAuth sync fails", async () => {
    updateAuthUserMock = mock(async () => {
      throw new Error("auth database unavailable: secret-token data:image/png;base64,AAAA");
    });
    const { syncAuthUserProfile } = await loadServices();
    const originalError = console.error;
    const errorLog = mock(() => {});
    console.error = errorLog as unknown as typeof console.error;
    let caught: unknown = null;
    try {
      await syncAuthUserProfile("auth-user-1", { image: NEW_MARKETPLACE_IMAGE });
    } catch (error) {
      caught = error;
    } finally {
      console.error = originalError;
    }
    expect(caught).toBeNull();
    expect(errorLog.mock.calls.length).toBe(1);
    const logged = firstArg(errorLog);
    expect(logged).toBe("[auth-sync] Failed to sync auth user profile");
    expect(logged).not.toContain("secret-token");
    expect(logged).not.toContain("data:image");
    expect(logged).not.toContain("base64");
  });

  it("skips the auth write when the database is not ready", async () => {
    dbReady = false;
    const { syncAuthUserProfile } = await loadServices();
    await syncAuthUserProfile("auth-user-1", { image: NEW_MARKETPLACE_IMAGE });
    expect(updateAuthUserMock.mock.calls.length).toBe(0);
  });

  it("does nothing when no syncable fields are provided", async () => {
    const { syncAuthUserProfile } = await loadServices();
    await syncAuthUserProfile("auth-user-1", {});
    expect(updateAuthUserMock.mock.calls.length).toBe(0);
  });
});
