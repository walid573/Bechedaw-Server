/**
 * Tests for the public seller profile endpoint:
 *  - pure allowlist DTO mapping
 *  - service availability rules, active-only filter, sorting, pagination and privacy
 *  - HTTP route validation/status codes via an isolated Express app
 * No real database or network is used; Mongoose models are mocked.
 */

import { describe, it, expect, mock, beforeEach, beforeAll, afterAll } from "bun:test";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const SELLER_ID = "6b25301069dfe59362a68e9c";
const OTHER_ID = "6b25301069dfe59362a68e9d";

let userDoc: Record<string, unknown> | null = null;
let listingDocs: Record<string, unknown>[] = [];
let totalCount = 0;

const findByIdCalls: string[] = [];
const findSelects: string[] = [];
const listingFilters: unknown[] = [];
const listingSorts: unknown[] = [];
const listingSkips: number[] = [];
const listingLimits: number[] = [];
const populateCalls: unknown[][] = [];

function resetCalls() {
  findByIdCalls.length = 0;
  findSelects.length = 0;
  listingFilters.length = 0;
  listingSorts.length = 0;
  listingSkips.length = 0;
  listingLimits.length = 0;
  populateCalls.length = 0;
}

mock.module("./src/config/env", () => ({
  env: { NODE_ENV: "test" },
}));

mock.module("./src/models/user", () => ({
  UserProfile: {
    findById: (id: string) => {
      findByIdCalls.push(id);
      return {
        select: (fields: string) => {
          findSelects.push(fields);
          return {
            lean: async () => userDoc,
          };
        },
      };
    },
  },
}));

mock.module("./src/models/listing", () => ({
  Listing: {
    countDocuments: async (filter: unknown) => {
      listingFilters.push(filter);
      return totalCount;
    },
    find: (filter: unknown) => {
      listingFilters.push(filter);
      const chain = {
        sort: (value: unknown) => {
          listingSorts.push(value);
          return chain;
        },
        skip: (value: number) => {
          listingSkips.push(value);
          return chain;
        },
        limit: (value: number) => {
          listingLimits.push(value);
          return chain;
        },
        populate: (...args: unknown[]) => {
          populateCalls.push(args);
          return chain;
        },
        lean: async () => listingDocs,
      };
      return chain;
    },
  },
}));

const {
  getPublicSellerProfile,
  toPublicSellerListingDto,
  PUBLIC_SELLER_SORTS,
} = await import("./src/services/public-seller");
const { default: sellerPublicRouter } = await import("./src/routes/seller-public");
const { errorHandler } = await import("./src/shared/middleware/error-handler");

const UUID_OBJECT_ID = /^[a-f\d]{24}$/i;

function approvedSeller(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => SELLER_ID },
    name: "Rafi Ahmed",
    image: "http://localhost:5000/api/uploads/avatars/rafi.jpg",
    city: "Dhaka",
    bio: "Curating quality pre-loved goods.",
    role: "seller",
    sellerStatus: "approved",
    isBanned: false,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    // Sensitive fields that may be present on the raw document; they must never
    // reach the DTO.
    email: "rafi@example.com",
    phone: "+8801700000000",
    authUserId: "auth-secret-id",
    wishlist: ["secret-wishlist"],
    notifications: ["secret-notification"],
    moderationNotes: "secret-moderation",
    ...overrides,
  };
}

function rawListing(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => OTHER_ID },
    title: "Sony WH-1000XM4",
    price: 21000,
    condition: "like_new",
    images: ["https://res.cloudinary.com/demo/image/upload/v1/sony.jpg"],
    location: "Dhaka",
    createdAt: new Date("2026-12-10T08:30:00.000Z"),
    categoryId: { name: "Electronics" },
    sellerId: SELLER_ID,
    status: "active",
    // Sensitive/moderation fields that must never be exposed.
    moderationNotes: "secret-listing-moderation",
    views: 999,
    ...overrides,
  };
}

beforeEach(() => {
  resetCalls();
  userDoc = approvedSeller();
  totalCount = 1;
  listingDocs = [rawListing()];
});

