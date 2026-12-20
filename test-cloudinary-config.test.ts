/**
 * Unit tests for Cloudinary listing image upload configuration.
 * Cloudinary SDK is mocked; no real credentials or uploads are used.
 */

import { describe, it, expect, mock, beforeEach } from "bun:test";

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
});

describe("isCloudinaryConfiguredFromEnv (pure)", () => {
  it("returns true when all three credentials are present", () => {
    const { isCloudinaryConfiguredFromEnv } = require("./src/config/cloudinary.ts");
    expect(
      isCloudinaryConfiguredFromEnv("test-cloud", "test-key", "test-secret"),
    ).toBe(true);
  });

  it("returns false when cloud name is missing", () => {
    const { isCloudinaryConfiguredFromEnv } = require("./src/config/cloudinary.ts");
    expect(isCloudinaryConfiguredFromEnv(undefined, "test-key", "test-secret")).toBe(false);
  });

  it("returns false when API key is missing", () => {
    const { isCloudinaryConfiguredFromEnv } = require("./src/config/cloudinary.ts");
    expect(isCloudinaryConfiguredFromEnv("test-cloud", undefined, "test-secret")).toBe(false);
  });

  it("returns false when API secret is missing", () => {
    const { isCloudinaryConfiguredFromEnv } = require("./src/config/cloudinary.ts");
    expect(isCloudinaryConfiguredFromEnv("test-cloud", "test-key", undefined)).toBe(false);
  });

  it("returns false when no credentials are set", () => {
    const { isCloudinaryConfiguredFromEnv } = require("./src/config/cloudinary.ts");
    expect(isCloudinaryConfiguredFromEnv(undefined, undefined, undefined)).toBe(false);
  });
});

describe("configureCloudinary", () => {
  it("throws when Cloudinary credentials are missing", () => {
    // Mock env explicitly so real local .env credentials never leak into tests.
    mock.module("./src/config/env.ts", () => ({
      env: {
        CLOUDINARY_CLOUD_NAME: undefined,
        CLOUDINARY_API_KEY: undefined,
        CLOUDINARY_API_SECRET: undefined,
        BETTER_AUTH_URL: "http://localhost:5000",
      },
    }));

    delete require.cache[require.resolve("./src/config/cloudinary.ts")];

    const { configureCloudinary } = require("./src/config/cloudinary.ts");
    expect(() => configureCloudinary()).toThrow("Cloudinary is not configured");
  });
});

describe("uploadListingImage", () => {
  it("returns secure_url and public_id from Cloudinary", async () => {
    mock.module("./src/config/env.ts", () => ({
      env: {
        CLOUDINARY_CLOUD_NAME: "test-cloud",
        CLOUDINARY_API_KEY: "test-key",
        CLOUDINARY_API_SECRET: "test-secret",
        BETTER_AUTH_URL: "http://localhost:5000",
      },
    }));

    mock.module("cloudinary", () => ({
      v2: {
        config: mock(() => {}),
        uploader: {
          upload: mock(async () => ({
            secure_url:
              "https://res.cloudinary.com/test-cloud/image/upload/v1/folder/public_id.jpg",
            public_id: "folder/public_id",
          })),
        },
      },
    }));

    // Clear cache so cloudinary.ts picks up mocked cloudinary + env with creds
    delete require.cache[require.resolve("./src/config/cloudinary.ts")];

    const { uploadListingImage } = require("./src/config/cloudinary.ts");
    const result = await uploadListingImage(
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD",
    );
    expect(result.secure_url).toBe(
      "https://res.cloudinary.com/test-cloud/image/upload/v1/folder/public_id.jpg",
    );
    expect(result.public_id).toBe("folder/public_id");
  });
});
