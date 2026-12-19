import { Types } from "mongoose";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose.ts";
import { Category } from "./src/models/category.ts";
import { Listing } from "./src/models/listing.ts";
import { Order } from "./src/models/order.ts";
import { UserProfile } from "./src/models/user.ts";

const BASE_URL = process.env.TEST_API_BASE_URL ?? "http://localhost:5000/api/v1";
const AUTH_BASE_URL = process.env.TEST_AUTH_BASE_URL ?? "http://localhost:5000";
const DEMO_PASSWORD = "bechedaw123";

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
  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });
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
  const res = await fetch(`${AUTH_BASE_URL}${path}`, { ...options, headers });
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

function assertNoPrivateFields(obj: unknown, label: string) {
  const forbidden = ["authUserId", "wishlist", "notifications", "isBanned", "email"];
  if (!obj || typeof obj !== "object") return;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    assert(!forbidden.includes(k), `${label}: leaked private field "${k}"`);
    if (v && typeof v === "object") assertNoPrivateFields(v, `${label}.${k}`);
  }
}

async function makeListing(
  sellerId: string,
  categoryId: string,
  status: "pending" | "active" | "rejected" | "sold",
  price: number,
  title: string,
) {
  const doc = await Listing.create({
    sellerId: new Types.ObjectId(sellerId),
    categoryId: new Types.ObjectId(categoryId),
    title,
    description: `Integration test listing for ${title} in Milestone 4.9`,
    price,
    condition: "good",
    images: ["https://example.com/item.jpg"],
    location: "Dhaka",
    status,
  });
  const id = String(doc._id);
  createdListingIds.push(id);
  return id;
}

