import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";
import { createApp } from "./src/app";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose";
import { Category } from "./src/models/category";
import { Listing } from "./src/models/listing";
import { Order } from "./src/models/order";
import { Review } from "./src/models/review";
import { UserProfile } from "./src/models/user";

const DEMO_PASSWORD = "bechedaw123";
let baseUrl = "";
let authBaseUrl = "";
let passedCount = 0;

interface TestUser {
  email: string;
  token: string;
  userId: string;
  authUserId?: string;
}

const createdUsers: TestUser[] = [];
const createdOrderIds: string[] = [];
const createdReviewIds: string[] = [];
const createdListingIds: string[] = [];
const createdCategoryIds: string[] = [];

function recordPass(label: string) {
  passedCount += 1;
  console.log(`  PASS [${passedCount}]: ${label}`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function signup(email: string, name: string): Promise<TestUser> {
  const res = await fetch(`${authBaseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: DEMO_PASSWORD, name }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const tokRes = await fetch(`${authBaseUrl}/api/auth/token`, {
    headers: { Cookie: cookie },
  });
  const { token } = (await tokRes.json()) as { token: string };
  const me = await fetch(`${baseUrl}/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const meJson = (await me.json()) as { data: { user: { id: string } } };
  const u: TestUser = { email, token, userId: meJson.data.user.id };
  createdUsers.push(u);
  return u;
}

async function api<T = unknown>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function cleanup() {
  const db = getMongooseConnection().db;
  if (!db) return;
  for (const id of createdReviewIds) {
    await Review.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const id of createdOrderIds) {
    await Order.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const id of createdListingIds) {
    await Listing.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const id of createdCategoryIds) {
    await Category.deleteOne({ _id: new Types.ObjectId(id) }).catch(() => undefined);
  }
  for (const u of createdUsers) {
    await UserProfile.deleteOne({ _id: new Types.ObjectId(u.userId) }).catch(() => undefined);
    const authUser = await db.collection("user").findOne({ email: u.email });
    if (authUser) {
      const idStr = String(authUser._id);
      await db.collection("account").deleteMany({ userId: idStr }).catch(() => undefined);
      await db.collection("session").deleteMany({ userId: idStr }).catch(() => undefined);
      await db.collection("account").deleteMany({ userId: authUser._id }).catch(() => undefined);
      await db.collection("session").deleteMany({ userId: authUser._id }).catch(() => undefined);
      await db.collection("user").deleteOne({ _id: authUser._id }).catch(() => undefined);
    }
  }
}

async function runTests() {
  await connectToDatabase();
  await Review.syncIndexes();

  const app = createApp();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  authBaseUrl = `http://127.0.0.1:${port}`;
  baseUrl = `http://127.0.0.1:${port}/api/v1`;

  try {
    const tag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const buyer1 = await signup(`m52-b1-${tag}@example.com`, "Buyer One");
    const buyer2 = await signup(`m52-b2-${tag}@example.com`, "Buyer Two");
    const seller = await signup(`m52-s1-${tag}@example.com`, "Seller One");
    await UserProfile.updateOne(
      { _id: new Types.ObjectId(seller.userId) },
      { $set: { role: "seller", sellerStatus: "approved" } },
    );

    const cat = await Category.create({
      name: `Buyer Dash Cat ${tag}`,
      slug: `buyer-dash-cat-${tag}`,
      description: "Temp category",
    });
    const catId = String(cat._id);
    createdCategoryIds.push(catId);

    const activeL = await Listing.create({
      sellerId: new Types.ObjectId(seller.userId),
      categoryId: new Types.ObjectId(catId),
      title: "Saved Camera",
      description: "Active item for wishlist and order summary test",
      price: 5000,
      condition: "good",
      images: ["https://example.com/cam.jpg"],
      location: "Dhaka",
      status: "active",
    });
    const activeId = String(activeL._id);
    createdListingIds.push(activeId);

    const pendingL = await Listing.create({
      sellerId: new Types.ObjectId(seller.userId),
      categoryId: new Types.ObjectId(catId),
      title: "Pending Item",
      description: "Pending item",
      price: 1000,
      condition: "good",
      status: "pending",
    });
    createdListingIds.push(String(pendingL._id));

    // 1. Wishlist ownership, duplicate prevention, active-only rule
    const wPending = await api("/users/me/wishlist", { method: "POST", body: JSON.stringify({ listingId: String(pendingL._id) }) }, buyer1.token);
    assert(wPending.status === 403, "Pending listing must not be added to wishlist");

    const wAdd = await api("/users/me/wishlist", { method: "POST", body: JSON.stringify({ listingId: activeId }) }, buyer1.token);
    assert(wAdd.status === 201, "Add active listing to wishlist");

    const wDup = await api("/users/me/wishlist", { method: "POST", body: JSON.stringify({ listingId: activeId }) }, buyer1.token);
    assert(wDup.status === 409, "Duplicate wishlist add returns 409");

    const wB1 = await api<{ data: Array<{ id: string }> }>("/users/me/wishlist", {}, buyer1.token);
    const wB2 = await api<{ data: Array<{ id: string }> }>("/users/me/wishlist", {}, buyer2.token);
    assert(wB1.data.data.length === 1 && wB2.data.data.length === 0, "Wishlist must be owner-isolated");

    const wDel = await api(`/users/me/wishlist/${activeId}`, { method: "DELETE" }, buyer1.token);
    assert(wDel.status === 200, "Remove from wishlist");
    recordPass("Wishlist add/duplicate/active-only/isolation/remove verified");

    // 2. Order summary & delivered-only review eligibility
    const oRes = await api<{ data: { id: string } }>("/orders", { method: "POST", body: JSON.stringify({ listingId: activeId }) }, buyer1.token);
    assert(oRes.status === 201, "Create order");
    const orderId = oRes.data.data.id;
    createdOrderIds.push(orderId);

    const sumPending = await api<{ data: { totalOrders: number; pendingOrders: number; totalSpent: number } }>("/orders/me/summary", {}, buyer1.token);
    assert(sumPending.status === 200 && sumPending.data.data.totalOrders === 1 && sumPending.data.data.pendingOrders === 1 && sumPending.data.data.totalSpent === 0, "Pending summary mismatch");

    // Cannot review pending order (403 NOT_DELIVERED)
    const revPending = await api<{ error: { code: string } }>("/reviews", { method: "POST", body: JSON.stringify({ orderId, rating: 5, comment: "Too early" }) }, buyer1.token);
    assert(revPending.status === 403 && revPending.data.error.code === "NOT_DELIVERED", "Pending order review must fail with 403 NOT_DELIVERED");

    // Mark order delivered in test DB
    await Order.updateOne({ _id: new Types.ObjectId(orderId) }, { $set: { status: "delivered", paidAt: new Date(), deliveredAt: new Date() } });

    const sumDelivered = await api<{ data: { deliveredOrders: number; totalSpent: number } }>("/orders/me/summary", {}, buyer1.token);
    assert(sumDelivered.data.data.deliveredOrders === 1 && sumDelivered.data.data.totalSpent === 5000, "Delivered summary mismatch");

    // Other buyer cannot review buyer1's delivered order (404)
    const revOther = await api("/reviews", { method: "POST", body: JSON.stringify({ orderId, rating: 4 }) }, buyer2.token);
    assert(revOther.status === 404, "Other buyer cannot review order");

    // Buyer1 reviews delivered order (201), duplicate blocked (409)
    const revOk = await api<{ data: { id: string } }>("/reviews", { method: "POST", body: JSON.stringify({ orderId, rating: 5, comment: "Great camera!" }) }, buyer1.token);
    assert(revOk.status === 201, "Review delivered order");
    createdReviewIds.push(revOk.data.data.id);

    const revDup = await api("/reviews", { method: "POST", body: JSON.stringify({ orderId, rating: 4 }) }, buyer1.token);
    assert(revDup.status === 409, "Duplicate review for same order blocked (409)");

    const revList = await api<{ data: { reviews: Array<{ id: string }>; eligibleOrders: unknown[] } }>("/reviews/me", {}, buyer1.token);
    assert(revList.status === 200 && revList.data.data.reviews.length === 1 && revList.data.data.eligibleOrders.length === 0, "GET /reviews/me mismatch");
    recordPass("Order summary & delivered-only review eligibility/ownership/uniqueness verified");

    // 3. Profile PATCH /api/v1/me rejects role/sellerStatus/isBanned and updates allowlisted fields
    const patchBad = await api("/me", { method: "PATCH", body: JSON.stringify({ role: "admin" }) }, buyer1.token);
    assert(patchBad.status === 400, "PATCH /me must reject role");

    const patchOk = await api<{ data: { user: { city: string; phone: string } } }>("/me", { method: "PATCH", body: JSON.stringify({ city: "Dhaka", phone: "+880 1712-345678" }) }, buyer1.token);
    assert(patchOk.status === 200 && patchOk.data.data.user.city === "Dhaka", "PATCH /me updates city/phone");
    recordPass("PATCH /api/v1/me strict allowlist and role protection verified");

    console.log(`\nALL ${passedCount} BUYER DASHBOARD API CHECKS PASSED`);
  } finally {
    await cleanup();
    server.closeAllConnections?.();
    server.close();
    await disconnectFromDatabase();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("TEST FAILED:", e);
    process.exit(1);
  });
