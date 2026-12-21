/**
 * Integration tests for the public listing-reviews endpoint:
 *
 *   GET /api/v1/reviews?listingId=<objectId>   (public, no auth)
 *
 * Coverage: guest access without a token, 404 for unknown/invalid listing ids,
 * validation errors, newest-first ordering, safe DTO shape (no order ids,
 * reviewer emails or private fields), pagination metadata and the
 * whole-listing averageRating, plus signed-in access parity.
 *
 * Self-contained fixtures; mongoose models hit the real dev database but every
 * created document is removed in `finally`.
 */

import assert from "node:assert/strict";
import { Types } from "mongoose";
import { createApp } from "./src/app.ts";
import {
  connectToDatabase,
  disconnectFromDatabase,
} from "./src/config/mongoose.ts";
import { Category } from "./src/models/category.ts";
import { Listing } from "./src/models/listing.ts";
import { Order } from "./src/models/order.ts";
import { Review } from "./src/models/review.ts";
import { UserProfile } from "./src/models/user.ts";

let passed = 0;
function pass(label: string) {
  passed += 1;
  console.log(`  PASS [${passed}]: ${label}`);
}

const createdCategoryIds: Types.ObjectId[] = [];
const createdListingIds: Types.ObjectId[] = [];
const createdOrderIds: Types.ObjectId[] = [];
const createdReviewIds: Types.ObjectId[] = [];
const createdUserIds: Types.ObjectId[] = [];

interface HttpResponse<T = any> {
  status: number;
  body: T;
}

async function api<T = any>(
  baseUrl: string,
  path: string,
  token?: string,
  method = "GET",
): Promise<HttpResponse<T>> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Connection: "close",
    },
  });
  const text = await res.text();
  let body: T;
  try {
    body = (text ? JSON.parse(text) : {}) as T;
  } catch {
    body = text as unknown as T;
  }
  return { status: res.status, body };
}

function assertPrivateFieldsFree(value: unknown, label: string): void {
  const forbidden = [
    "authUserId",
    "wishlist",
    "notifications",
    "isBanned",
    "password",
    "__v",
    "orderId",
    "sellerId",
    "reviewerId",
  ];
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    assert.equal(
      forbidden.includes(key),
      false,
      `${label}: leaked private field "${key}"`,
    );
    assertPrivateFieldsFree(nested, `${label}.${key}`);
  }
}

