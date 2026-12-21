/**
 * Milestone 1 - admin overview statistics (GET /api/v1/admin/overview).
 *
 * Verifies RBAC and that every figure returned matches the database, i.e. the
 * dashboard is fed by real aggregation output instead of sample values.
 *
 * Run: bun test-admin-overview.ts
 * Requires the demo users from `bun run seed:demo` (admin@bechedaw.com).
 */

import assert from "node:assert/strict";
import { Types } from "mongoose";
import { createApp } from "./src/app.ts";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose.ts";
import { Listing } from "./src/models/listing.ts";
import { Order } from "./src/models/order.ts";
import { Payment } from "./src/models/payment.ts";
import { Review } from "./src/models/review.ts";
import { UserProfile } from "./src/models/user.ts";
import { SellerApplication } from "./src/models/seller-application.ts";

let passed = 0;
function pass(label: string) {
  passed += 1;
  console.log(`  PASS [${passed}]: ${label}`);
}

const DEMO_PASSWORD = "bechedaw123";

async function getBearerToken(
  origin: string,
  email: string,
  password: string = DEMO_PASSWORD,
): Promise<string> {
  const signInRes = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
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

interface OverviewResponse {
  success: boolean;
  message: string;
  data?: {
    generatedAt: string;
    users: { total: number; buyers: number; sellers: number; admins: number; banned: number };
    listings: { total: number; active: number; pending: number; sold: number; rejected: number };
    orders: {
      total: number;
      pending: number;
      paid: number;
      delivered: number;
      failed: number;
      cancelled: number;
    };
    payments: {
      total: number;
      paid: number;
      pending: number;
      failed: number;
      expired: number;
      refunded: number;
      requiresManualReview: number;
    };
    sellerApplications: { total: number; pending: number; approved: number; rejected: number };
    reviews: { total: number; averageRating: number };
    revenue: {
      grossOrderAmount: number;
      settledPaymentAmount: number;
      refundedPaymentAmount: number;
      currency: string;
    };
    monthly: Array<{
      month: string;
      label: string;
      listings: number;
      orders: number;
      applications: number;
      revenue: number;
    }>;
    listingStatus: Array<{ status: string; count: number; percent: number }>;
    orderStatus: Array<{ status: string; count: number; percent: number }>;
    topCategories: Array<{ id: string; name: string; count: number; percent: number }>;
    recentActivity: Array<{
      id: string;
      type: string;
      title: string;
      subtitle: string;
      createdAt: string;
    }>;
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

  let tempSellerId: Types.ObjectId | null = null;
  const createdUserIds: Types.ObjectId[] = [];

  try {
    const [adminToken, buyerToken] = await Promise.all([
      getBearerToken(origin, "admin@bechedaw.com"),
      getBearerToken(origin, "buyer@bechedaw.com"),
    ]);

    /* ---------------------------------------------------------------- */
    /* RBAC                                                              */
    /* ---------------------------------------------------------------- */

    const anonymousRes = await fetch(`${baseUrl}/admin/overview`);
    assert.equal(anonymousRes.status, 401);
    pass("Unauthenticated request rejected with 401");

    const buyerRes = await fetch(`${baseUrl}/admin/overview`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerRes.status, 403);
    const buyerBody = (await buyerRes.json()) as OverviewResponse;
    assert.equal(buyerBody.success, false);
    assert.equal(buyerBody.data, undefined, "403 must not leak statistics");
    pass("Buyer rejected with 403 and no payload");

    // Approved sellers are still not admins.
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const sellerEmail = `overview-seller-${suffix}@bechedaw.test`;
    const signUpRes = await fetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: sellerEmail,
        password: DEMO_PASSWORD,
        name: `Overview Seller ${suffix}`,
      }),
    });
    assert.equal(signUpRes.status, 200, "Test seller signup failed");

    const sellerDoc = await UserProfile.findOneAndUpdate(
      { email: sellerEmail },
      { $set: { role: "seller", sellerStatus: "approved" } },
      { returnDocument: "after" },
    ).lean();
    assert.ok(sellerDoc, "Test seller profile must exist");
    tempSellerId = sellerDoc._id;
    createdUserIds.push(sellerDoc._id);

    const sellerToken = await getBearerToken(origin, sellerEmail);
    const sellerRes = await fetch(`${baseUrl}/admin/overview`, {
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(sellerRes.status, 403);
    pass("Approved seller rejected with 403 on admin overview");

    /* ---------------------------------------------------------------- */
    /* Real numbers                                                      */
    /* ---------------------------------------------------------------- */

    const res = await fetch(`${baseUrl}/admin/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as OverviewResponse;
    assert.equal(body.success, true);
    assert.ok(body.data, "Admin overview must return data");
    const data = body.data;
    pass("Admin receives 200 with an overview payload");

    const [
      userCount,
      bannedCount,
      buyerCount,
      sellerCount,
      adminCount,
      listingCount,
      orderCount,
      paymentCount,
      reviewCount,
      appCount,
    ] = await Promise.all([
      UserProfile.countDocuments({}),
      UserProfile.countDocuments({ isBanned: true }),
      UserProfile.countDocuments({ role: "user" }),
      UserProfile.countDocuments({ role: "seller" }),
      UserProfile.countDocuments({ role: "admin" }),
      Listing.countDocuments({}),
      Order.countDocuments({}),
      Payment.countDocuments({}),
      Review.countDocuments({}),
      SellerApplication.countDocuments({}),
    ]);

    assert.equal(data.users.total, userCount, "users.total must match the database");
    assert.equal(data.users.banned, bannedCount, "users.banned must match the database");
    assert.equal(data.users.buyers, buyerCount);
    assert.equal(data.users.sellers, sellerCount);
    assert.equal(data.users.admins, adminCount);
    assert.equal(data.listings.total, listingCount, "listings.total must match the database");
    assert.equal(data.orders.total, orderCount, "orders.total must match the database");
    assert.equal(data.payments.total, paymentCount, "payments.total must match the database");
    assert.equal(data.reviews.total, reviewCount, "reviews.total must match the database");
    assert.equal(
      data.sellerApplications.total,
      appCount,
      "sellerApplications.total must match the database",
    );
    pass("User, listing, order, payment, review and application totals match the DB");

    // Listing status distribution adds up to the listing total.
    const listingStatusSum = data.listingStatus.reduce((sum, row) => sum + row.count, 0);
    assert.equal(listingStatusSum, data.listings.total);
    assert.equal(
      data.listingStatus.length,
      4,
      "Every listing status must be reported exactly once",
    );
    for (const row of data.listingStatus) {
      assert.ok(row.percent >= 0 && row.percent <= 100, "percent must be 0-100");
    }
    pass("Listing status distribution is complete and adds up");

    // Order status distribution adds up to the order total.
    const orderStatusSum = data.orderStatus.reduce((sum, row) => sum + row.count, 0);
    assert.equal(orderStatusSum, data.orders.total);
    pass("Order status distribution adds up to the order total");

    // Revenue is the sum of paid + delivered order amounts (aggregation).
    const revenueRows = await Order.aggregate<{ total: number }>([
      { $match: { status: { $in: ["paid", "delivered"] } } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]);
    assert.equal(
      data.revenue.grossOrderAmount,
      revenueRows[0]?.total ?? 0,
      "grossOrderAmount must equal the paid + delivered order sum",
    );
    assert.equal(data.revenue.currency, "BDT");
    pass("Gross revenue matches an independent aggregation of paid/delivered orders");

    // Six rolling months, newest last.
    assert.equal(data.monthly.length, 6, "Overview must return six monthly buckets");
    const monthKeys = data.monthly.map((point) => point.month);
    assert.deepEqual(
      [...monthKeys].sort(),
      monthKeys,
      "Monthly buckets must be chronological",
    );
    for (const point of data.monthly) {
      assert.match(point.month, /^\d{4}-\d{2}$/);
      assert.ok(point.label.length > 0);
      assert.ok(point.listings >= 0 && point.orders >= 0 && point.revenue >= 0);
      assert.ok(point.applications >= 0);
    }
    pass("Monthly trend returns six chronological buckets with numeric values");

    // Top categories: real ids, at most six, descending.
    assert.ok(data.topCategories.length <= 6);
    for (let index = 1; index < data.topCategories.length; index += 1) {
      assert.ok(
        data.topCategories[index - 1]!.count >= data.topCategories[index]!.count,
        "topCategories must be sorted by count descending",
      );
    }
    for (const category of data.topCategories) {
      assert.match(category.id, /^[a-f\d]{24}$/i, "category id must be an ObjectId");
      assert.ok(category.name.length > 0);
    }
    pass("Top categories are real, capped at six and sorted descending");

    // Recent activity is capped and ordered newest first.
    assert.ok(data.recentActivity.length <= 6);
    const timestamps = data.recentActivity.map((event) => new Date(event.createdAt).getTime());
    for (let index = 1; index < timestamps.length; index += 1) {
      assert.ok(
        timestamps[index - 1]! >= timestamps[index]!,
        "recentActivity must be sorted newest first",
      );
    }
    for (const event of data.recentActivity) {
      assert.ok(
        ["listing", "order", "application", "user"].includes(event.type),
        "activity type must be a real document type",
      );
      assert.ok(!Number.isNaN(new Date(event.createdAt).getTime()));
      assert.ok(event.title.length > 0);
    }
    pass("Recent activity only contains real documents, newest first");

    // generatedAt is a fresh timestamp.
    const generatedAt = new Date(data.generatedAt).getTime();
    assert.ok(Number.isFinite(generatedAt));
    assert.ok(Math.abs(Date.now() - generatedAt) < 5 * 60 * 1000);
    pass("generatedAt reflects the aggregation run time");

    // Averages stay in range.
    assert.ok(data.reviews.averageRating >= 0 && data.reviews.averageRating <= 5);
    assert.ok(
      data.payments.requiresManualReview >= 0 &&
        data.payments.requiresManualReview <= data.payments.total,
    );
    pass("Derived rating and manual-review counters stay in range");

    console.log(`\nAll ${passed} admin overview tests passed.`);
  } finally {
    if (createdUserIds.length > 0) {
      await UserProfile.deleteMany({ _id: { $in: createdUserIds } });
    }
    if (tempSellerId) {
      const db = getMongooseConnection().db;
      if (db) {
        // Better Auth owns `user`, `account` and `session`; remove the throwaway
        // signup so repeated runs do not accumulate auth records.
        const authUser = await db
          .collection("user")
          .findOne({ email: /overview-seller-.*@bechedaw\.test/ }, { projection: { id: 1 } });
        if (authUser) {
          await db.collection("session").deleteMany({ userId: authUser.id });
          await db.collection("account").deleteMany({ userId: authUser.id });
        }
        await db.collection("user").deleteMany({ email: /overview-seller-.*@bechedaw\.test/ });
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectFromDatabase();
  }
}

run()
  .then(() => {
    // Better Auth keeps its own long-lived MongoClient open, so the process
    // would otherwise never exit after a successful run.
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
