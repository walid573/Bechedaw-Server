/**
 * Unit tests for Cloudinary SDK error message extraction.
 * No real credentials or network calls are used.
 */

import { describe, it, expect } from "bun:test";
import { getCloudinaryErrorMessage } from "./src/config/cloudinary";

describe("getCloudinaryErrorMessage", () => {
  it("extracts the API message and HTTP code from the SDK's plain-object rejection", () => {
    const err = {
      request_options: { auth: "key:secret", headers: { Authorization: "secret" } },
      error: { message: "api_secret mismatch", http_code: 401 },
    };
    const message = getCloudinaryErrorMessage(err);
    expect(message).toBe("api_secret mismatch (HTTP 401)");
    expect(message).not.toContain("key:secret");
    expect(message).not.toContain("Authorization");
    expect(message).not.toContain("[object Object]");
  });

  it("uses Error.message when given an Error instance", () => {
    expect(getCloudinaryErrorMessage(new Error("boom"))).toBe("boom");
  });

  it("falls back to a generic message for unknown values", () => {
    expect(getCloudinaryErrorMessage(null)).toBe("Unknown Cloudinary error");
    expect(getCloudinaryErrorMessage({})).toBe("Unknown Cloudinary error");
  });
});