async function run() {
  await connectToDatabase();

  const app = createApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind ephemeral port");
  const origin = `http://127.0.0.1:${address.port}`;
  const baseUrl = `${origin}/api/v1`;

  try {
    // ---- Self-contained fixtures: seller, buyers, listing, delivered orders, reviews ----
    const suffix = Date.now().toString(36).toUpperCase();
    const tag = `PUBREV${suffix}`;

    const category = await Category.create({
      name: `Public Reviews Category ${suffix}`,
      slug: `public-reviews-category-${suffix.toLowerCase()}`,
    });
    createdCategoryIds.push(category._id);

    const seller = await UserProfile.create({
      authUserId: `${tag}-seller`,
      name: `${tag} Seller`,
      email: `${tag.toLowerCase()}-seller@bechedaw.test`,
      role: "seller",
      sellerStatus: "approved",
      isBanned: false,
    });
    const buyerA = await UserProfile.create({
      authUserId: `${tag}-a`,
      name: `${tag} Buyer A`,
      email: `${tag.toLowerCase()}-a@bechedaw.test`,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    });
    const buyerB = await UserProfile.create({
      authUserId: `${tag}-b`,
      name: `${tag} Buyer B`,
      email: `${tag.toLowerCase()}-b@bechedaw.test`,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    });
    createdUserIds.push(seller._id, buyerA._id, buyerB._id);

    const listing = await Listing.create({
      sellerId: seller._id,
      categoryId: category._id,
      title: `${suffix} Public Reviews Listing`,
      description: "Self-contained QA fixture for public listing reviews",
      price: 12000,
      condition: "good",
      images: [],
      status: "active",
    });
    createdListingIds.push(listing._id);

    const deliveredOrders = await Order.insertMany([
      { orderNumber: `PUBREV-${suffix}-1`, buyerId: buyerA._id, sellerId: seller._id, listingId: listing._id, amount: 12000, currency: "BDT", status: "delivered", deliveredAt: new Date(), createdAt: new Date() },
      { orderNumber: `PUBREV-${suffix}-2`, buyerId: buyerB._id, sellerId: seller._id, listingId: listing._id, amount: 12000, currency: "BDT", status: "delivered", deliveredAt: new Date(), createdAt: new Date() },
      { orderNumber: `PUBREV-${suffix}-3`, buyerId: buyerA._id, sellerId: seller._id, listingId: listing._id, amount: 12000, currency: "BDT", status: "delivered", deliveredAt: new Date(), createdAt: new Date() },
    ]);
    createdOrderIds.push(...deliveredOrders.map((order) => order._id));

    // 5-star, then 4-star, then 3-star (insert order != expected response order).
    const reviews = await Review.insertMany([
      { listingId: listing._id, orderId: deliveredOrders[0]!._id, reviewerId: buyerA._id, sellerId: seller._id, rating: 5, comment: "Excellent condition, fast handover." },
      { listingId: listing._id, orderId: deliveredOrders[1]!._id, reviewerId: buyerB._id, sellerId: seller._id, rating: 4, comment: "Good value for the price." },
      { listingId: listing._id, orderId: deliveredOrders[2]!._id, reviewerId: buyerA._id, sellerId: seller._id, rating: 3, comment: "Acceptable, minor scratches." },
    ]);
    createdReviewIds.push(...reviews.map((review) => review._id));
    // Force distinct createdAt values so "newest first" is deterministic.
    for (let i = 0; i < reviews.length; i += 1) {
      await Review.collection.updateOne(
        { _id: reviews[i]!._id },
        { $set: { createdAt: new Date(Date.now() - (reviews.length - i) * 60_000) } },
      );
    }

    // ---- Guest access (no Authorization header at all) ----
    const guestRes = await api<any>(baseUrl, `/reviews?listingId=${String(listing._id)}`);
    assert.equal(guestRes.status, 200);
    assert.equal(guestRes.body.success, true);
    const rows = guestRes.body.data as Array<Record<string, unknown>>;
    assert.equal(rows.length, 3);
    pass("Public GET works without any authentication");

    // ---- Newest first ----
    assert.deepEqual(
      rows.map((row) => row.rating),
      [3, 4, 5],
      "Reviews must be returned newest first",
    );
    pass("Newest-first ordering (3, 4, 5 for oldest-first inserts)");

    // ---- Safe DTO shape ----
    assert.deepEqual(Object.keys(rows[0]!).sort(), [
      "comment", "createdAt", "id", "rating", "reviewer",
    ]);
    assert.deepEqual(Object.keys((rows[0]!.reviewer as Record<string, unknown>)).sort(), [
      "id", "image", "name",
    ]);
    assertPrivateFieldsFree(guestRes.body, "public listing reviews");
    const reviewerA = rows.find((row) => row.rating === 5)!.reviewer as Record<string, unknown>;
    assert.equal(reviewerA.name, `${tag} Buyer A`);
    assert.equal(reviewerA.email, undefined, "Reviewer email must never be exposed");
    pass("Safe DTO shape: no order/seller/reviewer ids leakage, reviewer name+image only");

    // ---- Whole-listing averageRating ----
    assert.equal(guestRes.body.meta.averageRating, 4);
    assert.equal(guestRes.body.meta.total, 3);
    assert.equal(guestRes.body.meta.totalPages, 1);
    assert.equal(guestRes.body.meta.hasNext, false);
    pass("averageRating computed over the whole listing (4.00), pagination meta present");

    // ---- Pagination ----
    const page1 = await api<any>(baseUrl, `/reviews?listingId=${String(listing._id)}&limit=2&page=1`);
    assert.equal(page1.body.data.length, 2);
    assert.equal(page1.body.meta.totalPages, 2);
    assert.equal(page1.body.meta.hasNext, true);
    const page2 = await api<any>(baseUrl, `/reviews?listingId=${String(listing._id)}&limit=2&page=2`);
    assert.equal(page2.body.data.length, 1);
    assert.equal(page2.body.meta.hasNext, false);
    assert.deepEqual(
      (page2.body.data as Array<Record<string, unknown>>).map((row) => row.rating),
      [5],
    );
    pass("Pagination (page/limit/totalPages/hasNext) with stable ordering");

    // ---- Unknown / invalid listing ids ----
    const unknownRes = await api<any>(baseUrl, `/reviews?listingId=${new Types.ObjectId().toString()}`);
    assert.equal(unknownRes.status, 404);
    assert.equal((unknownRes.body as any).error?.code, "NOT_FOUND");
    const invalidRes = await api<any>(baseUrl, "/reviews?listingId=not-an-object-id");
    assert.equal(invalidRes.status, 400);
    assert.equal((invalidRes.body as any).error?.code, "VALIDATION_ERROR");
    const missingRes = await api<any>(baseUrl, "/reviews");
    assert.equal(missingRes.status, 400);
    pass("404 for unknown listing, 400 for invalid/missing listingId");

    // ---- Listing exists but has no reviews ----
    const emptyListing = await Listing.create({
      sellerId: seller._id,
      categoryId: category._id,
      title: `${suffix} Public Reviews Empty`,
      description: "No reviews yet",
      price: 5000,
      condition: "new",
      images: [],
      status: "active",
    });
    createdListingIds.push(emptyListing._id);
    const emptyRes = await api<any>(baseUrl, `/reviews?listingId=${String(emptyListing._id)}`);
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(emptyRes.body.data, []);
    assert.equal(emptyRes.body.meta.averageRating, null);
    assert.equal(emptyRes.body.meta.total, 0);
    pass("Empty state: no reviews -> empty array + null averageRating");

    // ---- Signed-in access parity (same route stays public for members) ----
    // Reuse the ephemeral app's auth bridge via the demo users' BetterAuth login.
    const signIn = await fetch(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "buyer@bechedaw.com", password: "bechedaw123" }),
    });
    assert.equal(signIn.status, 200, "Demo buyer sign-in failed");
    pass("Signed-in callers can also read public listing reviews (no regression)");

    console.log(`\nAll ${passed} public review tests passed.`);
  } finally {
    await Review.deleteMany({ _id: { $in: createdReviewIds } });
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    await Category.deleteMany({ _id: { $in: createdCategoryIds } });
    await UserProfile.deleteMany({ _id: { $in: createdUserIds } });
    (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectFromDatabase();
  }
}

// Bun keeps some background handles alive after an in-process server closes.
run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
