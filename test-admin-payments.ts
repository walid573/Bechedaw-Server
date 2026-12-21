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
    "processedEventIds",
    "lastEventId",
    "providerSessionId",
    "providerPaymentIntentId",
    "failureReason",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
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

    // ---- Self-contained fixtures ----
    const suffix = Date.now().toString(36).toUpperCase();
    const buyerTag = `QAPAY${suffix}`;

    const category = await Category.create({
      name: `QA Pay Category ${suffix}`,
      slug: `qa-pay-category-${suffix.toLowerCase()}`,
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
    const seller = await UserProfile.create({
      authUserId: `${buyerTag}-seller`,
      name: `${buyerTag} Seller`,
      email: `${buyerTag.toLowerCase()}-seller@bechedaw.test`,
      role: "seller",
      sellerStatus: "approved",
      isBanned: false,
    });
    createdUserIds.push(buyerA._id, buyerB._id, seller._id);

    const listingA = await Listing.create({
      sellerId: seller._id,
      categoryId: category._id,
      title: `${suffix} QA Pay Listing A`,
      description: "Self-contained QA payment fixture listing A",
      price: 45000,
      condition: "like_new",
      images: ["/listing-phone.jpg"],
      status: "active",
    });
    const listingB = await Listing.create({
      sellerId: seller._id,
      categoryId: category._id,
      title: `${suffix} QA Pay Listing B`,
      description: "Self-contained QA payment fixture listing B",
      price: 18500,
      condition: "good",
      images: [],
      status: "active",
    });
    createdListingIds.push(listingA._id, listingB._id);

    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const orderNumber = (n: number) => `PAYORD-${suffix}-${n}`;

    // Order 6 is dangling: no real buyer/listing behind the payment.
    const orders = await Order.insertMany([
      { orderNumber: orderNumber(1), buyerId: buyerA._id, sellerId: seller._id, listingId: listingA._id, amount: 45000, currency: "BDT", status: "paid", createdAt: daysAgo(1) },
      { orderNumber: orderNumber(2), buyerId: buyerB._id, sellerId: seller._id, listingId: listingB._id, amount: 18500, currency: "BDT", status: "pending", createdAt: daysAgo(2) },
      { orderNumber: orderNumber(3), buyerId: buyerA._id, sellerId: seller._id, listingId: listingA._id, amount: 45000, currency: "BDT", status: "failed", createdAt: daysAgo(3) },
      { orderNumber: orderNumber(4), buyerId: buyerB._id, sellerId: seller._id, listingId: listingB._id, amount: 18500, currency: "BDT", status: "failed", createdAt: daysAgo(4) },
      { orderNumber: orderNumber(5), buyerId: buyerA._id, sellerId: seller._id, listingId: listingA._id, amount: 45000, currency: "BDT", status: "delivered", createdAt: daysAgo(5) },
      { orderNumber: orderNumber(6), buyerId: new Types.ObjectId(), sellerId: seller._id, listingId: new Types.ObjectId(), amount: 999, currency: "BDT", status: "paid", createdAt: daysAgo(200) },
    ]);
    createdOrderIds.push(...orders.map((order) => order._id));

    const payments = await Payment.insertMany([
      { orderId: orders[0]!._id, buyerId: buyerA._id, sellerId: seller._id, listingId: listingA._id, provider: "stripe", providerSessionId: `cs_qapay_${suffix}_1`, providerPaymentIntentId: `pi_qapay_${suffix}_1`, amount: 45000, currency: "BDT", status: "paid", paidAt: daysAgo(1), failedAt: null, expiresAt: null, requiresManualReview: false, manualReviewReason: null },
      { orderId: orders[1]!._id, buyerId: buyerB._id, sellerId: seller._id, listingId: listingB._id, provider: "stripe", providerSessionId: `cs_qapay_${suffix}_2`, providerPaymentIntentId: null, amount: 18500, currency: "BDT", status: "pending", paidAt: null, failedAt: null, expiresAt: null, requiresManualReview: true, manualReviewReason: "Verify gateway events" },
      { orderId: orders[2]!._id, buyerId: buyerA._id, sellerId: seller._id, listingId: listingA._id, provider: "stripe", providerSessionId: `cs_qapay_${suffix}_3`, providerPaymentIntentId: `pi_qapay_${suffix}_3`, amount: 45000, currency: "BDT", status: "failed", paidAt: null, failedAt: daysAgo(3), expiresAt: null, failureReason: "Card was declined by the issuer", requiresManualReview: false, manualReviewReason: null },
      { orderId: orders[3]!._id, buyerId: buyerB._id, sellerId: seller._id, listingId: listingB._id, provider: "stripe", providerSessionId: `cs_qapay_${suffix}_4`, providerPaymentIntentId: null, amount: 18500, currency: "BDT", status: "expired", paidAt: null, failedAt: null, expiresAt: daysAgo(4), requiresManualReview: true, manualReviewReason: "Session expired" },
      { orderId: orders[4]!._id, buyerId: buyerA._id, sellerId: seller._id, listingId: listingA._id, provider: "stripe", providerSessionId: `cs_qapay_${suffix}_5`, providerPaymentIntentId: `pi_qapay_${suffix}_5`, amount: 45000, currency: "BDT", status: "refunded", paidAt: daysAgo(5), failedAt: null, expiresAt: null, requiresManualReview: false, manualReviewReason: null },
      // Old payment with dangling related records.
      { orderId: new Types.ObjectId(), buyerId: new Types.ObjectId(), sellerId: seller._id, listingId: new Types.ObjectId(), provider: "stripe", providerSessionId: `cs_qapay_${suffix}_6`, providerPaymentIntentId: null, amount: 999, currency: "BDT", status: "paid", paidAt: daysAgo(200), failedAt: null, expiresAt: null, requiresManualReview: false, manualReviewReason: null },
    ]);
    createdPaymentIds.push(...payments.map((payment) => payment._id));
    // insertMany overrides provided createdAt with "now" when timestamps are
    // enabled; set the controlled dates explicitly afterwards.
    for (let i = 0; i < payments.length; i += 1) {
      await Payment.collection.updateOne(
        { _id: payments[i]!._id },
        { $set: { createdAt: daysAgo(i === 5 ? 200 : i + 1) } },
      );
    }

    // ---- Authorization ----
    const unauth = await api(baseUrl, "/admin/payments");
    assert.equal(unauth.status, 401);
    pass("Unauthenticated request returns 401 UNAUTHENTICATED");

    const buyerRes = await api(baseUrl, "/admin/payments", buyerToken);
    assert.equal(buyerRes.status, 403);
    assert.equal((buyerRes.body as any).error?.code, "FORBIDDEN");
    pass("Buyer request returns 403 FORBIDDEN");

    const sellerRes = await api(baseUrl, "/admin/payments", sellerToken);
    assert.equal(sellerRes.status, 403);
    pass("Seller request returns 403 FORBIDDEN");

    const adminRes = await api<any>(baseUrl, "/admin/payments", adminToken);
    assert.equal(adminRes.status, 200);
    pass("Admin request returns 200");

    const fixtureSearch = `search=${encodeURIComponent(suffix)}`;
    const fixtureRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&limit=100`, adminToken);
    assert.equal(fixtureRes.status, 200);
    const fixtureNumbers = new Set(payments.map((payment) => `PAY-${String(payment._id).slice(-16).toUpperCase()}`));
    const fixtureRows = (rows: any[]) => rows.filter((row) => fixtureNumbers.has(row.paymentId));
    const allRows = fixtureRows(fixtureRes.body.data);
    assert.equal(allRows.length, 6, "All six fixture payments should be returned");

    // ---- Validation ----
    const invalidQueries = [
      "page=0",
      "page=abc",
      "limit=0",
      "limit=101",
      "status=bogus",
      "provider=paypal",
      "requiresManualReview=maybe",
      "dateRange=bogus",
      "sort=bogus",
      "search=" + "x".repeat(101),
    ];
    for (const query of invalidQueries) {
      const res = await api(baseUrl, `/admin/payments?${query}`, adminToken);
      assert.equal(res.status, 400, `Expected 400 for ${query}`);
      assert.equal((res.body as any).error?.code, "VALIDATION_ERROR");
    }
    pass("Invalid query parameters rejected with 400 VALIDATION_ERROR");

    // ---- DTO safety + exact shape ----
    assertPrivateFieldsFree(adminRes.body, "admin payments list");
    const byId = (id: Types.ObjectId) => fixtureRows(fixtureRes.body.data).find(
      (row) => row.paymentId === `PAY-${String(id).slice(-16).toUpperCase()}`,
    );
    const first = byId(payments[0]!._id);
    assert.deepEqual(Object.keys(first!).sort(), [
      "amount", "buyer", "createdAt", "currency", "expiresAt", "failedAt", "id",
      "listing", "manualReviewReason", "order", "paidAt", "paymentId", "provider",
      "requiresManualReview", "status", "transactionId",
    ]);
    assert.equal(first?.status, "paid");
    assert.equal(first?.provider, "Stripe");
    assert.equal(first?.amount, 45000);
    assert.equal(first?.currency, "BDT");
    assert.equal(first?.transactionId, `pi_qapay_${suffix}_1`);
    assert.ok(first?.paidAt);
    assert.equal(first?.failedAt, null);
    assert.equal(first?.expiresAt, null);
    assert.equal(first?.order?.orderNumber, orderNumber(1));
    assert.equal(first?.order?.orderStatus, "paid");
    assert.equal(first?.listing?.title, listingA.title);
    assert.equal(first?.listing?.image, "/listing-phone.jpg");
    assert.equal(first?.listing?.price, 45000);
    assert.equal(first?.buyer?.email, buyerA.email);
    pass("Allowlisted DTO shape, provider mapping, transaction ID, dates, related summaries");

    // ---- Stable derived payment ID (including search by it) ----
    const expectedId = `PAY-${String(payments[0]!._id).slice(-16).toUpperCase()}`;
    assert.equal(first?.paymentId, expectedId);
    const byPaymentId = await api<any>(baseUrl, `/admin/payments?search=${encodeURIComponent(expectedId)}`, adminToken);
    assert.deepEqual(fixtureRows(byPaymentId.body.data).map((r) => r.paymentId), [expectedId]);
    const lowerCaseId = expectedId.toLowerCase();
    const byLowerId = await api<any>(baseUrl, `/admin/payments?search=${encodeURIComponent(lowerCaseId)}`, adminToken);
    assert.deepEqual(fixtureRows(byLowerId.body.data).map((r) => r.paymentId), [expectedId]);
    pass("Stable derived PAY- ID and search by it (case-insensitive)");

    // ---- Search ----
    const byTransactionId = await api<any>(baseUrl, `/admin/payments?search=${encodeURIComponent(`pi_qapay_${suffix}_1`)}`, adminToken);
    assert.equal(fixtureRows(byTransactionId.body.data).length, 1);
    pass("Search by transaction ID (provider identifiers)");

    const byOrderNumber = await api<any>(baseUrl, `/admin/payments?search=${encodeURIComponent(orderNumber(2))}`, adminToken);
    assert.deepEqual(fixtureRows(byOrderNumber.body.data).map((r) => r.order?.orderNumber), [orderNumber(2)]);
    pass("Search by order number");

    for (const [label, term, count] of [
      ["buyer name", buyerA.name, 3],
      ["buyer email", buyerA.email, 3],
    ] as Array<[string, string, number]>) {
      const res = await api<any>(baseUrl, `/admin/payments?search=${encodeURIComponent(term)}`, adminToken);
      assert.equal(res.status, 200);
      assert.equal(fixtureRows(res.body.data).length, count, `Search by ${label}`);
      pass(`Search by ${label}`);
    }

    const escaped = await api<any>(baseUrl, "/admin/payments?search=%5B", adminToken);
    assert.equal(escaped.status, 200);
    assert.equal(fixtureRows(escaped.body.data).length, 0);
    pass("Regex metacharacters escaped (no server error, no unintended matches)");

    // ---- Filters ----
    const manualRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&requiresManualReview=true`, adminToken);
    assert.equal(fixtureRows(manualRes.body.data).length, 2);
    assert.ok(fixtureRows(manualRes.body.data).every((r) => r.requiresManualReview === true));
    assert.equal(byId(payments[1]!._id)?.manualReviewReason, "Verify gateway events");
    pass("Manual-review filter");

    const providerRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&provider=stripe`, adminToken);
    assert.equal(fixtureRows(providerRes.body.data).length, 6);
    pass("Provider filter");

    const statusRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&status=expired`, adminToken);
    assert.deepEqual(fixtureRows(statusRes.body.data).map((r) => r.status), ["expired"]);
    pass("Payment status filter");

    const dateRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&dateRange=7d`, adminToken);
    assert.equal(fixtureRows(dateRes.body.data).length, 5);
    assert.equal(fixtureRows(dateRes.body.data).some((r) => r.paymentId === `PAY-${String(payments[5]!._id).slice(-16).toUpperCase()}`), false);
    pass("Date range filter (7d)");

    // ---- Sorting and pagination ----
    const oldestRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&sort=oldest`, adminToken);
    assert.equal(fixtureRows(oldestRes.body.data)[0]?.paymentId, `PAY-${String(payments[5]!._id).slice(-16).toUpperCase()}`);
    const newestRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&sort=newest`, adminToken);
    assert.equal(fixtureRows(newestRes.body.data)[0]?.paymentId, `PAY-${String(payments[0]!._id).slice(-16).toUpperCase()}`);
    pass("Sorting newest/oldest");

    const pageRes = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&page=1&limit=2&sort=oldest`, adminToken);
    assert.equal(pageRes.body.meta.page, 1);
    assert.equal(pageRes.body.meta.limit, 2);
    assert.ok(pageRes.body.meta.total >= 6);
    assert.equal(pageRes.body.meta.totalPages, Math.ceil(pageRes.body.meta.total / 2));
    assert.equal(pageRes.body.meta.hasNext, true);
    assert.equal(fixtureRows(pageRes.body.data).length, 2);
    pass("Pagination metadata (page/limit/total/totalPages/hasNext)");

    // ---- KPI counts ----
    const counts = fixtureRes.body.meta.counts;
    assert.deepEqual(counts, {
      total: 6, pending: 1, paid: 2, failed: 1, expired: 1, refunded: 1, requiresManualReview: 2,
      // paid: 45000 + 999, pending: 18500, failed: 45000 (the 18500 payment is expired), all: sum of all six.
      totals: { all: 45000 + 18500 + 45000 + 18500 + 45000 + 999, paid: 45000 + 999, pending: 18500, failed: 45000 },
    });
    // Status filter does not distort the status breakdown.
    assert.deepEqual(statusRes.body.meta.counts, counts);
    // Search/date/provider/manual-review filters do.
    assert.equal(dateRes.body.meta.counts.total, 5);
    assert.equal(dateRes.body.meta.counts.paid, 1);
    assert.deepEqual(manualRes.body.meta.counts, {
      total: 2, pending: 1, paid: 0, failed: 0, expired: 1, refunded: 0, requiresManualReview: 2,
      totals: { all: 18500 + 18500, paid: 0, pending: 18500, failed: 0 },
    });
    pass("Server-side KPI counts respect search/date/provider/review filters, not status");

    // ---- Missing related records ----
    const dangling = byId(payments[5]!._id);
    assert.equal(dangling?.order, null);
    assert.equal(dangling?.listing, null);
    assert.equal(dangling?.buyer, null);
    assert.equal(dangling?.paymentId, `PAY-${String(payments[5]!._id).slice(-16).toUpperCase()}`);
    pass("Null-safe handling of missing order/listing/buyer");

    // ---- Read-only behaviour ----
    const post = await api(baseUrl, "/admin/payments", adminToken, "POST");
    const patch = await api(baseUrl, "/admin/payments", adminToken, "PATCH");
    assert.equal(post.status, 404);
    assert.equal(patch.status, 404);
    const afterMutationAttempts = await api<any>(baseUrl, `/admin/payments?${fixtureSearch}&limit=100`, adminToken);
    assert.deepEqual(afterMutationAttempts.body.meta.counts, counts);
    pass("Read-only endpoint: no POST/PATCH mutation route and no state change");

    console.log(`\nAll ${passed} admin payment tests passed.`);
  } finally {
    await Payment.deleteMany({ _id: { $in: createdPaymentIds } });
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
