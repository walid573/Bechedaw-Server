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
import { Payment } from "./src/models/payment.ts";
import { UserProfile } from "./src/models/user.ts";

let passed = 0;
function pass(label: string) {
  passed += 1;
  console.log(`  PASS [${passed}]: ${label}`);
}

const createdCategoryIds: Types.ObjectId[] = [];
const createdListingIds: Types.ObjectId[] = [];
const createdOrderIds: Types.ObjectId[] = [];
const createdPaymentIds: Types.ObjectId[] = [];
const createdUserIds: Types.ObjectId[] = [];

async function getBearerToken(origin: string, email: string, password: string): Promise<string> {
  const signInRes = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(signInRes.status, 200, `Sign-in failed for ${email}`);
  const setCookie = signInRes.headers.get("set-cookie") ?? "";
  const cookieHeader = setCookie
    .split(/,(?=\s*[^;]+=)/)
    .map((c) => c.split(";")[0]?.trim())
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

interface HttpResponse<T = any> {
  status: number;
  body: T;
}

async function api<T = any>(
  baseUrl: string,
  path: string,
  token?: string,
): Promise<HttpResponse<T>> {
  const res = await fetch(`${baseUrl}${path}`, {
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
    "processedEventIds",
    "lastEventId",
    "providerSessionId",
    "providerPaymentIntentId",
  ];
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    assert.equal(forbidden.includes(key), false, `${label}: leaked private field "${key}"`);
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
    const [adminToken, buyerToken, sellerToken] = await Promise.all([
      getBearerToken(origin, "admin@bechedaw.com", "bechedaw123"),
      getBearerToken(origin, "buyer@bechedaw.com", "bechedaw123"),
      getBearerToken(origin, "seller@bechedaw.com", "bechedaw123"),
    ]);

    // ---- Self-contained fixtures (no dependency on demo/production orders) ----
    const suffix = Date.now().toString(36).toUpperCase();
    const buyerTag = `QAORD${suffix}`;
    const sellerTag = `QASEL${suffix}`;

    const category = await Category.create({
      name: `QA Category ${suffix}`,
      slug: `qa-category-${suffix.toLowerCase()}`,
    });
    createdCategoryIds.push(category._id);

    const buyerA = await UserProfile.create({
      authUserId: `${buyerTag}-a`,
      name: `${buyerTag} Buyer A`,
      email: `${buyerTag.toLowerCase()}-a@bechedaw.test`,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    });
    const buyerB = await UserProfile.create({
      authUserId: `${buyerTag}-b`,
      name: `${buyerTag} Buyer B`,
      email: `${buyerTag.toLowerCase()}-b@bechedaw.test`,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    });
    const sellerA = await UserProfile.create({
      authUserId: `${sellerTag}-a`,
      name: `${sellerTag} Seller A`,
      email: `${sellerTag.toLowerCase()}-a@bechedaw.test`,
      role: "seller",
      sellerStatus: "approved",
      isBanned: false,
    });
    const sellerB = await UserProfile.create({
      authUserId: `${sellerTag}-b`,
      name: `${sellerTag} Seller B`,
      email: `${sellerTag.toLowerCase()}-b@bechedaw.test`,
      role: "seller",
      sellerStatus: "approved",
      isBanned: false,
    });
    createdUserIds.push(buyerA._id, buyerB._id, sellerA._id, sellerB._id);

    const listingA = await Listing.create({
      sellerId: sellerA._id,
      categoryId: category._id,
      title: `${suffix} QA Listing A`,
      description: "Self-contained QA fixture listing A",
      price: 45000,
      condition: "like_new",
      images: ["/listing-phone.jpg"],
      status: "active",
    });
    const listingB = await Listing.create({
      sellerId: sellerB._id,
      categoryId: category._id,
      title: `${suffix} QA Listing B`,
      description: "Self-contained QA fixture listing B",
      price: 18500,
      condition: "good",
      images: [],
      status: "active",
    });
    createdListingIds.push(listingA._id, listingB._id);

    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const uniqueOrderNumber = (n: number) => `ORD-${suffix}${n}`;

    const orders = await Order.insertMany([
      { orderNumber: uniqueOrderNumber(1), buyerId: buyerA._id, sellerId: sellerA._id, listingId: listingA._id, amount: 45000, currency: "BDT", status: "pending", createdAt: daysAgo(1) },
      { orderNumber: uniqueOrderNumber(2), buyerId: buyerB._id, sellerId: sellerB._id, listingId: listingB._id, amount: 18500, currency: "BDT", status: "paid", createdAt: daysAgo(2) },
      { orderNumber: uniqueOrderNumber(3), buyerId: buyerA._id, sellerId: sellerB._id, listingId: listingA._id, amount: 45000, currency: "BDT", status: "delivered", createdAt: daysAgo(3) },
      { orderNumber: uniqueOrderNumber(4), buyerId: buyerB._id, sellerId: sellerA._id, listingId: listingB._id, amount: 18500, currency: "BDT", status: "failed", createdAt: daysAgo(4) },
      { orderNumber: uniqueOrderNumber(5), buyerId: buyerA._id, sellerId: sellerA._id, listingId: listingA._id, amount: 45000, currency: "BDT", status: "cancelled", createdAt: daysAgo(5) },
      // Old order with dangling related records — exercises null-safe DTOs.
      { orderNumber: uniqueOrderNumber(6), buyerId: new Types.ObjectId(), sellerId: new Types.ObjectId(), listingId: new Types.ObjectId(), amount: 999, currency: "BDT", status: "pending", createdAt: daysAgo(200) },
    ]);
    createdOrderIds.push(...orders.map((order) => order._id));

    const payments = await Payment.insertMany([
      { orderId: orders[0]!._id, buyerId: buyerA._id, sellerId: sellerA._id, listingId: listingA._id, provider: "stripe", providerSessionId: `cs_qa_${suffix}_1`, providerPaymentIntentId: null, amount: 45000, currency: "BDT", status: "pending", paidAt: null, requiresManualReview: false },
      { orderId: orders[1]!._id, buyerId: buyerB._id, sellerId: sellerB._id, listingId: listingB._id, provider: "stripe", providerSessionId: `cs_qa_${suffix}_2`, providerPaymentIntentId: `pi_qa_${suffix}_2`, amount: 18500, currency: "BDT", status: "paid", paidAt: daysAgo(2), requiresManualReview: false },
      { orderId: orders[2]!._id, buyerId: buyerA._id, sellerId: sellerB._id, listingId: listingA._id, provider: "stripe", providerSessionId: `cs_qa_${suffix}_3`, providerPaymentIntentId: `pi_qa_${suffix}_3`, amount: 45000, currency: "BDT", status: "paid", paidAt: daysAgo(3), requiresManualReview: false },
    ]);
    createdPaymentIds.push(...payments.map((payment) => payment._id));

    for (let i = 0; i < 3; i += 1) {
      await Order.updateOne({ _id: orders[i]!._id }, { $set: { paymentId: payments[i]!._id } });
    }

    // ---- Authorization ----
    const unauth = await api(baseUrl, "/admin/orders");
    assert.equal(unauth.status, 401);
    pass("Unauthenticated request returns 401 UNAUTHENTICATED");

    const buyerRes = await api(baseUrl, "/admin/orders", buyerToken);
    assert.equal(buyerRes.status, 403);
    assert.equal((buyerRes.body as any).error?.code, "FORBIDDEN");
    pass("Buyer request returns 403 FORBIDDEN");

    const sellerRes = await api(baseUrl, "/admin/orders", sellerToken);
    assert.equal(sellerRes.status, 403);
    pass("Seller request returns 403 FORBIDDEN");

    const adminRes = await api<any>(baseUrl, "/admin/orders", adminToken);
    assert.equal(adminRes.status, 200);
    pass("Admin request returns 200");

    // Scope every fixture assertion with the unique suffix so the test is
    // independent of seeded or leftover orders in the shared database.
    const fixtureSearch = `search=${encodeURIComponent(suffix)}`;
    const fixtureRes = await api<any>(baseUrl, `/admin/orders?${fixtureSearch}&limit=100`, adminToken);
    assert.equal(fixtureRes.status, 200);
    const fixtureNumbers = new Set(orders.map((o) => o.orderNumber));
    const fixtureRows = (rows: any[]) => rows.filter((r) => fixtureNumbers.has(r.orderNumber));

    // ---- Validation ----
    const invalidQueries = [
      "page=0",
      "page=abc",
      "limit=0",
      "limit=101",
      "status=bogus",
      "dateRange=bogus",
      "sort=bogus",
      "search=" + "x".repeat(101),
    ];
    for (const query of invalidQueries) {
      const res = await api(baseUrl, `/admin/orders?${query}`, adminToken);
      assert.equal(res.status, 400, `Expected 400 for ${query}`);
      assert.equal((res.body as any).error?.code, "VALIDATION_ERROR");
    }
    pass("Invalid page/limit/status/dateRange/sort/search rejected with 400 VALIDATION_ERROR");

    // Unknown query params are ignored, matching existing admin router convention.
    const unknownRes = await api(baseUrl, "/admin/orders?bogus=1", adminToken);
    assert.equal(unknownRes.status, 200);
    pass("Unknown query parameter tolerated (existing project convention)");

    // ---- Response shape, DTO safety, payment summary ----
    assert.ok(Array.isArray(adminRes.body.data));
    assertPrivateFieldsFree(adminRes.body, "admin orders list");
    const allRows = fixtureRows(fixtureRes.body.data);
    assert.equal(allRows.length, 6, "All six fixture orders should be returned");
    const byNumber = (n: number) => allRows.find((r) => r.orderNumber === uniqueOrderNumber(n));
    assert.equal(byNumber(1)?.orderNumber, uniqueOrderNumber(1));
    assert.deepEqual(Object.keys(byNumber(1)!).sort(), [
      "amount", "buyer", "createdAt", "currency", "id", "listing", "orderNumber", "orderStatus", "payment", "seller",
    ]);
    assert.equal(byNumber(1)?.listing?.title, listingA.title);
    assert.equal(byNumber(1)?.listing?.price, 45000);
    assert.equal(byNumber(1)?.listing?.image, "/listing-phone.jpg");
    assert.equal(byNumber(1)?.buyer?.email, buyerA.email);
    assert.equal(byNumber(1)?.seller?.email, sellerA.email);
    const expectedPaymentId = `PAY-${String(payments[0]!._id).slice(-16).toUpperCase()}`;
    assert.equal(byNumber(1)?.payment?.paymentId, expectedPaymentId);
    assert.equal(byNumber(1)?.payment?.status, "pending");
    assert.equal(byNumber(1)?.payment?.provider, "Stripe");
    assert.equal(byNumber(1)?.payment?.transactionId, `cs_qa_${suffix}_1`);
    assert.equal(byNumber(1)?.payment?.paidAt, null);
    assert.equal(byNumber(2)?.payment?.transactionId, `pi_qa_${suffix}_2`);
    assert.ok(byNumber(2)?.payment?.paidAt);
    pass("Safe allowlisted DTO fields + derived paymentId + provider mapping");

    // ---- Payment null handling + dangling references ----
    assert.equal(byNumber(4)?.payment, null);
    assert.equal(byNumber(5)?.payment, null);
    assert.equal(byNumber(6)?.payment, null);
    assert.equal(byNumber(6)?.listing, null);
    assert.equal(byNumber(6)?.buyer, null);
    assert.equal(byNumber(6)?.seller, null);
    pass("Null payment and null-safe handling of deleted related records");

    // ---- Search ----
    const byOrderNumber = await api<any>(
      baseUrl,
      `/admin/orders?search=${encodeURIComponent(uniqueOrderNumber(2))}`,
      adminToken,
    );
    assert.equal(byOrderNumber.status, 200);
    assert.deepEqual(fixtureRows(byOrderNumber.body.data).map((r) => r.orderNumber), [uniqueOrderNumber(2)]);
    pass("Search by order number");

    for (const [label, term, expected] of [
      ["buyer name", buyerA.name, [1, 3, 5]],
      ["buyer email", buyerA.email, [1, 3, 5]],
      ["seller name", sellerB.name, [2, 3]],
      ["seller email", sellerB.email, [2, 3]],
    ] as Array<[string, string, number[]]>) {
      const res = await api<any>(baseUrl, `/admin/orders?search=${encodeURIComponent(term)}`, adminToken);
      assert.equal(res.status, 200);
      const actual = fixtureRows(res.body.data).map((r) => r.orderNumber).sort();
      const wanted = expected.map(uniqueOrderNumber).sort();
      assert.deepEqual(actual, wanted, `Search by ${label}`);
      pass(`Search by ${label}`);
    }

    const escaped = await api<any>(baseUrl, "/admin/orders?search=%5B", adminToken);
    assert.equal(escaped.status, 200);
    pass("Regex metacharacters in search are escaped (no server error)");

    // ---- Status / date / sort filters ----
    const pendingRes = await api<any>(baseUrl, `/admin/orders?${fixtureSearch}&status=pending`, adminToken);
    assert.deepEqual(
      fixtureRows(pendingRes.body.data).map((r) => r.orderNumber).sort(),
      [uniqueOrderNumber(1), uniqueOrderNumber(6)].sort(),
    );
    pass("Status filtering");

    const dateRes = await api<any>(baseUrl, `/admin/orders?${fixtureSearch}&dateRange=7d`, adminToken);
    const dateRows = fixtureRows(dateRes.body.data).map((r) => r.orderNumber);
    assert.equal(dateRows.includes(uniqueOrderNumber(6)), false);
    assert.equal(dateRows.length, 5);
    pass("Date range filtering (7d)");

    const oldestRes = await api<any>(baseUrl, `/admin/orders?${fixtureSearch}&sort=oldest`, adminToken);
    const oldestRows = fixtureRows(oldestRes.body.data);
    assert.equal(oldestRows[0]?.orderNumber, uniqueOrderNumber(6));
    const newestRes = await api<any>(baseUrl, `/admin/orders?${fixtureSearch}&sort=newest`, adminToken);
    const newestRows = fixtureRows(newestRes.body.data);
    assert.equal(newestRows[0]?.orderNumber, uniqueOrderNumber(1));
    pass("Sorting newest/oldest");

    // ---- Pagination metadata ----
    const pageRes = await api<any>(baseUrl, `/admin/orders?${fixtureSearch}&page=1&limit=2&sort=oldest`, adminToken);
    assert.equal(pageRes.status, 200);
    assert.equal(pageRes.body.meta.page, 1);
    assert.equal(pageRes.body.meta.limit, 2);
    assert.ok(pageRes.body.meta.total >= 6);
    assert.equal(pageRes.body.meta.totalPages, Math.ceil(pageRes.body.meta.total / 2));
    assert.equal(pageRes.body.meta.hasNext, true);
    assert.equal(fixtureRows(pageRes.body.data).length, 2);
    pass("Pagination metadata (page/limit/total/totalPages/hasNext)");

    // ---- KPI counts ----
    const counts = fixtureRes.body.meta.counts;
    assert.equal(counts.total, 6);
    assert.equal(counts.pending, 2);
    assert.equal(counts.paid, 1);
    assert.equal(counts.delivered, 1);
    assert.equal(counts.failed, 1);
    assert.equal(counts.cancelled, 1);
    // Counts respect status-independent search/date criteria.
    const pendingCounts = pendingRes.body.meta.counts;
    assert.equal(pendingCounts.total, 6);
    assert.equal(pendingCounts.pending, 2);
    const dateCounts = dateRes.body.meta.counts;
    assert.equal(dateCounts.total, 5);
    assert.equal(dateCounts.pending, 1);
    pass("Server-side KPI counts respect search/date filters but not status/pagination");

    console.log(`\nAll ${passed} admin order tests passed.`);
  } finally {
    await Order.deleteMany({ _id: { $in: createdOrderIds } });
    await Payment.deleteMany({ _id: { $in: createdPaymentIds } });
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    await Category.deleteMany({ _id: { $in: createdCategoryIds } });
    await UserProfile.deleteMany({ _id: { $in: createdUserIds } });
    // Bun's fetch keeps connections alive; close them so the harness can exit.
    (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectFromDatabase();
  }
}

// Bun keeps some background handles alive after an in-process server closes;
// exit explicitly once cleanup has completed.
run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