describe("toPublicSellerListingDto", () => {
  it("maps a listing using an explicit public allowlist only", () => {
    const dto = toPublicSellerListingDto(rawListing() as never);

    expect(Object.keys(dto).sort()).toEqual(
      [
        "category",
        "condition",
        "createdAt",
        "currency",
        "id",
        "image",
        "imageAlt",
        "images",
        "location",
        "price",
        "title",
      ].sort(),
    );
    expect(dto).toEqual({
      id: OTHER_ID,
      title: "Sony WH-1000XM4",
      category: "Electronics",
      price: 21000,
      currency: "BDT",
      condition: "like_new",
      location: "Dhaka",
      image: "https://res.cloudinary.com/demo/image/upload/v1/sony.jpg",
      imageAlt: "Sony WH-1000XM4",
      images: ["https://res.cloudinary.com/demo/image/upload/v1/sony.jpg"],
      createdAt: "2026-12-10T08:30:00.000Z",
    });

    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain("secret-listing-moderation");
    expect(serialized).not.toContain("moderationNotes");
    expect(serialized).not.toContain("views");
    expect(serialized).not.toContain("sellerId");
    expect(serialized).not.toContain("status");
  });

  it("falls back safely for missing/empty fields and filters invalid images", () => {
    const dto = toPublicSellerListingDto({
      _id: { toString: () => OTHER_ID },
      title: "Desk",
      price: Number.NaN,
      condition: "broken",
      images: ["", "   ", null, 42, "https://cdn.example.com/desk.jpg"],
      location: "   ",
      categoryId: { name: "  " },
      createdAt: "not-a-date",
    } as never);

    expect(dto.category).toBe("Uncategorised");
    expect(dto.price).toBe(0);
    expect(dto.condition).toBe("fair");
    expect(dto.location).toBe("Bangladesh");
    expect(dto.image).toBe("https://cdn.example.com/desk.jpg");
    expect(dto.images).toEqual(["https://cdn.example.com/desk.jpg"]);
    expect(dto.createdAt).toBeNull();
  });

  it("uses the placeholder image when there are no valid images and accepts string categories", () => {
    const dto = toPublicSellerListingDto({
      _id: { toString: () => OTHER_ID },
      title: "  Camera  ",
      price: 0,
      condition: "new",
      images: [],
      location: "Chattogram",
      categoryId: { _id: "cat-1" },
      createdAt: undefined,
    } as never);

    expect(dto.image).toBe("/listing-placeholder.svg");
    expect(dto.images).toEqual([]);
    expect(dto.category).toBe("Uncategorised");
    expect(dto.price).toBe(0);
    expect(dto.condition).toBe("new");
  });
});

