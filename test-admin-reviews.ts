/**
 * Milestone 2 - admin review moderation (GET/DELETE /api/v1/admin/reviews).
 *
 * Covers RBAC, the joined moderation list (reviewer/seller/listing/order),
 * rating filters, search, sorting, pagination, counts, the mandatory
 * moderation reason, the notifications written to the seller and reviewer,
 * and the documented consequence that removing a review makes the delivered
 * order eligible for another review (unique orderId index).
 *
 * Run: bun test-admin-reviews.ts
 * Requires the demo users from `bun run seed:demo`.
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

const DEMO_PASSWORD = "bechedaw123";

async function getBearerToken(origin: string, email: string): Promise<string> {
  const signInRes = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: DEMO_PASSWORD }),
  });
  assert.equal(signInRes.status, 200, `Sign-in failed for ${email}`);

  const setCookie = signInRes.headers.get("set-cookie") ?? "";
  const cookieHeader = setCookie
    .split(/,(?=\s*[^;]+=)/)
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");

  const tokenRes = await fetch(`${origin}/api/auth/token`, {
    method: "GET",
    headers: { cookie: cookieHeader, accept: "application/json" },
  });
  assert.equal(tokenRes.status, 200, `Token exchange failed for ${email}`);
  const tokenJson = (await tokenRes.json()) as { token?: string };
  assert.ok(tokenJson.token, `Missing JWT for ${email}`);
  return tokenJson.token;
}

interface ReviewRow {
  id: string;
  rating: number;
  comment: string;
  createdAt: string;
  reviewer: { id: string; name: string; email: string } | null;
  seller: { id: string; name: string } | null;
  listing: { id: string; title: string; image: string | null } | null;
  order: { id: string; orderNumber: string; status: string } | null;
}

interface ReviewListBody {
  success: boolean;
  data: ReviewRow[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: {
      total: number;
      rating1: number;
      rating2: number;
      rating3: number;
      rating4: number;
      rating5: number;
    };
  };
}

async function run() {
  await connectToDatabase();

  const app = createApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind ephemeral port");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  const baseUrl = `${origin}/api/v1`;

  const createdListingIds: Types.ObjectId[] = [];
  const createdOrderIds: Types.ObjectId[] = [];
  const createdUserIds: Types.ObjectId[] = [];
  const createdEmails: string[] = [];
  let approvedSellerId: Types.ObjectId | null = null;

  try {
    const [adminToken, buyerToken] = await Promise.all([
      getBearerToken(origin, "admin@bechedaw.com"),
      getBearerToken(origin, "buyer@bechedaw.com"),
    ]);

    // Resolve the demo buyer's marketplace profile.
    const meRes = await fetch(`${baseUrl}/me`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    const me = (await meRes.json()) as { data: { user: { id: string } } };
    const buyerId = new Types.ObjectId(me.data.user.id);

    // An approved seller with one listing.
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const sellerEmail = `review-seller-${suffix}@bechedaw.test`;
    const signUp = await fetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: sellerEmail,
        password: DEMO_PASSWORD,
        name: `Review Seller ${suffix}`,
      }),
    });
    assert.equal(signUp.status, 200, "Test seller signup failed");
    const sellerDoc = await UserProfile.findOneAndUpdate(
      { email: sellerEmail },
      { $set: { role: "seller", sellerStatus: "approved" } },
      { returnDocument: "after" },
    ).lean();
    assert.ok(sellerDoc, "Test seller profile missing");
    createdUserIds.push(sellerDoc._id);
    createdEmails.push(sellerEmail);
    approvedSellerId = sellerDoc._id;
    const sellerProfileId = String(sellerDoc._id);

    const category = await Category.findOne({}).select("_id").lean();
    assert.ok(category, "A seeded category must exist");

    const listing = await Listing.create({
      sellerId: sellerDoc._id,
      categoryId: category._id,
      title: `Moderated review listing ${suffix}`,
      description: "Listing used by the admin review moderation test.",
      price: 5000,
      condition: "good",
      images: ["https://example.com/review-test.jpg"],
    });
    createdListingIds.push(listing._id);

    // Two delivered orders for the demo buyer so two reviews exist.
    const orderA = await Order.create({
      orderNumber: `ORD-RTEST-A-${suffix}`,
      buyerId,
      sellerId: sellerDoc._id,
      listingId: listing._id,
      amount: 5000,
      currency: "BDT",
      status: "delivered",
      deliveredAt: new Date(),
    });
    createdOrderIds.push(orderA._id);

    const orderB = await Order.create({
      orderNumber: `ORD-RTEST-B-${suffix}`,
      buyerId,
      sellerId: sellerDoc._id,
      listingId: listing._id,
      amount: 5000,
      currency: "BDT",
      status: "delivered",
      deliveredAt: new Date(),
    });
    createdOrderIds.push(orderB._id);

    /* ---------------------------------------------------------------- */
    /* Buyer creates reviews through the public API (eligibility rules)   */
    /* ---------------------------------------------------------------- */

    async function createReview(orderId: Types.ObjectId, rating: number, comment: string) {
      const res = await fetch(`${baseUrl}/reviews`, {
        method: "POST",
        headers: { Authorization: `Bearer ${buyerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: orderId.toString(), rating, comment }),
      });
      return res;
    }

    const reviewARes = await createReview(orderA._id, 5, "Excellent seller, fast delivery.");
    assert.equal(reviewARes.status, 201);
    const reviewBRes = await createReview(orderB._id, 2, "Packaging was damaged on arrival.");
    assert.equal(reviewBRes.status, 201);
    pass("Buyer created two reviews for delivered orders (5-star and 2-star)");

    /* ---------------------------------------------------------------- */
    /* RBAC                                                              */
    /* ---------------------------------------------------------------- */

    const anon = await fetch(`${baseUrl}/admin/reviews`);
    assert.equal(anon.status, 401);
    pass("Unauthenticated request rejected with 401");

    const buyerList = await fetch(`${baseUrl}/admin/reviews`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerList.status, 403);

    const buyerDelete = await fetch(`${baseUrl}/admin/reviews/${new Types.ObjectId()}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${buyerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Buyers must not moderate" }),
    });
    assert.equal(buyerDelete.status, 403);
    pass("Buyer rejected with 403 on list and moderation delete");

    /* ---------------------------------------------------------------- */
    /* Joined list                                                       */
    /* ---------------------------------------------------------------- */

    const searchTitle = encodeURIComponent(`Moderated review listing ${suffix}`);
    const listRes = await fetch(`${baseUrl}/admin/reviews?search=${searchTitle}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()) as ReviewListBody;
    assert.equal(list.success, true);
    assert.equal(list.data.length, 2, "Both test reviews must appear");

    const fiveStar = list.data.find((row) => row.rating === 5);
    assert.ok(fiveStar, "The 5-star review must be present");
    assert.equal(fiveStar.reviewer?.email, "buyer@bechedaw.com");
    assert.equal(fiveStar.seller?.name, `Review Seller ${suffix}`);
    assert.ok(fiveStar.listing?.title.includes(suffix));
    assert.equal(fiveStar.listing?.image, "https://example.com/review-test.jpg");
    assert.match(fiveStar.order?.orderNumber ?? "", /^ORD-RTEST-[AB]/);
    assert.equal(fiveStar.order?.status, "delivered");
    pass("List joins reviewer, seller, listing and order context");

    assert.equal(list.meta.counts.rating5, 1);
    assert.equal(list.meta.counts.rating2, 1);
    pass("Rating counts computed server-side");

    /* ---------------------------------------------------------------- */
    /* Filters, search, sort, pagination                                 */
    /* ---------------------------------------------------------------- */

    const ratingRes = await fetch(`${baseUrl}/admin/reviews?rating=2&search=${searchTitle}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const ratingList = (await ratingRes.json()) as ReviewListBody;
    assert.equal(ratingList.data.length, 1);
    assert.ok(ratingList.data[0], "rating filter returned a row");
    assert.equal(ratingList.data[0].rating, 2);
    pass("Rating filter returns only matching reviews");

    const orderSearch = encodeURIComponent(`ORD-RTEST-B-${suffix}`);
    const orderSearchRes = await fetch(`${baseUrl}/admin/reviews?search=${orderSearch}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const orderSearchList = (await orderSearchRes.json()) as ReviewListBody;
    assert.equal(orderSearchList.data.length, 1);
    assert.ok(orderSearchList.data[0], "order search returned a row");
    assert.equal(orderSearchList.data[0].order?.orderNumber, `ORD-RTEST-B-${suffix}`);
    pass("Search matches the order number");

    const sortedRes = await fetch(`${baseUrl}/admin/reviews?sort=rating_asc&search=${searchTitle}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const sorted = (await sortedRes.json()) as ReviewListBody;
    assert.deepEqual(
      sorted.data.map((row) => row.rating),
      [2, 5],
    );
    pass("Sorting by rating works");

    const pageRes = await fetch(`${baseUrl}/admin/reviews?search=${searchTitle}&page=1&limit=1`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const page = (await pageRes.json()) as ReviewListBody;
    assert.equal(page.data.length, 1);
    assert.equal(page.meta.totalPages, 2);
    assert.equal(page.meta.hasNext, true);
    pass("Pagination enforces the limit");

    const invalidRating = await fetch(`${baseUrl}/admin/reviews?rating=9`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(invalidRating.status, 400);
    pass("Out-of-range rating filter rejected with 400");

    /* ---------------------------------------------------------------- */
    /* Moderation                                                        */
    /* ---------------------------------------------------------------- */

    const missingReason = await fetch(`${baseUrl}/admin/reviews/${fiveStar.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingReason.status, 400);

    const shortReason = await fetch(`${baseUrl}/admin/reviews/${fiveStar.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "no" }),
    });
    assert.equal(shortReason.status, 400);

    const unknownField = await fetch(`${baseUrl}/admin/reviews/${fiveStar.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Abusive language towards buyers", moderatorId: "x" }),
    });
    assert.equal(unknownField.status, 400);
    pass("Moderation requires a 3-500 char reason and rejects unknown fields");

    const stillThere = await Review.findById(fiveStar.id).lean();
    assert.ok(stillThere, "Refused moderation must not delete the review");

    const reason = `Abusive language towards buyers (${suffix})`;
    // Clear any review_moderated notifications left by prior runs so this
    // test is idempotent against the persistent demo buyer/seller profiles.
    await UserProfile.updateMany(
      { _id: { $in: [sellerDoc._id, buyerId] } },
      { $pull: { notifications: { type: "review_moderated" } } },
    );

    const deleteRes = await fetch(`${baseUrl}/admin/reviews/${fiveStar.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    assert.equal(deleteRes.status, 200);
    const deleted = (await deleteRes.json()) as {
      data: { id: string; orderId: string; notified: { seller: boolean; reviewer: boolean } };
    };
    assert.equal(deleted.data.id, fiveStar.id);
    assert.equal(deleted.data.notified.seller, true);
    assert.equal(deleted.data.notified.reviewer, true);
    pass("Admin removes the review with a reason");

    const goneReview = await Review.findById(fiveStar.id).lean();
    assert.equal(goneReview, null);

    // Notifications were appended to the seller and the reviewer.
    const sellerAfter = await UserProfile.findById(sellerDoc._id).lean();
    const sellerNotes = (sellerAfter?.notifications ?? []).filter(
      (n) => n.type === "review_moderated",
    );
    assert.equal(sellerNotes.length, 1, "Seller must receive exactly one moderation notice");
    assert.ok(sellerNotes[0]?.body.includes(reason));
    assert.equal(sellerNotes[0]?.isRead, false);

    const buyerAfter = await UserProfile.findById(buyerId).lean();
    const buyerNotes = (buyerAfter?.notifications ?? []).filter(
      (n) => n.type === "review_moderated",
    );
    assert.equal(buyerNotes.length, 1, "Reviewer must receive exactly one moderation notice");
    assert.ok(buyerNotes[0]?.body.includes(reason));
    pass("Reason persisted as notifications for both the seller and the reviewer");

    // The moderation DTO list must not leak notification contents.
    const leakRes = await fetch(`${baseUrl}/admin/reviews?search=${searchTitle}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const leakList = (await leakRes.json()) as ReviewListBody;
    const leakText = JSON.stringify(leakList);
    assert.ok(!leakText.includes(reason), "Admin list must not embed notification contents");
    assert.ok(!leakText.includes("authUserId"));
    assert.ok(!leakText.includes("wishlist"));
    pass("List DTO never exposes notifications or private user fields");

    const repeatDelete = await fetch(`${baseUrl}/admin/reviews/${fiveStar.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    assert.equal(repeatDelete.status, 404);
    pass("Deleting the same review again returns 404");

    /* ---------------------------------------------------------------- */
    /* Re-review eligibility + owner-delete regression                   */
    /* ---------------------------------------------------------------- */

    const reReview = await createReview(orderA._id, 4, "Re-review after moderation removal.");
    assert.equal(reReview.status, 201, "Delivered order becomes reviewable again");
    pass("Removed review frees the delivered order for a new review (documented)");

    const ownerDelete = await fetch(`${baseUrl}/reviews/${(await reReview.json() as { data: { id: string } }).data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(ownerDelete.status, 200);
    pass("Buyer owner-delete route still works (regression)");

    console.log(`\nAll ${passed} admin review tests passed.`);
  } finally {
    await Review.deleteMany({ orderId: { $in: createdOrderIds } });
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    if (createdUserIds.length > 0) {
      await UserProfile.deleteMany({ _id: { $in: createdUserIds } });
    }
    const { getMongooseConnection } = await import("./src/config/mongoose.ts");
    const db = getMongooseConnection().db;
    if (db) {
      for (const email of createdEmails) {
        const authUser = await db.collection("user").findOne({ email }, { projection: { id: 1 } });
        if (authUser) {
          await db.collection("session").deleteMany({ userId: authUser.id });
          await db.collection("account").deleteMany({ userId: authUser.id });
        }
        await db.collection("user").deleteMany({ email });
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectFromDatabase();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