async function cleanup() {
  console.log("\n=== CLEANUP (scoped to test records only) ===");
  const db = getMongooseConnection().db;
  if (!db) return;

  for (const id of createdOrderIds) {
    await Order.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  console.log(`Removed ${createdOrderIds.length} test order(s)`);

  for (const id of createdListingIds) {
    await Order.deleteMany({ listingId: new Types.ObjectId(id) }).catch(() => undefined);
    await Listing.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  console.log(`Removed ${createdListingIds.length} test listing(s)`);

  for (const id of createdCategoryIds) {
    await Category.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  console.log(`Removed ${createdCategoryIds.length} test category(ies)`);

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
    console.log(`Cleaned up test user: ${u.email}`);
  }
}

async function runTests() {
  await connectToDatabase();
  const db = getMongooseConnection().db;
  assert(db, "Database handle unavailable");

  try {
    console.log("\n=== SETUP ===");
    const tag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const admin = await login("admin@bechedaw.com");
    const buyer1 = await signup(`m49-buyer1-${tag}@example.com`, "Order Buyer One");
    const buyer2 = await signup(`m49-buyer2-${tag}@example.com`, "Order Buyer Two");
    const bannedBuyer = await signup(`m49-banned-${tag}@example.com`, "Order Banned Buyer");
    const seller1 = await signup(`m49-seller1-${tag}@example.com`, "Order Seller One");
    const seller2 = await signup(`m49-seller2-${tag}@example.com`, "Order Seller Two");

    // Promote seller1 & seller2 to approved sellers directly in test DB setup
    await UserProfile.updateMany(
      { _id: { $in: [new Types.ObjectId(seller1.userId), new Types.ObjectId(seller2.userId)] } },
      { $set: { role: "seller", sellerStatus: "approved" } },
    );

    const cat = await Category.create({
      name: `Test Cat ${tag}`,
      slug: `test-cat-${tag}`,
      description: "Milestone 4.9 temporary category",
    });
    const catId = String(cat._id);
    createdCategoryIds.push(catId);

    const active1 = await makeListing(seller1.userId, catId, "active", 4500, "Active Laptop Bag");
    const activeRace = await makeListing(seller1.userId, catId, "active", 12000, "Active Race Camera");
    const activeCancel = await makeListing(seller1.userId, catId, "active", 3200, "Active Cancel Lamp");
    const activeDeliver = await makeListing(seller1.userId, catId, "active", 8900, "Active Deliver Watch");
    const pendingListing = await makeListing(seller1.userId, catId, "pending", 1000, "Pending Item");
    const rejectedListing = await makeListing(seller1.userId, catId, "rejected", 1500, "Rejected Item");
    const soldListing = await makeListing(seller1.userId, catId, "sold", 2000, "Sold Item");

    console.log("\n=== TESTS ===");

    // 1. Verify partial unique pending-order index remains intact
    const indexes = await db.collection("orders").indexes();
    const pendingIdx = indexes.find((i) => i.name === "one_pending_order_per_listing");
    const orderNumIdx = indexes.find((i) => i.unique === true && i.key?.orderNumber === 1);
    assert(pendingIdx && pendingIdx.unique === true, "Missing unique one_pending_order_per_listing index");
    assert(orderNumIdx, "Missing unique orderNumber index");
    recordPass("Partial unique one_pending_order_per_listing and unique orderNumber indexes intact");

    // 2. Unauthenticated requests return 401
    assertStatus(await http("/orders", { method: "POST", body: JSON.stringify({ listingId: active1 }) }), 401, "Unauth create");
    assertStatus(await http("/orders/me"), 401, "Unauth buyer list");
    assertStatus(await http(`/orders/${new Types.ObjectId().toString()}`), 401, "Unauth detail");
    assertStatus(await http(`/orders/${new Types.ObjectId().toString()}/cancel`, { method: "POST" }), 401, "Unauth cancel");
    assertStatus(await http(`/orders/${new Types.ObjectId().toString()}/deliver`, { method: "POST" }), 401, "Unauth deliver");
    recordPass("Unauthenticated requests return 401 across all order endpoints");

    // 3. Invalid payloads rejected with 400
    const badCreatePayloads: Array<[string, unknown]> = [
      ["malformed listingId", { listingId: "not-an-id" }],
      ["client amount", { listingId: active1, amount: 1 }],
      ["client buyerId", { listingId: active1, buyerId: buyer2.userId }],
      ["client sellerId", { listingId: active1, sellerId: seller2.userId }],
      ["client status", { listingId: active1, status: "paid" }],
      ["client paymentId", { listingId: active1, paymentId: new Types.ObjectId().toString() }],
      ["client orderNumber", { listingId: active1, orderNumber: "ORD-HACK" }],
      ["client currency", { listingId: active1, currency: "USD" }],
    ];
    for (const [label, payload] of badCreatePayloads) {
      const res = await http("/orders", { method: "POST", body: JSON.stringify(payload) }, buyer1.token);
      assertStatus(res, 400, `Bad create (${label})`);
      assertError(res, "VALIDATION_ERROR", `Bad create (${label})`);
    }
    recordPass("Strict validation rejects malformed IDs and all client-supplied privileged/pricing fields");

    // 4. Listing eligibility checks
    const missingRes = await http("/orders", { method: "POST", body: JSON.stringify({ listingId: new Types.ObjectId().toString() }) }, buyer1.token);
    assertStatus(missingRes, 404, "Missing listing");
    assertError(missingRes, "NOT_FOUND", "Missing listing");

    for (const [label, id] of [["pending", pendingListing], ["rejected", rejectedListing], ["sold", soldListing]] as const) {
      const res = await http("/orders", { method: "POST", body: JSON.stringify({ listingId: id }) }, buyer1.token);
      assertStatus(res, 403, `Order ${label} listing`);
      assertError(res, "NOT_APPROVED", `Order ${label} listing`);
    }

    const selfRes = await http("/orders", { method: "POST", body: JSON.stringify({ listingId: active1 }) }, seller1.token);
    assertStatus(selfRes, 403, "Self-purchase");
    assertError(selfRes, "FORBIDDEN", "Self-purchase");
    recordPass("Missing (404), non-active (403 NOT_APPROVED), and self-purchase (403 FORBIDDEN) rejected");

    // 5. Banned user rejected by authenticate
    await UserProfile.updateOne({ _id: new Types.ObjectId(bannedBuyer.userId) }, { $set: { isBanned: true } });
    const bannedRes = await http("/orders", { method: "POST", body: JSON.stringify({ listingId: active1 }) }, bannedBuyer.token);
    assertStatus(bannedRes, 403, "Banned buyer create order");
    assertError(bannedRes, "FORBIDDEN", "Banned buyer create order");
    recordPass("Banned user rejected with 403 FORBIDDEN by authenticate middleware");

    // 6. Successful order creation (buyer1 orders active1)
    const create1 = await http<{ success: true; data: Record<string, unknown> }>(
      "/orders",
      { method: "POST", body: JSON.stringify({ listingId: active1 }) },
      buyer1.token,
    );
    assertStatus(create1, 201, "Create order 1");
    const order1 = create1.data.data;
    const order1Id = String(order1.id);
    createdOrderIds.push(order1Id);
    assert(order1.status === "pending", "Expected status=pending");
    assert(order1.amount === 4500, "Expected server-derived amount=4500");
    assert(order1.paymentId === null, "Expected paymentId=null");
    assert(typeof order1.orderNumber === "string" && /^ORD-[0-9A-F]{8}$/.test(order1.orderNumber), "Expected random ORD-<8HEX> orderNumber");
    assert((order1.buyer as { id: string }).id === buyer1.userId, "buyerId must come from auth");
    assert((order1.seller as { id: string }).id === seller1.userId, "sellerId must come from listing");
    assertNoPrivateFields(order1, "create1");
    const listingAfterOrder = await Listing.findById(active1).lean();
    assert(listingAfterOrder?.status === "active", "Listing must stay active after order creation");
    recordPass("Order created (201, pending, server-side amount/seller/buyer, random orderNumber, listing stays active)");

    // 7. Same-buyer duplicate pending order returns 409
    const dupSameBuyer = await http("/orders", { method: "POST", body: JSON.stringify({ listingId: active1 }) }, buyer1.token);
    assertStatus(dupSameBuyer, 409, "Same-buyer duplicate pending");
    assertError(dupSameBuyer, "CONFLICT", "Same-buyer duplicate pending");
    recordPass("Same-buyer duplicate pending order returns 409 CONFLICT");

    // 8. Concurrent duplicate pending orders by two buyers
    const [race1, race2] = await Promise.all([
      http<{ data?: { id?: string } }>("/orders", { method: "POST", body: JSON.stringify({ listingId: activeRace }) }, buyer1.token),
      http<{ data?: { id?: string } }>("/orders", { method: "POST", body: JSON.stringify({ listingId: activeRace }) }, buyer2.token),
    ]);
    const raceStatuses = [race1.status, race2.status].sort();
    assert(raceStatuses[0] === 201 && raceStatuses[1] === 409, `Expected [201, 409], got [${race1.status}, ${race2.status}]`);
    const winner = race1.status === 201 ? race1 : race2;
    const loser = race1.status === 409 ? race1 : race2;
    assertError(loser, "CONFLICT", "Concurrent order loser");
    if (winner.data.data?.id) createdOrderIds.push(winner.data.data.id);
    recordPass("Concurrent orders on same listing resolve atomically (one 201, one 409 CONFLICT)");

    // 9. Buyer listing, pagination, filtering, and query buyerId spoofing protection
    const badStatus = await http("/orders/me?status=shipped", {}, buyer1.token);
    assertStatus(badStatus, 400, "Invalid order status query");
    const myOrders = await http<{ success: true; data: Array<Record<string, unknown>>; meta: Record<string, number> }>(
      `/orders/me?status=pending&page=1&limit=1&buyerId=${buyer2.userId}`,
      {},
      buyer1.token,
    );
    assertStatus(myOrders, 200, "GET /orders/me");
    assert(myOrders.data.meta.page === 1 && myOrders.data.meta.limit === 1, "Pagination meta mismatch");
    assert(myOrders.data.data.length === 1, "Expected 1 item with limit=1");
    assert(myOrders.data.data.every((o) => o.status === "pending"), "Status filter leaked non-pending");
    assertNoPrivateFields(myOrders.data.data, "buyerOrders");

    const buyer2Only = await http<{ data: Array<{ id: string }> }>(`/orders/me?buyerId=${buyer1.userId}`, {}, buyer2.token);
    assertStatus(buyer2Only, 200, "Buyer2 GET /orders/me spoof attempt");
    assert(!buyer2Only.data.data.some((o) => o.id === order1Id), "Query buyerId must not leak buyer1 order");
    recordPass("GET /orders/me supports pagination/filtering, rejects invalid status, ignores spoofed buyerId");

    // 10. Order detail access control (buyer, seller, admin allowed; unrelated get 404)
    assertStatus(await http("/orders/not-an-id", {}, buyer1.token), 400, "Malformed order ID");
    const dBuyer = await http<{ data: Record<string, unknown> }>(`/orders/${order1Id}`, {}, buyer1.token);
    const dSeller = await http(`/orders/${order1Id}`, {}, seller1.token);
    const dAdmin = await http(`/orders/${order1Id}`, {}, admin.token);
    assertStatus(dBuyer, 200, "Buyer view own order");
    assertStatus(dSeller, 200, "Seller view own order");
    assertStatus(dAdmin, 200, "Admin view order");
    assertNoPrivateFields(dBuyer.data.data, "orderDetail");

    assertStatus(await http(`/orders/${order1Id}`, {}, buyer2.token), 404, "Unrelated buyer view order");
    assertStatus(await http(`/orders/${order1Id}`, {}, seller2.token), 404, "Unrelated seller view order");
    assertError(await http(`/orders/${order1Id}`, {}, buyer2.token), "NOT_FOUND", "Unrelated buyer 404 code");
    recordPass("GET /orders/:id allows buyer/seller/admin, returns 404 NOT_FOUND to unrelated users, no private leaks");

    // 11. Cancellation authorization, concurrency, invalid states, and pending-slot release
    const cCreate = await http<{ data: { id: string } }>("/orders", { method: "POST", body: JSON.stringify({ listingId: activeCancel }) }, buyer1.token);
    assertStatus(cCreate, 201, "Create cancel test order");
    const cancelOrderId = cCreate.data.data.id;
    createdOrderIds.push(cancelOrderId);

    // Non-owners (buyer2, seller1, admin) receive 404
    assertStatus(await http(`/orders/${cancelOrderId}/cancel`, { method: "POST" }, buyer2.token), 404, "Other buyer cancel");
    assertStatus(await http(`/orders/${cancelOrderId}/cancel`, { method: "POST" }, seller1.token), 404, "Seller cancel");
    assertStatus(await http(`/orders/${cancelOrderId}/cancel`, { method: "POST" }, admin.token), 404, "Admin cancel");

    // Concurrent cancels by owning buyer: one 200, one 409
    const [cRace1, cRace2] = await Promise.all([
      http<{ data?: { status?: string; cancelledAt?: string | null } }>(`/orders/${cancelOrderId}/cancel`, { method: "POST" }, buyer1.token),
      http<{ data?: { status?: string; cancelledAt?: string | null } }>(`/orders/${cancelOrderId}/cancel`, { method: "POST" }, buyer1.token),
    ]);
    const cStatuses = [cRace1.status, cRace2.status].sort();
    assert(cStatuses[0] === 200 && cStatuses[1] === 409, `Expected concurrent cancel [200, 409], got [${cRace1.status}, ${cRace2.status}]`);
    const cWinner = cRace1.status === 200 ? cRace1 : cRace2;
    assert(cWinner.data.data?.status === "cancelled" && Boolean(cWinner.data.data?.cancelledAt), "Expected cancelled + cancelledAt");

    // Cancelling again returns 409
    const cAgain = await http(`/orders/${cancelOrderId}/cancel`, { method: "POST" }, buyer1.token);
    assertStatus(cAgain, 409, "Cancel already cancelled");
    assertError(cAgain, "CONFLICT", "Cancel already cancelled");

    // After cancellation, listing is still active and a new pending order succeeds
    const afterCancelOrder = await http<{ data: { id: string } }>("/orders", { method: "POST", body: JSON.stringify({ listingId: activeCancel }) }, buyer2.token);
    assertStatus(afterCancelOrder, 201, "Re-order after cancellation");
    createdOrderIds.push(afterCancelOrder.data.data.id);
    recordPass("Buyer-only atomic cancellation works, concurrent cancels safe, and pending slot is released");

    // 12. Invalid cancel/deliver transitions across paid/delivered/failed/cancelled/pending
    const dCreate = await http<{ data: { id: string } }>("/orders", { method: "POST", body: JSON.stringify({ listingId: activeDeliver }) }, buyer1.token);
    assertStatus(dCreate, 201, "Create deliver test order");
    const deliverOrderId = dCreate.data.data.id;
    createdOrderIds.push(deliverOrderId);

    // Pending order cannot be delivered
    const deliverPending = await http(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, seller1.token);
    assertStatus(deliverPending, 409, "Deliver pending order");
    assertError(deliverPending, "CONFLICT", "Deliver pending order");

    // Cancelled order cannot be delivered
    const deliverCancelled = await http(`/orders/${cancelOrderId}/deliver`, { method: "POST" }, seller1.token);
    assertStatus(deliverCancelled, 409, "Deliver cancelled order");

    // Failed order cannot be cancelled or delivered
    await Order.updateOne({ _id: new Types.ObjectId(deliverOrderId) }, { $set: { status: "failed" } });
    assertStatus(await http(`/orders/${deliverOrderId}/cancel`, { method: "POST" }, buyer1.token), 409, "Cancel failed order");
    assertStatus(await http(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, seller1.token), 409, "Deliver failed order");

    // Paid order cannot be cancelled; buyer/other seller/admin cannot deliver
    await Order.updateOne({ _id: new Types.ObjectId(deliverOrderId) }, { $set: { status: "paid", paidAt: new Date() } });
    assertStatus(await http(`/orders/${deliverOrderId}/cancel`, { method: "POST" }, buyer1.token), 409, "Cancel paid order");
    assertStatus(await http(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, buyer1.token), 403, "Buyer deliver");
    assertStatus(await http(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, seller2.token), 403, "Other seller deliver");
    assertStatus(await http(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, admin.token), 403, "Admin deliver");

    // Concurrent delivery by owning seller: one 200, one 409
    const [dRace1, dRace2] = await Promise.all([
      http<{ data?: { status?: string; deliveredAt?: string | null } }>(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, seller1.token),
      http<{ data?: { status?: string; deliveredAt?: string | null } }>(`/orders/${deliverOrderId}/deliver`, { method: "POST" }, seller1.token),
    ]);
    const dStatuses = [dRace1.status, dRace2.status].sort();
    assert(dStatuses[0] === 200 && dStatuses[1] === 409, `Expected concurrent deliver [200, 409], got [${dRace1.status}, ${dRace2.status}]`);
    const dWinner = dRace1.status === 200 ? dRace1 : dRace2;
    assert(dWinner.data.data?.status === "delivered" && Boolean(dWinner.data.data?.deliveredAt), "Expected delivered + deliveredAt");

    // Delivered order cannot be cancelled
    assertStatus(await http(`/orders/${deliverOrderId}/cancel`, { method: "POST" }, buyer1.token), 409, "Cancel delivered order");
    recordPass("Invalid transitions return 409, unauthorized deliveries return 403, concurrent delivery resolves atomically");

    // 13. Existing GET /api/v1/sellers/me/orders verification
    assertStatus(await http("/sellers/me/orders", {}, buyer1.token), 403, "Non-seller GET /sellers/me/orders");
    const s1Orders = await http<{ success: true; data: { orders: Array<Record<string, unknown>> }; meta: Record<string, number> }>(
      "/sellers/me/orders?status=delivered&page=1&limit=5",
      {},
      seller1.token,
    );
    assertStatus(s1Orders, 200, "Seller1 GET /sellers/me/orders");
    assert(s1Orders.data.data.orders.some((o) => o.id === deliverOrderId), "Seller1 missing delivered order");
    assertNoPrivateFields(s1Orders.data.data.orders, "sellerOrders");

    const s2Orders = await http<{ data: { orders: Array<{ id: string }> } }>("/sellers/me/orders", {}, seller2.token);
    assertStatus(s2Orders, 200, "Seller2 GET /sellers/me/orders");
    assert(s2Orders.data.data.orders.length === 0, "Seller2 must not see seller1 orders");
    recordPass("Existing GET /sellers/me/orders enforces approved-seller auth, isolation, pagination, and safe DTOs");

    console.log(`\n========================================`);
    console.log(`ALL ${passedCount} ORDER CHECKS PASSED`);
    console.log(`========================================`);
  } finally {
    await cleanup();
    await disconnectFromDatabase();
  }
}

runTests().catch((error) => {
  console.error("\nTEST FAILED:", error);
  process.exit(1);
});