describe("getPublicSellerProfile", () => {
  it("rejects a malformed seller id as not found without touching the database", async () => {
    await expect(
      getPublicSellerProfile("not-an-id", { page: 1, limit: 9, sort: "newest" }),
    ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    expect(findByIdCalls.length).toBe(0);
    expect(listingFilters.length).toBe(0);
  });

  it("returns 404 for nonexistent, banned, non-seller and non-approved accounts", async () => {
    const unavailable: Array<Record<string, unknown> | null> = [
      null,
      approvedSeller({ isBanned: true }),
      approvedSeller({ role: "buyer" }),
      approvedSeller({ role: "admin" }),
      approvedSeller({ sellerStatus: "pending" }),
      approvedSeller({ sellerStatus: "rejected" }),
      approvedSeller({ sellerStatus: undefined }),
    ];

    for (const doc of unavailable) {
      resetCalls();
      userDoc = doc;
      await expect(
        getPublicSellerProfile(SELLER_ID, { page: 1, limit: 9, sort: "newest" }),
      ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
      expect(findByIdCalls).toEqual([SELLER_ID]);
      // Listings must not be queried for unavailable accounts.
      expect(listingFilters.length).toBe(0);
      expect(listingSorts.length).toBe(0);
    }
  });

  it("returns the allowlisted seller DTO and never leaks sensitive user or listing fields", async () => {
    const { data, meta } = await getPublicSellerProfile(SELLER_ID, {
      page: 1,
      limit: 9,
      sort: "newest",
    });

    expect(Object.keys(data.seller).sort()).toEqual(
      [
        "activeListings",
        "avatar",
        "bio",
        "city",
        "id",
        "location",
        "memberSince",
        "name",
        "sellerStatus",
      ].sort(),
    );
    expect(data.seller).toEqual({
      id: SELLER_ID,
      name: "Rafi Ahmed",
      avatar: "http://localhost:5000/api/uploads/avatars/rafi.jpg",
      city: "Dhaka",
      location: "Dhaka, BD",
      bio: "Curating quality pre-loved goods.",
      sellerStatus: "approved",
      memberSince: "2026-12-01T10:00:00.000Z",
      activeListings: 1,
    });
    expect(meta).toEqual({ page: 1, limit: 9, total: 1, totalPages: 1, hasNext: false });

    const serialized = JSON.stringify({ data, meta });
    for (const secret of [
      "rafi@example.com",
      "email",
      "+8801700000000",
      "phone",
      "auth-secret-id",
      "authUserId",
      "secret-wishlist",
      "wishlist",
      "notifications",
      "moderationNotes",
      "secret-moderation",
      "secret-listing-moderation",
      "isBanned",
      "role",
    ]) {
      expect(serialized).not.toContain(secret);
    }

    // The projection must be an explicit allowlist, not a full document read.
    expect(findSelects[0]).toContain("_id");
    expect(findSelects[0]).toContain("name");
    expect(findSelects[0]).not.toContain("email");
    expect(findSelects[0]).not.toContain("phone");
    expect(findSelects[0]).not.toContain("authUserId");
    expect(findSelects[0]).not.toContain("wishlist");
    expect(findSelects[0]).not.toContain("notifications");
  });

  it("queries only active listings for the seller and populates only the category name", async () => {
    await getPublicSellerProfile(SELLER_ID, { page: 1, limit: 9, sort: "newest" });

    // Both countDocuments and find receive the same active-only filter.
    expect(listingFilters.length).toBe(2);
    for (const filter of listingFilters) {
      const f = filter as { sellerId: { toHexString(): string }; status: string };
      expect(f.sellerId.toHexString()).toBe(SELLER_ID);
      expect(f.status).toBe("active");
    }
    expect(populateCalls).toEqual([["categoryId", "name"]]);
    expect(listingSorts).toEqual([{ createdAt: -1, _id: -1 }]);
    expect(listingSkips).toEqual([0]);
    expect(listingLimits).toEqual([9]);
  });

  it("applies the sort map for price ascending and descending", async () => {
    expect(PUBLIC_SELLER_SORTS).toEqual(["newest", "price_asc", "price_desc"]);

    await getPublicSellerProfile(SELLER_ID, { page: 1, limit: 9, sort: "price_asc" });
    expect(listingSorts[0]).toEqual({ price: 1, _id: 1 });

    resetCalls();
    await getPublicSellerProfile(SELLER_ID, { page: 1, limit: 9, sort: "price_desc" });
    expect(listingSorts[0]).toEqual({ price: -1, _id: -1 });
  });

  it("computes DB skip/limit and pagination meta", async () => {
    totalCount = 10;
    listingDocs = [rawListing()];

    const page2 = await getPublicSellerProfile(SELLER_ID, {
      page: 2,
      limit: 4,
      sort: "price_asc",
    });
    expect(listingSkips).toEqual([4]);
    expect(listingLimits).toEqual([4]);
    expect(page2.meta).toEqual({ page: 2, limit: 4, total: 10, totalPages: 3, hasNext: true });
    expect(page2.data.seller.activeListings).toBe(10);

    resetCalls();
    const page3 = await getPublicSellerProfile(SELLER_ID, {
      page: 3,
      limit: 4,
      sort: "price_asc",
    });
    expect(listingSkips).toEqual([8]);
    expect(page3.meta).toEqual({ page: 3, limit: 4, total: 10, totalPages: 3, hasNext: false });
  });

  it("handles a seller with zero active listings", async () => {
    totalCount = 0;
    listingDocs = [];

    const { data, meta } = await getPublicSellerProfile(SELLER_ID, {
      page: 1,
      limit: 9,
      sort: "newest",
    });
    expect(data.listings).toEqual([]);
    expect(data.seller.activeListings).toBe(0);
    expect(meta).toEqual({ page: 1, limit: 9, total: 0, totalPages: 1, hasNext: false });
  });

  it("normalizes missing profile fields to safe public defaults", async () => {
    userDoc = approvedSeller({
      name: "   ",
      image: "  ",
      city: "",
      bio: undefined,
      createdAt: undefined,
    });

    const { data } = await getPublicSellerProfile(SELLER_ID, {
      page: 1,
      limit: 9,
      sort: "newest",
    });
    expect(data.seller.name).toBe("Bechedaw Seller");
    expect(data.seller.avatar).toBeNull();
    expect(data.seller.city).toBe("");
    expect(data.seller.location).toBe("Bangladesh");
    expect(data.seller.bio).toBe("");
    expect(data.seller.memberSince).toBeNull();
  });
});

describe("GET /api/v1/sellers/:sellerId/profile", () => {
  let server: Server;
  let baseUrl = "";

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/sellers", sellerPublicRouter);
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
  });

  it("returns 200 with the public envelope and defaults (page 1, limit 9, newest)", async () => {
    totalCount = 1;
    listingDocs = [rawListing()];

    const res = await fetch(`${baseUrl}/api/v1/sellers/${SELLER_ID}/profile`);
    const body = (await res.json()) as {
      success: boolean;
      message: string;
      data: { seller: Record<string, unknown>; listings: unknown[] };
      meta: Record<string, unknown>;
    };

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message).toBe("Seller profile loaded");
    expect(body.data.seller.id).toBe(SELLER_ID);
    expect(body.data.listings.length).toBe(1);
    expect(body.meta).toEqual({ page: 1, limit: 9, total: 1, totalPages: 1, hasNext: false });
    expect(listingLimits).toEqual([9]);
    expect(listingSorts).toEqual([{ createdAt: -1, _id: -1 }]);
  });

  it("forwards valid page, limit and sort query params", async () => {
    totalCount = 6;
    listingDocs = [rawListing()];

    const res = await fetch(
      `${baseUrl}/api/v1/sellers/${SELLER_ID}/profile?page=2&limit=2&sort=price_asc`,
    );
    const body = (await res.json()) as { meta: Record<string, unknown> };

    expect(res.status).toBe(200);
    expect(body.meta).toEqual({ page: 2, limit: 2, total: 6, totalPages: 3, hasNext: true });
    expect(listingSkips).toEqual([2]);
    expect(listingLimits).toEqual([2]);
    expect(listingSorts).toEqual([{ price: 1, _id: 1 }]);
  });

  it("returns 400 VALIDATION_ERROR for an invalid seller id", async () => {
    const res = await fetch(`${baseUrl}/api/v1/sellers/not-an-id/profile`);
    const body = (await res.json()) as {
      success: boolean;
      error?: { code: string; details?: Array<{ path: string }> };
    };

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error?.code).toBe("VALIDATION_ERROR");
    expect(findByIdCalls.length).toBe(0);
  });

  it("returns 400 VALIDATION_ERROR for invalid query params", async () => {
    for (const query of ["page=0", "page=abc", "limit=101", "limit=0", "sort=price"]) {
      const res = await fetch(
        `${baseUrl}/api/v1/sellers/${SELLER_ID}/profile?${query}`,
      );
      const body = (await res.json()) as { success: boolean; error?: { code: string } };
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(findByIdCalls.length).toBe(0);
  });

  it("returns 404 NOT_FOUND for an unavailable seller", async () => {
    userDoc = null;
    const res = await fetch(`${baseUrl}/api/v1/sellers/${SELLER_ID}/profile`);
    const body = (await res.json()) as {
      success: boolean;
      error?: { code: string };
    };

    expect(res.status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error?.code).toBe("NOT_FOUND");
  });

  it("requires no authentication cookies or bearer token", async () => {
    userDoc = approvedSeller();
    const res = await fetch(`${baseUrl}/api/v1/sellers/${SELLER_ID}/profile`, {
      headers: { accept: "application/json" },
    });
    expect(res.status).toBe(200);
  });
});
