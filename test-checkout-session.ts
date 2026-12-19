import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";
import { createApp } from "./src/app";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose";
import {
  setStripeGatewayForTesting,
  type CheckoutSessionParams,
} from "./src/config/stripe";
import { Category } from "./src/models/category";
import { Listing } from "./src/models/listing";
import { Order } from "./src/models/order";
import { Payment } from "./src/models/payment";
import { UserProfile } from "./src/models/user";

const DEMO_PASSWORD = "bechedaw123";
let baseUrl = "";
let authBaseUrl = "";

interface HttpResponse<T = unknown> {
  status: number;
  data: T;
  headers: Record<string, string | string[]>;
}

interface TestUser {
  email: string;
  token: string;
  userId: string;
  authUserId?: string;
}

const createdTestUsers: TestUser[] = [];
const createdPaymentIds: string[] = [];
const createdOrderIds: string[] = [];
const createdListingIds: string[] = [];
const createdCategoryIds: string[] = [];
let passedCount = 0;

function recordPass(label: string) {
  passedCount += 1;
  console.log(`  PASS [${passedCount}]: ${label}`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function parseResponse<T>(res: Response): Promise<HttpResponse<T>> {
  const headers: Record<string, string | string[]> = {};
  res.headers.forEach((value, key) => {
    const existing = headers[key];
    if (existing) {
      headers[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else {
      headers[key] = value;
    }
  });
  if (res.headers.has("set-cookie")) {
    const cookies: string[] = [];
    const headerAny = res.headers as unknown as { getSetCookie?: () => string[] };
    if (typeof headerAny.getSetCookie === "function") {
      cookies.push(...headerAny.getSetCookie());
    } else {
      const val = res.headers.get("set-cookie");
      if (val) cookies.push(val);
    }
    headers["set-cookie"] = cookies;
  }
  const text = await res.text();
  let data: T;
  try {
    data = (text ? JSON.parse(text) : {}) as T;
  } catch {
    data = text as unknown as T;
  }
  return { status: res.status, data, headers };
}

async function http<T = unknown>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<HttpResponse<T>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  return parseResponse<T>(res);
}

async function httpAuth<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<HttpResponse<T>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  const res = await fetch(`${authBaseUrl}${path}`, { ...options, headers });
  return parseResponse<T>(res);
}

function extractSessionToken(res: HttpResponse): string {
  const cookies = res.headers["set-cookie"];
  const list = Array.isArray(cookies) ? cookies : cookies ? [cookies] : [];
  for (const cookie of list) {
    const pair = cookie.split(";")[0] ?? "";
    if (pair.startsWith("better-auth.session_token=")) {
      return pair.slice("better-auth.session_token=".length);
    }
  }
  throw new Error("No better-auth.session_token cookie returned");
}

async function exchangeJwt(sessionToken: string): Promise<string> {
  const res = await httpAuth<{ token?: string }>("/api/auth/token", {
    method: "GET",
    headers: { Cookie: `better-auth.session_token=${sessionToken}` },
  });
  if (res.status !== 200 || !res.data.token) {
    throw new Error(`GET /api/auth/token failed (${res.status})`);
  }
  return res.data.token;
}

async function signup(email: string, name: string): Promise<TestUser> {
  const res = await httpAuth<{ user?: { id?: string } }>("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password: DEMO_PASSWORD, name }),
  });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`Signup failed ${res.status}: ${JSON.stringify(res.data)}`);
  }
  const token = await exchangeJwt(extractSessionToken(res));
  const me = await http<{ data: { user: { id: string } } }>("/me", {}, token);
  if (me.status !== 200) throw new Error(`GET /me failed ${me.status}`);
  const user: TestUser = {
    email,
    token,
    userId: me.data.data.user.id,
    authUserId: res.data.user?.id,
  };
  createdTestUsers.push(user);
  return user;
}

