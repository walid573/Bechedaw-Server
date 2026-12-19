import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";
import Stripe from "stripe";
import { createApp } from "./src/app";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose";
import {
  setStripeGatewayForTesting,
  setStripeWebhookSecretForTesting,
} from "./src/config/stripe";
import { Category } from "./src/models/category";
import { Listing } from "./src/models/listing";
import { Order } from "./src/models/order";
import { Payment } from "./src/models/payment";
import { UserProfile } from "./src/models/user";

const DEMO_PASSWORD = "bechedaw123";
const TEST_WEBHOOK_SECRET = "whsec_test_milestone4104_secret_1234567890";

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

function assertStatus(res: HttpResponse, expected: number, label: string) {
  if (res.status !== expected) {
    throw new Error(
      `${label}: expected HTTP ${expected}, got ${res.status} -> ${JSON.stringify(res.data)}`,
    );
  }
}

function buildSessionEvent(params: {
  eventId: string;
  type: string;
  sessionId: string;
  orderId: string;
  paymentId: string;
  amountTotal: number;
  currency: string;
  paymentStatus: "paid" | "unpaid" | "no_payment_required";
  paymentIntentId?: string;
}): string {
  return JSON.stringify({
    id: params.eventId,
    object: "event",
    api_version: "2025-02-24.acacia",
    created: Math.floor(Date.now() / 1000),
    type: params.type,
    data: {
      object: {
        id: params.sessionId,
        object: "checkout.session",
        amount_total: params.amountTotal,
        currency: params.currency,
        payment_status: params.paymentStatus,
        payment_intent: params.paymentIntentId ?? null,
        metadata: {
          orderId: params.orderId,
          paymentId: params.paymentId,
        },
      },
    },
  });
}

async function postSignedWebhook(rawBody: string, signature?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (signature !== undefined) {
    headers["Stripe-Signature"] = signature;
  }
  const res = await fetch(`${baseUrl}/webhooks/stripe`, {
    method: "POST",
    headers,
    body: rawBody,
  });
  return parseResponse<{
    success: boolean;
    data?: { outcome?: string; eventId?: string };
    error?: { code?: string };
  }>(res);
}

async function signPayload(rawBody: string): Promise<string> {
  return Stripe.webhooks.generateTestHeaderStringAsync({
    payload: rawBody,
    secret: TEST_WEBHOOK_SECRET,
  });
}