async function login(email: string): Promise<{ token: string; userId: string }> {
  const res = await httpAuth("/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email, password: DEMO_PASSWORD }),
  });
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email} (${res.status})`);
  }
  const token = await exchangeJwt(extractSessionToken(res));
  const me = await http<{ data: { user: { id: string } } }>("/me", {}, token);
  if (me.status !== 200) throw new Error(`GET /me failed ${me.status}`);
  return { token, userId: me.data.data.user.id };
}

function assertStatus(res: HttpResponse, expected: number, label: string) {
  if (res.status !== expected) {
    throw new Error(
      `${label}: expected HTTP ${expected}, got ${res.status} -> ${JSON.stringify(res.data)}`,
    );
  }
}

function assertError(res: HttpResponse, expectedCode: string, label: string) {
  const body = res.data as { code?: string; error?: { code?: string } };
  const code = body?.code ?? body?.error?.code;
  if (code !== expectedCode) {
    throw new Error(
      `${label}: expected code ${expectedCode}, got ${String(code)} -> ${JSON.stringify(body)}`,
    );
  }
}

async function cleanup() {
  console.log("\n=== CLEANUP (scoped to test records only) ===");
  const db = getMongooseConnection().db;
  if (!db) return;

  for (const id of createdPaymentIds) {
    await Payment.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const id of createdOrderIds) {
    await Payment.deleteMany({ orderId: new Types.ObjectId(id) }).catch(() => undefined);
    await Order.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const id of createdListingIds) {
    await Order.deleteMany({ listingId: new Types.ObjectId(id) }).catch(() => undefined);
    await Listing.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const id of createdCategoryIds) {
    await Category.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }

  for (const u of createdTestUsers) {
    await UserProfile.deleteOne({ _id: new Types.ObjectId(u.userId) }).catch(() => undefined);
    const authUser = await db.collection("user").findOne({ email: u.email });
    const authIdStr = authUser ? String(authUser._id) : u.authUserId;
    const authIdObj =
      authUser && authUser._id instanceof Types.ObjectId
        ? authUser._id
        : authIdStr && Types.ObjectId.isValid(authIdStr)
          ? new Types.ObjectId(authIdStr)
          : null;
    if (authIdStr) {
      await db.collection("account").deleteMany({ userId: authIdStr }).catch(() => undefined);
      await db.collection("session").deleteMany({ userId: authIdStr }).catch(() => undefined);
    }
    if (authIdObj) {
      await db.collection("account").deleteMany({ userId: authIdObj }).catch(() => undefined);
      await db.collection("session").deleteMany({ userId: authIdObj }).catch(() => undefined);
    }
    await db.collection("user").deleteOne({ email: u.email }).catch(() => undefined);
  }
  console.log("Test records cleaned up");
}

async function runTests() {
  await connectToDatabase();
  const db = getMongooseConnection().db;
  assert(db, "Database handle unavailable");

  // Ensure Payment indexes are built in dev/test DB.
  await Payment.syncIndexes();

  // Start in-process Express server on an ephemeral port to avoid port conflicts
  const app = createApp();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  authBaseUrl = `http://127.0.0.1:${port}`;
  baseUrl = `http://127.0.0.1:${port}/api/v1`;

  // Inject fake Stripe gateway to verify params, idempotency keys, reuse, and concurrency
  const capturedCreates: Array<{ params: CheckoutSessionParams; idempotencyKey: string }> = [];
  const expiredSessionIds: string[] = [];
  let sessionCounter = 0;
  let mockSessionStatus: "open" | "expired" = "open";

  setStripeGatewayForTesting({
    async createCheckoutSession(params, idempotencyKey) {
      sessionCounter += 1;
      capturedCreates.push({ params, idempotencyKey });
      const id = `cs_test_mock_${Date.now()}_${sessionCounter}`;
      return {
        id,
        url: `https://checkout.stripe.com/c/pay/${id}`,
        expires_at: Math.floor(Date.now() / 1000) + 1800,
      };
    },
    async retrieveCheckoutSession(sessionId) {
      return {
        id: sessionId,
        status: mockSessionStatus,
        url: `https://checkout.stripe.com/c/pay/${sessionId}`,
        expires_at: Math.floor(Date.now() / 1000) + 1800,
      };
    },
    async expireCheckoutSession(sessionId) {
      expiredSessionIds.push(sessionId);
    },
  });

  try {
    console.log("\n=== SETUP ===");
    const tag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const admin = await login("admin@bechedaw.com");
    const buyer1 = await signup(`m4103-buyer1-${tag}@example.com`, "Checkout Buyer One");
    const buyer2 = await signup(`m4103-buyer2-${tag}@example.com`, "Checkout Buyer Two");
    const bannedBuyer = await signup(`m4103-banned-${tag}@example.com`, "Checkout Banned");
    const seller1 = await signup(`m4103-seller1-${tag}@example.com`, "Checkout Seller One");

    await UserProfile.updateOne(
      { _id: new Types.ObjectId(seller1.userId) },
      { $set: { role: "seller", sellerStatus: "approved" } },
    );

    const cat = await Category.create({
      name: `Checkout Cat ${tag}`,
      slug: `checkout-cat-${tag}`,
      description: "Milestone 4.10.3 temporary category",
    });
    const catId = String(cat._id);
    createdCategoryIds.push(catId);

    const listingDoc = await Listing.create({
      sellerId: new Types.ObjectId(seller1.userId),
      categoryId: new Types.ObjectId(catId),
      title: "Vintage Film Camera",
      description: "Test listing for Milestone 4.10.3 checkout session",
      price: 4500,
      condition: "good",
      images: ["https://example.com/camera.jpg"],
      location: "Dhaka",
      status: "active",
    });
    const listingId = String(listingDoc._id);
    createdListingIds.push(listingId);

    console.log("\n=== TESTS ===");

    // 1. Verify Payment indexes
    const indexes = await db.collection("payments").indexes();
    const hasSessionUnique = indexes.some((i) => i.unique === true && i.key?.providerSessionId === 1);
    const hasPiUnique = indexes.some((i) => i.name === "payment_intent_unique" && i.unique === true);
    const hasPendingOrderUnique = indexes.some((i) => i.name === "one_pending_payment_per_order" && i.unique === true);
    const hasPaidOrderUnique = indexes.some((i) => i.name === "one_paid_payment_per_order" && i.unique === true);
    const hasForbiddenProcessedUnique = indexes.some((i) => i.unique === true && i.key?.processedEventIds === 1);
    assert(hasSessionUnique && hasPiUnique && hasPendingOrderUnique && hasPaidOrderUnique, "Missing required Payment indexes");
    assert(!hasForbiddenProcessedUnique, "Must NOT have unique multikey index on processedEventIds");
    recordPass("Payment indexes verified (unique session, partial PI/pending/paid, no multikey processedEventIds)");

    // 2. Create a pending order for buyer1
    const orderRes = await http<{ data: { id: string } }>(
      "/orders",
      { method: "POST", body: JSON.stringify({ listingId }) },
      buyer1.token,
    );
    assertStatus(orderRes, 201, "Create order");
    const orderId = orderRes.data.data.id;
    createdOrderIds.push(orderId);

    // 3. Unauthenticated & banned & non-owner & malformed ID & strict body
    assertStatus(await http(`/orders/${orderId}/checkout-session`, { method: "POST" }), 401, "Unauth checkout");
    assertStatus(await http("/orders/bad-id/checkout-session", { method: "POST" }, buyer1.token), 400, "Malformed order ID");
    assertStatus(await http(`/orders/${new Types.ObjectId().toString()}/checkout-session`, { method: "POST" }, buyer1.token), 404, "Missing order ID");
    assertStatus(await http(`/orders/${orderId}/checkout-session`, { method: "POST" }, buyer2.token), 404, "Other buyer checkout");
    assertStatus(await http(`/orders/${orderId}/checkout-session`, { method: "POST" }, seller1.token), 404, "Seller checkout");
    assertStatus(await http(`/orders/${orderId}/checkout-session`, { method: "POST" }, admin.token), 404, "Admin checkout");

    const badBody = await http(
      `/orders/${orderId}/checkout-session`,
      { method: "POST", body: JSON.stringify({ amount: 1, currency: "USD" }) },
      buyer1.token,
    );
    assertStatus(badBody, 400, "Client amount/currency rejected");
    assertError(badBody, "VALIDATION_ERROR", "Client amount/currency rejected");

    await UserProfile.updateOne({ _id: new Types.ObjectId(bannedBuyer.userId) }, { $set: { isBanned: true } });
    assertStatus(await http(`/orders/${orderId}/checkout-session`, { method: "POST" }, bannedBuyer.token), 403, "Banned user checkout");
    recordPass("Auth, ownership (404), malformed ID (400), strict body (400), and banned user (403) guards verified");

    // 4. Non-active listing blocks checkout initiation
    await Listing.updateOne({ _id: new Types.ObjectId(listingId) }, { $set: { status: "sold" } });
    const soldRes = await http(`/orders/${orderId}/checkout-session`, { method: "POST" }, buyer1.token);
    assertStatus(soldRes, 403, "Sold listing checkout");
    assertError(soldRes, "NOT_APPROVED", "Sold listing checkout");
    await Listing.updateOne({ _id: new Types.ObjectId(listingId) }, { $set: { status: "active" } });
    recordPass("Non-active listing blocks checkout initiation (403 NOT_APPROVED)");

    // 5. Happy path: create Stripe Checkout Session (BDT -> paisa)
    const cs1 = await http<{ success: true; data: { paymentId: string; sessionId: string; sessionUrl: string; expiresAt: string | null } }>(
      `/orders/${orderId}/checkout-session`,
      { method: "POST" },
      buyer1.token,
    );
    assertStatus(cs1, 201, "Create checkout session");
    const payment1Id = cs1.data.data.paymentId;
    createdPaymentIds.push(payment1Id);
    assert(cs1.data.data.sessionId.startsWith("cs_test_"), "Expected cs_test_ sessionId");
    assert(cs1.data.data.sessionUrl.startsWith("https://checkout.stripe.com/"), "Expected Stripe sessionUrl");
    assert(capturedCreates.length === 1, "Expected 1 Stripe create call");
    const call1 = capturedCreates[0]!;
    assert(!("payment_method_types" in call1.params), "Checkout Session params must not send deprecated payment_method_types");
    assert(call1.params.line_items[0]?.price_data.currency === "bdt", "Expected currency bdt");
    assert(call1.params.line_items[0]?.price_data.unit_amount === 450000, "Expected unit_amount 450000 paisa for 4500 BDT");
    assert(call1.params.metadata.orderId === orderId && call1.params.metadata.paymentId === payment1Id, "Metadata mismatch");

    const orderAfterCs = await Order.findById(orderId).lean();
    const listingAfterCs = await Listing.findById(listingId).lean();
    assert(orderAfterCs?.status === "pending", "Order must remain pending after checkout initiation");
    assert(listingAfterCs?.status === "active", "Listing must remain active after checkout initiation");
    recordPass("Checkout session created (201, BDT->paisa 450000, order pending, listing active)");

    // 6. Reuse open Checkout Session (returns 200, no duplicate payment or Stripe session)
    const csReuse = await http<{ data: { paymentId: string; sessionId: string } }>(
      `/orders/${orderId}/checkout-session`,
      { method: "POST" },
      buyer1.token,
    );
    assertStatus(csReuse, 200, "Reuse open checkout session");
    assert(csReuse.data.data.paymentId === payment1Id, "Expected reused paymentId");
    assert(capturedCreates.length === 1, "Must not create a second Stripe session while open");
    recordPass("Repeated call reuses open Checkout Session (200) without duplicate Stripe session");

    // 7. Expired session transitions old payment -> expired and creates fresh attempt with new idempotency key
    mockSessionStatus = "expired";
    const csRetry = await http<{ data: { paymentId: string; sessionId: string } }>(
      `/orders/${orderId}/checkout-session`,
      { method: "POST" },
      buyer1.token,
    );
    assertStatus(csRetry, 201, "Retry after expired session");
    const payment2Id = csRetry.data.data.paymentId;
    createdPaymentIds.push(payment2Id);
    assert(payment2Id !== payment1Id, "Retry must create a new payment attempt");
    assert((capturedCreates as unknown[]).length === 2, "Expected second Stripe create call");
    assert(capturedCreates[1]!.idempotencyKey !== call1.idempotencyKey, "Retry must use a new idempotency key");
    const oldPayment = await Payment.findById(payment1Id).lean();
    assert(oldPayment?.status === "expired", "Previous pending payment must be marked expired");
    recordPass("Expired session marked expired and retry creates fresh Checkout Session with new idempotency key");

    // 8. Concurrent checkout initiation on a fresh pending order
    const listing2Doc = await Listing.create({
      sellerId: new Types.ObjectId(seller1.userId),
      categoryId: new Types.ObjectId(catId),
      title: "Concurrent Checkout Item",
      description: "Test listing for concurrent checkout protection",
      price: 2500,
      condition: "good",
      images: ["https://example.com/item2.jpg"],
      location: "Dhaka",
      status: "active",
    });
    const listing2Id = String(listing2Doc._id);
    createdListingIds.push(listing2Id);

    const order2Res = await http<{ data: { id: string } }>(
      "/orders",
      { method: "POST", body: JSON.stringify({ listingId: listing2Id }) },
      buyer2.token,
    );
    assertStatus(order2Res, 201, "Create order2 for concurrency test");
    const order2Id = order2Res.data.data.id;
    createdOrderIds.push(order2Id);

    const [raceCs1, raceCs2] = await Promise.all([
      http<{ data?: { paymentId?: string; sessionId?: string } }>(
        `/orders/${order2Id}/checkout-session`,
        { method: "POST" },
        buyer2.token,
      ),
      http<{ data?: { paymentId?: string; sessionId?: string } }>(
        `/orders/${order2Id}/checkout-session`,
        { method: "POST" },
        buyer2.token,
      ),
    ]);
    const raceCsStatuses = [raceCs1.status, raceCs2.status].sort();
    assert(
      (raceCsStatuses[0] === 201 && raceCsStatuses[1] === 409) ||
        (raceCsStatuses[0] === 200 && raceCsStatuses[1] === 201),
      `Expected concurrent checkout [201, 409] or [200, 201], got [${raceCs1.status}, ${raceCs2.status}]`,
    );
    const pendingPaymentsForOrder2 = await Payment.find({
      orderId: new Types.ObjectId(order2Id),
      status: "pending",
    }).lean();
    assert(pendingPaymentsForOrder2.length === 1, "Must have exactly 1 pending Payment document");
    createdPaymentIds.push(String(pendingPaymentsForOrder2[0]!._id));
    if (raceCsStatuses[1] === 409) {
      assert(expiredSessionIds.length >= 1, "Duplicate losing Stripe session must be expired");
    }
    recordPass("Concurrent checkout requests leave 1 pending Payment doc and expire any losing duplicate Stripe session");

    // 9. Non-duplicate Payment.create() failure expires orphaned Stripe session & preserves DB error
    const listing3Doc = await Listing.create({
      sellerId: new Types.ObjectId(seller1.userId),
      categoryId: new Types.ObjectId(catId),
      title: "DB Failure Cleanup Item",
      description: "Test listing for Payment.create failure cleanup",
      price: 1800,
      condition: "good",
      images: ["https://example.com/item3.jpg"],
      location: "Dhaka",
      status: "active",
    });
    const listing3Id = String(listing3Doc._id);
    createdListingIds.push(listing3Id);

    const order3Res = await http<{ data: { id: string } }>(
      "/orders",
      { method: "POST", body: JSON.stringify({ listingId: listing3Id }) },
      buyer1.token,
    );
    assertStatus(order3Res, 201, "Create order3 for DB failure test");
    const order3Id = order3Res.data.data.id;
    createdOrderIds.push(order3Id);

    const expiredBeforeDbFail = expiredSessionIds.length;
    const originalPaymentCreate = Payment.create.bind(Payment);
    (Payment as unknown as { create: () => Promise<never> }).create = async () => {
      throw new Error("Simulated MongoDB write failure");
    };
    try {
      const dbFailRes = await http(
        `/orders/${order3Id}/checkout-session`,
        { method: "POST" },
        buyer1.token,
      );
      assertStatus(dbFailRes, 500, "Non-duplicate Payment.create failure preserves 500");
      assertError(dbFailRes, "INTERNAL_ERROR", "Non-duplicate Payment.create failure code");
      assert(
        expiredSessionIds.length === expiredBeforeDbFail + 1,
        "Expected orphaned Stripe Checkout Session to be expired on Payment.create failure",
      );
      const paymentsForOrder3 = await Payment.countDocuments({
        orderId: new Types.ObjectId(order3Id),
      });
      assert(paymentsForOrder3 === 0, "Expected 0 Payment docs after Payment.create failure");
    } finally {
      (Payment as unknown as { create: typeof originalPaymentCreate }).create =
        originalPaymentCreate;
    }
    recordPass("Non-duplicate Payment.create failure expires orphaned Stripe session and preserves original error");

    // 10. Non-pending order statuses reject checkout initiation (403 INVALID_ORDER)
    for (const status of ["paid", "delivered", "failed", "cancelled"] as const) {
      await Order.updateOne({ _id: new Types.ObjectId(orderId) }, { $set: { status } });
      const res = await http(`/orders/${orderId}/checkout-session`, { method: "POST" }, buyer1.token);
      assertStatus(res, 403, `Checkout on ${status} order`);
      assertError(res, "INVALID_ORDER", `Checkout on ${status} order`);
    }
    recordPass("Non-pending orders (paid/delivered/failed/cancelled) rejected with 403 INVALID_ORDER");

    console.log(`\n========================================`);
    console.log(`ALL ${passedCount} CHECKOUT FOUNDATION CHECKS PASSED`);
    console.log(`========================================`);
  } finally {
    setStripeGatewayForTesting(null);
    await cleanup();
    server.closeAllConnections?.();
    server.close();
    await disconnectFromDatabase();
  }
}

runTests()
  .then(() => {
    // Exit only after cleanup and Mongoose disconnect complete (BetterAuth's
    // module-level MongoClient in src/config/auth.ts stays open otherwise).
    process.exit(0);
  })
  .catch((error) => {
    console.error("\nTEST FAILED:", error);
    process.exit(1);
  });