async function createOrderAndCheckout(
  sellerId: string,
  catId: string,
  buyerToken: string,
  price: number,
  title: string,
) {
  const listing = await Listing.create({
    sellerId: new Types.ObjectId(sellerId),
    categoryId: new Types.ObjectId(catId),
    title,
    description: `Webhook test listing for ${title}`,
    price,
    condition: "good",
    images: ["https://example.com/item.jpg"],
    location: "Dhaka",
    status: "active",
  });
  const listingId = String(listing._id);
  createdListingIds.push(listingId);

  const orderRes = await http<{ data: { id: string } }>(
    "/orders",
    { method: "POST", body: JSON.stringify({ listingId }) },
    buyerToken,
  );
  assertStatus(orderRes, 201, `Create order (${title})`);
  const orderId = orderRes.data.data.id;
  createdOrderIds.push(orderId);

  const csRes = await http<{ data: { paymentId: string; sessionId: string } }>(
    `/orders/${orderId}/checkout-session`,
    { method: "POST" },
    buyerToken,
  );
  assertStatus(csRes, 201, `Create checkout (${title})`);
  const paymentId = csRes.data.data.paymentId;
  const sessionId = csRes.data.data.sessionId;
  createdPaymentIds.push(paymentId);

  return { listingId, orderId, paymentId, sessionId };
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
  await Payment.syncIndexes();

  const app = createApp();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  authBaseUrl = `http://127.0.0.1:${port}`;
  baseUrl = `http://127.0.0.1:${port}/api/v1`;

  let csCounter = 0;
  setStripeGatewayForTesting({
    async createCheckoutSession() {
      csCounter += 1;
      const id = `cs_test_wh_${Date.now()}_${csCounter}`;
      return {
        id,
        url: `https://checkout.stripe.com/c/pay/${id}`,
        expires_at: Math.floor(Date.now() / 1000) + 1800,
      };
    },
    async retrieveCheckoutSession(sessionId) {
      return {
        id: sessionId,
        status: "open",
        url: `https://checkout.stripe.com/c/pay/${sessionId}`,
        expires_at: Math.floor(Date.now() / 1000) + 1800,
      };
    },
    async expireCheckoutSession() {},
  });
  setStripeWebhookSecretForTesting(TEST_WEBHOOK_SECRET);

  try {
    console.log("\n=== SETUP ===");
    const tag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const buyer = await signup(`m4104-buyer-${tag}@example.com`, "Webhook Buyer");
    const seller = await signup(`m4104-seller-${tag}@example.com`, "Webhook Seller");
    await UserProfile.updateOne(
      { _id: new Types.ObjectId(seller.userId) },
      { $set: { role: "seller", sellerStatus: "approved" } },
    );

    const cat = await Category.create({
      name: `Webhook Cat ${tag}`,
      slug: `webhook-cat-${tag}`,
      description: "Milestone 4.10.4 temporary category",
    });
    const catId = String(cat._id);
    createdCategoryIds.push(catId);

    console.log("\n=== TESTS ===");

    // 1. Missing signature rejected (400)
    const dummyBody = JSON.stringify({ id: "evt_missing_sig", type: "checkout.session.completed" });
    assertStatus(await postSignedWebhook(dummyBody, undefined), 400, "Missing signature");
    recordPass("Missing Stripe-Signature rejected with 400");

    // 2. Invalid signature & tampered body rejected (400)
    assertStatus(await postSignedWebhook(dummyBody, "t=123,v1=invalid"), 400, "Invalid signature");
    const validSig = await signPayload(dummyBody);
    assertStatus(await postSignedWebhook(dummyBody + " ", validSig), 400, "Tampered raw body");
    recordPass("Invalid signature and tampered raw body rejected with 400");

    // 3. Valid checkout.session.completed (payment_status=paid) fulfills payment, order, and listing
    const f1 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 4500, "Item Fulfill");
    const evt1 = buildSessionEvent({
      eventId: `evt_paid_${tag}`,
      type: "checkout.session.completed",
      sessionId: f1.sessionId,
      orderId: f1.orderId,
      paymentId: f1.paymentId,
      amountTotal: 450000,
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_1_${tag}`,
    });
    const wh1 = await postSignedWebhook(evt1, await signPayload(evt1));
    assertStatus(wh1, 200, "Fulfill completed paid");
    assert(wh1.data.data?.outcome === "fulfilled", "Expected outcome=fulfilled");
    const p1 = await Payment.findById(f1.paymentId).lean();
    const o1 = await Order.findById(f1.orderId).lean();
    const l1 = await Listing.findById(f1.listingId).lean();
    assert(p1?.status === "paid" && p1.paidAt !== null && p1.providerPaymentIntentId === `pi_test_1_${tag}`, "Payment not paid");
    assert(o1?.status === "paid" && o1.paidAt !== null && String(o1.paymentId) === f1.paymentId, "Order not paid");
    assert(l1?.status === "sold", "Listing not sold");
    recordPass("Valid paid checkout.session.completed atomically updates payment, order, and listing");

    // 4. checkout.session.completed with unpaid payment_status does NOT fulfill
    const f2 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 2000, "Item Unpaid");
    const evtUnpaid = buildSessionEvent({
      eventId: `evt_unpaid_${tag}`,
      type: "checkout.session.completed",
      sessionId: f2.sessionId,
      orderId: f2.orderId,
      paymentId: f2.paymentId,
      amountTotal: 200000,
      currency: "bdt",
      paymentStatus: "unpaid",
    });
    const whUnpaid = await postSignedWebhook(evtUnpaid, await signPayload(evtUnpaid));
    assertStatus(whUnpaid, 200, "Completed unpaid");
    assert(whUnpaid.data.data?.outcome === "awaiting_async_payment", "Expected awaiting_async_payment");
    assert((await Order.findById(f2.orderId).lean())?.status === "pending", "Unpaid session must not mark order paid");
    assert((await Listing.findById(f2.listingId).lean())?.status === "active", "Unpaid session must not mark listing sold");
    recordPass("checkout.session.completed with unpaid payment_status does not fulfill");

    // 5. Asynchronous payment success fulfills the same order
    const evtAsyncOk = buildSessionEvent({
      eventId: `evt_async_ok_${tag}`,
      type: "checkout.session.async_payment_succeeded",
      sessionId: f2.sessionId,
      orderId: f2.orderId,
      paymentId: f2.paymentId,
      amountTotal: 200000,
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_2_${tag}`,
    });
    const whAsyncOk = await postSignedWebhook(evtAsyncOk, await signPayload(evtAsyncOk));
    assertStatus(whAsyncOk, 200, "Async payment succeeded");
    assert(whAsyncOk.data.data?.outcome === "fulfilled", "Expected async fulfilled");
    assert((await Order.findById(f2.orderId).lean())?.status === "paid", "Order should be paid after async success");
    assert((await Listing.findById(f2.listingId).lean())?.status === "sold", "Listing should be sold after async success");
    recordPass("checkout.session.async_payment_succeeded fulfills payment, order, and listing");

    // 6. Asynchronous payment failure marks payment failed, keeps order pending
    const f3 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 1500, "Item Async Fail");
    const evtAsyncFail = buildSessionEvent({
      eventId: `evt_async_fail_${tag}`,
      type: "checkout.session.async_payment_failed",
      sessionId: f3.sessionId,
      orderId: f3.orderId,
      paymentId: f3.paymentId,
      amountTotal: 150000,
      currency: "bdt",
      paymentStatus: "unpaid",
    });
    const whAsyncFail = await postSignedWebhook(evtAsyncFail, await signPayload(evtAsyncFail));
    assertStatus(whAsyncFail, 200, "Async payment failed");
    assert(whAsyncFail.data.data?.outcome === "failed", "Expected failed outcome");
    assert((await Payment.findById(f3.paymentId).lean())?.status === "failed", "Payment should be failed");
    assert((await Order.findById(f3.orderId).lean())?.status === "pending", "Order should remain pending for retry");
    recordPass("checkout.session.async_payment_failed marks payment failed while keeping order pending");

    // 7. Expired session marks payment expired, keeps order pending
    const f4 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 1800, "Item Expired");
    const evtExpired = buildSessionEvent({
      eventId: `evt_expired_${tag}`,
      type: "checkout.session.expired",
      sessionId: f4.sessionId,
      orderId: f4.orderId,
      paymentId: f4.paymentId,
      amountTotal: 180000,
      currency: "bdt",
      paymentStatus: "unpaid",
    });
    const whExpired = await postSignedWebhook(evtExpired, await signPayload(evtExpired));
    assertStatus(whExpired, 200, "Expired session");
    assert(whExpired.data.data?.outcome === "expired", "Expected expired outcome");
    assert((await Payment.findById(f4.paymentId).lean())?.status === "expired", "Payment should be expired");
    assert((await Order.findById(f4.orderId).lean())?.status === "pending", "Order should remain pending for retry");
    recordPass("checkout.session.expired marks payment expired while keeping order pending");

    // 8. Duplicate event delivery is idempotent
    const whDup = await postSignedWebhook(evt1, await signPayload(evt1));
    assertStatus(whDup, 200, "Duplicate webhook");
    assert(whDup.data.data?.outcome === "duplicate", "Expected duplicate outcome");
    recordPass("Duplicate webhook event delivery handled idempotently");

    // 9. Concurrent duplicate event delivery resolves cleanly without double-processing
    const f5 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 3100, "Item Concurrent WH");
    const evtConcurrent = buildSessionEvent({
      eventId: `evt_conc_${tag}`,
      type: "checkout.session.completed",
      sessionId: f5.sessionId,
      orderId: f5.orderId,
      paymentId: f5.paymentId,
      amountTotal: 310000,
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_5_${tag}`,
    });
    const concSig = await signPayload(evtConcurrent);
    const [cw1, cw2] = await Promise.all([
      postSignedWebhook(evtConcurrent, concSig),
      postSignedWebhook(evtConcurrent, concSig),
    ]);
    assertStatus(cw1, 200, "Concurrent WH 1");
    assertStatus(cw2, 200, "Concurrent WH 2");
    const outcomes = [cw1.data.data?.outcome, cw2.data.data?.outcome].sort();
    assert(
      outcomes[0] === "duplicate" && outcomes[1] === "fulfilled",
      `Expected [duplicate, fulfilled], got [${outcomes.join(", ")}]`,
    );
    const p5 = await Payment.findById(f5.paymentId).lean();
    assert(p5?.processedEventIds.length === 1, "Event ID must be recorded once");
    recordPass("Concurrent duplicate webhook delivery fulfills once and deduplicates cleanly");

    // 10. Incorrect amount -> payment recorded paid + requiresManualReview, order/listing unfulfilled, retry blocked (409)
    const f6 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 2500, "Item Bad Amount");
    const evtBadAmt = buildSessionEvent({
      eventId: `evt_bad_amt_${tag}`,
      type: "checkout.session.completed",
      sessionId: f6.sessionId,
      orderId: f6.orderId,
      paymentId: f6.paymentId,
      amountTotal: 100, // mismatch!
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_bad_amt_${tag}`,
    });
    const whBadAmt = await postSignedWebhook(evtBadAmt, await signPayload(evtBadAmt));
    assertStatus(whBadAmt, 200, "Bad amount");
    assert(whBadAmt.data.data?.outcome === "mismatch", "Expected mismatch outcome");
    const p6 = await Payment.findById(f6.paymentId).lean();
    assert(
      p6?.status === "paid" &&
        p6.paidAt !== null &&
        p6.requiresManualReview === true &&
        Boolean(p6.manualReviewReason),
      "Mismatch must record payment paid + requiresManualReview",
    );
    assert((await Order.findById(f6.orderId).lean())?.status === "pending", "Order must stay pending on amount mismatch");
    assert((await Listing.findById(f6.listingId).lean())?.status === "active", "Listing must stay active on amount mismatch");
    assertStatus(
      await http(`/orders/${f6.orderId}/checkout-session`, { method: "POST" }, buyer.token),
      409,
      "Buyer cannot re-initiate checkout after mismatch payment recorded paid",
    );
    recordPass("Incorrect amount records payment paid + requiresManualReview, blocks re-checkout (409), leaves order/listing unfulfilled");

    // 11. Incorrect currency -> payment recorded paid + requiresManualReview, order/listing unfulfilled
    const f7 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 2700, "Item Bad Currency");
    const evtBadCur = buildSessionEvent({
      eventId: `evt_bad_cur_${tag}`,
      type: "checkout.session.completed",
      sessionId: f7.sessionId,
      orderId: f7.orderId,
      paymentId: f7.paymentId,
      amountTotal: 270000,
      currency: "usd",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_bad_cur_${tag}`,
    });
    const whBadCur = await postSignedWebhook(evtBadCur, await signPayload(evtBadCur));
    assertStatus(whBadCur, 200, "Bad currency");
    assert(whBadCur.data.data?.outcome === "mismatch", "Expected currency mismatch outcome");
    const p7 = await Payment.findById(f7.paymentId).lean();
    assert(
      p7?.status === "paid" &&
        p7.paidAt !== null &&
        p7.requiresManualReview === true &&
        Boolean(p7.manualReviewReason),
      "Currency mismatch must record payment paid + requiresManualReview",
    );
    assert((await Order.findById(f7.orderId).lean())?.status === "pending", "Order must stay pending on currency mismatch");
    assert((await Listing.findById(f7.listingId).lean())?.status === "active", "Listing must stay active on currency mismatch");
    recordPass("Incorrect currency records payment paid + requiresManualReview and leaves order/listing unfulfilled");

    // 12. Unknown Checkout Session ignored safely
    const evtUnknown = buildSessionEvent({
      eventId: `evt_unknown_${tag}`,
      type: "checkout.session.completed",
      sessionId: "cs_test_unknown_session_999",
      orderId: new Types.ObjectId().toString(),
      paymentId: new Types.ObjectId().toString(),
      amountTotal: 10000,
      currency: "bdt",
      paymentStatus: "paid",
    });
    const whUnknown = await postSignedWebhook(evtUnknown, await signPayload(evtUnknown));
    assertStatus(whUnknown, 200, "Unknown session");
    assert(whUnknown.data.data?.outcome === "ignored", "Expected ignored outcome");
    recordPass("Unknown Checkout Session ignored safely without DB mutation");

    // 13. Cancelled order receiving late successful payment -> paid + requiresManualReview, order stays cancelled
    const f8 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 3300, "Item Cancelled Late");
    await http(`/orders/${f8.orderId}/cancel`, { method: "POST" }, buyer.token);
    const evtLateCancel = buildSessionEvent({
      eventId: `evt_late_cancel_${tag}`,
      type: "checkout.session.completed",
      sessionId: f8.sessionId,
      orderId: f8.orderId,
      paymentId: f8.paymentId,
      amountTotal: 330000,
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_8_${tag}`,
    });
    const whLateCancel = await postSignedWebhook(evtLateCancel, await signPayload(evtLateCancel));
    assertStatus(whLateCancel, 200, "Late payment on cancelled order");
    assert(whLateCancel.data.data?.outcome === "manual_review", "Expected manual_review");
    const p8 = await Payment.findById(f8.paymentId).lean();
    assert(p8?.status === "paid" && p8.requiresManualReview === true && Boolean(p8.manualReviewReason), "Payment must be paid + requiresManualReview");
    assert((await Order.findById(f8.orderId).lean())?.status === "cancelled", "Cancelled order must stay cancelled");
    assert((await Listing.findById(f8.listingId).lean())?.status === "active", "Listing must stay active");
    recordPass("Late successful payment on cancelled order records paid + requiresManualReview without mutating order/listing");

    // 14. Already-paid payment receiving a failure event remains paid
    const evtFailAfterPaid = buildSessionEvent({
      eventId: `evt_fail_after_paid_${tag}`,
      type: "checkout.session.async_payment_failed",
      sessionId: f1.sessionId,
      orderId: f1.orderId,
      paymentId: f1.paymentId,
      amountTotal: 450000,
      currency: "bdt",
      paymentStatus: "unpaid",
    });
    await postSignedWebhook(evtFailAfterPaid, await signPayload(evtFailAfterPaid));
    assert((await Payment.findById(f1.paymentId).lean())?.status === "paid", "Already-paid payment must never become failed");
    recordPass("Already-paid payment ignores subsequent async_payment_failed event");

    // 15. Listing already sold -> payment recorded paid + requiresManualReview
    const f9 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 4100, "Item Already Sold");
    await Listing.updateOne({ _id: new Types.ObjectId(f9.listingId) }, { $set: { status: "sold" } });
    const evtSoldRace = buildSessionEvent({
      eventId: `evt_sold_race_${tag}`,
      type: "checkout.session.completed",
      sessionId: f9.sessionId,
      orderId: f9.orderId,
      paymentId: f9.paymentId,
      amountTotal: 410000,
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_9_${tag}`,
    });
    const whSoldRace = await postSignedWebhook(evtSoldRace, await signPayload(evtSoldRace));
    assertStatus(whSoldRace, 200, "Already sold listing late payment");
    assert(whSoldRace.data.data?.outcome === "manual_review", "Expected manual_review for sold listing");
    assert((await Payment.findById(f9.paymentId).lean())?.requiresManualReview === true, "Expected requiresManualReview");
    assert((await Order.findById(f9.orderId).lean())?.status === "pending", "Order must not become paid when listing is sold");
    recordPass("Already-sold listing triggers paid + requiresManualReview without fulfilling order");

    // 16. Transaction failure returns 500, rolls back Payment update, and retry succeeds
    const f10 = await createOrderAndCheckout(seller.userId, catId, buyer.token, 5200, "Item Tx Retry");
    const evtTx = buildSessionEvent({
      eventId: `evt_tx_retry_${tag}`,
      type: "checkout.session.completed",
      sessionId: f10.sessionId,
      orderId: f10.orderId,
      paymentId: f10.paymentId,
      amountTotal: 520000,
      currency: "bdt",
      paymentStatus: "paid",
      paymentIntentId: `pi_test_10_${tag}`,
    });
    const origOrderUpdate = Order.findOneAndUpdate.bind(Order);
    (Order as unknown as { findOneAndUpdate: () => never }).findOneAndUpdate = (() => {
      throw new Error("Simulated transient MongoDB error");
    }) as never;
    try {
      const whFail = await postSignedWebhook(evtTx, await signPayload(evtTx));
      assertStatus(whFail, 500, "Transient DB failure returns 500 for Stripe retry");
    } finally {
      (Order as unknown as { findOneAndUpdate: typeof origOrderUpdate }).findOneAndUpdate =
        origOrderUpdate;
    }
    const p10BeforeRetry = await Payment.findById(f10.paymentId).lean();
    assert(p10BeforeRetry?.status === "pending", "Transaction rollback must keep payment pending");
    assert(!p10BeforeRetry?.processedEventIds.includes(`evt_tx_retry_${tag}`), "Rollback must not record event ID");

    const whRetryOk = await postSignedWebhook(evtTx, await signPayload(evtTx));
    assertStatus(whRetryOk, 200, "Retry after transient failure");
    assert(whRetryOk.data.data?.outcome === "fulfilled", "Retry should fulfill cleanly");
    assert((await Order.findById(f10.orderId).lean())?.status === "paid", "Order should be paid after retry");
    recordPass("Transient transaction failure returns 500, rolls back cleanly, and retry succeeds");

    console.log(`\n========================================`);
    console.log(`ALL ${passedCount} STRIPE WEBHOOK CHECKS PASSED`);
    console.log(`========================================`);
  } finally {
    setStripeGatewayForTesting(null);
    setStripeWebhookSecretForTesting(null);
    await cleanup();
    server.closeAllConnections?.();
    server.close();
    await disconnectFromDatabase();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("\nTEST FAILED:", error);
    process.exit(1);
  });
