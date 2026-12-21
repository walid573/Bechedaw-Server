/**
 * Milestone 2 - admin seller management (GET /api/v1/admin/sellers).
 *
 * Covers RBAC, the combined view (approved sellers + pending and rejected
 * applicants), business-name lookup, listing-count aggregation, search across
 * name/email/business name, status/ban filters, pagination and counts, plus
 * regression coverage for the reused mutation endpoints (application
 * approve/reject, ban, promotion) and last-admin protection.
 *
 * Run: bun test-admin-sellers.ts
 * Requires the demo users from `bun run seed:demo`.
 */

import assert from "node:assert/strict";
import { Types } from "mongoose";
import { createApp } from "./src/app.ts";
import {
  connectToDatabase,
  disconnectFromDatabase,
} from "./src/config/mongoose.ts";
import { Listing } from "./src/models/listing.ts";
import { Category } from "./src/models/category.ts";
import { SellerApplication } from "./src/models/seller-application.ts";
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

interface SellerRow {
  id: string;
  name: string;
  email: string;
  role: string;
  sellerStatus: string;
  isBanned: boolean;
  listingCount: number;
  application: {
    id: string;
    status: string;
    businessName: string | null;
    businessDescription: string | null;
    city: string | null;
    reason: string | null;
  } | null;
}

interface SellerListBody {
  success: boolean;
  data: SellerRow[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: {
      total: number;
      approved: number;
      pending: number;
      rejected: number;
      banned: number;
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
  const createdUserIds: Types.ObjectId[] = [];
  const createdApplicationIds: Types.ObjectId[] = [];
  const createdEmails: string[] = [];

  /** Signs up a throwaway account and returns its marketplace profile. */
  async function createUser(label: string, role: string, sellerStatus: string) {
    const suffix = `${Date.now()}-${label}-${Math.floor(Math.random() * 100000)}`;
    const email = `sellers-${label}-${suffix}@bechedaw.test`;
    const signUp = await fetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: DEMO_PASSWORD,
        name: `Sellers ${label} ${suffix}`,
      }),
    });
    assert.equal(signUp.status, 200, `Signup failed for ${email}`);

    const profile = await UserProfile.findOneAndUpdate(
      { email },
      { $set: { role, sellerStatus } },
      { returnDocument: "after" },
    ).lean();
    assert.ok(profile, `Profile missing for ${email}`);
    createdUserIds.push(profile._id);
    createdEmails.push(email);
    return { email, profile, token: await getBearerToken(origin, email), suffix };
  }

  try {
    const [adminToken, buyerToken] = await Promise.all([
      getBearerToken(origin, "admin@bechedaw.com"),
      getBearerToken(origin, "buyer@bechedaw.com"),
    ]);

    /* ---------------------------------------------------------------- */
    /* Fixtures                                                          */
    /* ---------------------------------------------------------------- */

    const approved = await createUser("approved", "seller", "approved");
    const pending = await createUser("pending", "user", "pending");
    const rejected = await createUser("rejected", "user", "rejected");

    const pendingApplication = await SellerApplication.create({
      userId: pending.profile._id,
      status: "pending",
      data: {
        businessName: `Gadget Bazaar ${pending.suffix}`,
        businessDescription: "Sells refurbished gadgets with a warranty.",
        phone: "+8801700000001",
        city: "Dhaka",
        introduction: "Long-time gadget enthusiast.",
        motivation: "Turn a hobby into a small business.",
      },
      submittedAt: new Date(),
    });
    createdApplicationIds.push(pendingApplication._id);

    const rejectedApplication = await SellerApplication.create({
      userId: rejected.profile._id,
      status: "rejected",
      data: {
        businessName: `Quick Flip ${rejected.suffix}`,
        businessDescription: "General reselling.",
        phone: "+8801700000002",
        city: "Sylhet",
        introduction: "New seller.",
        motivation: "Extra income.",
      },
      reason: "Incomplete business details",
      submittedAt: new Date(),
      reviewedAt: new Date(),
    });
    createdApplicationIds.push(rejectedApplication._id);

    const category = await Category.findOne({}).select("_id").lean();
    assert.ok(category, "A seeded category must exist");
    const listing = await Listing.create({
      sellerId: approved.profile._id,
      categoryId: category._id,
      title: `Seller listing ${approved.suffix}`,
      description: "Listing used to verify the seller listing count.",
      price: 2500,
      condition: "good",
      images: [],
    });
    createdListingIds.push(listing._id);

    /* ---------------------------------------------------------------- */
    /* RBAC                                                              */
    /* ---------------------------------------------------------------- */

    const anon = await fetch(`${baseUrl}/admin/sellers`);
    assert.equal(anon.status, 401);
    pass("Unauthenticated request rejected with 401");

    const buyerList = await fetch(`${baseUrl}/admin/sellers`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerList.status, 403);
    pass("Buyer rejected with 403");

    /* ---------------------------------------------------------------- */
    /* Combined view                                                     */
    /* ---------------------------------------------------------------- */

    const listRes = await fetch(`${baseUrl}/admin/sellers?limit=100`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()) as SellerListBody;
    assert.equal(list.success, true);

    const approvedRow = list.data.find((row) => row.id === String(approved.profile._id));
    const pendingRow = list.data.find((row) => row.id === String(pending.profile._id));
    const rejectedRow = list.data.find((row) => row.id === String(rejected.profile._id));
    assert.ok(approvedRow, "Approved seller must be listed");
    assert.ok(pendingRow, "Pending applicant must be listed");
    assert.ok(rejectedRow, "Rejected applicant must be listed");

    assert.equal(approvedRow.role, "seller");
    assert.equal(approvedRow.sellerStatus, "approved");
    assert.equal(approvedRow.listingCount, 1, "Listing count must come from aggregation");
    assert.equal(approvedRow.application, null, "Manually approved sellers may have no application");

    assert.equal(pendingRow.role, "user", "Pending applicants are user accounts, not sellers");
    assert.equal(pendingRow.sellerStatus, "pending");
    assert.equal(pendingRow.listingCount, 0);
    assert.equal(pendingRow.application?.businessName, `Gadget Bazaar ${pending.suffix}`);
    assert.equal(pendingRow.application?.status, "pending");
    assert.ok(pendingRow.application?.id, "Application id must be exposed for reuse");

    assert.equal(rejectedRow.sellerStatus, "rejected");
    assert.equal(rejectedRow.application?.reason, "Incomplete business details");
    assert.equal(rejectedRow.application?.businessName, `Quick Flip ${rejected.suffix}`);
    pass("Combined view distinguishes sellers from pending and rejected applicants");

    // DTO privacy: no authUserId, wishlist or notifications anywhere.
    const leakText = JSON.stringify(list);
    assert.ok(!leakText.includes("authUserId"));
    assert.ok(!leakText.includes("wishlist"));
    assert.ok(!leakText.includes("notifications"));
    pass("DTOs never expose private user fields");

    /* ---------------------------------------------------------------- */
    /* Filters, search, pagination                                       */
    /* ---------------------------------------------------------------- */

    const pendingOnly = await fetch(`${baseUrl}/admin/sellers?sellerStatus=pending&limit=100`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const pendingList = (await pendingOnly.json()) as SellerListBody;
    assert.ok(pendingList.data.length >= 1);
    assert.ok(pendingList.data.every((row) => row.sellerStatus === "pending"));
    assert.ok(pendingList.data.every((row) => row.role === "user"));
    pass("Pending filter returns only pending applicants");

    const approvedOnly = await fetch(`${baseUrl}/admin/sellers?sellerStatus=approved&limit=100`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const approvedList = (await approvedOnly.json()) as SellerListBody;
    assert.ok(approvedList.data.length >= 1);
    assert.ok(approvedList.data.every((row) => row.role === "seller"));
    pass("Approved filter returns only seller accounts");

    const businessSearch = await fetch(
      `${baseUrl}/admin/sellers?search=${encodeURIComponent(`Gadget Bazaar ${pending.suffix}`)}&limit=100`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    const businessList = (await businessSearch.json()) as SellerListBody;
    assert.equal(businessList.data.length, 1);
    assert.ok(businessList.data[0], "business search returned a row");
    assert.equal(businessList.data[0].id, String(pending.profile._id));
    pass("Search matches the joined business name");

    const emailSearch = await fetch(
      `${baseUrl}/admin/sellers?search=${encodeURIComponent(approved.email)}&limit=100`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    const emailList = (await emailSearch.json()) as SellerListBody;
    assert.equal(emailList.data.length, 1);
    assert.ok(emailList.data[0], "email search returned a row");
    assert.equal(emailList.data[0].id, String(approved.profile._id));
    pass("Search matches email");

    const pageRes = await fetch(`${baseUrl}/admin/sellers?page=1&limit=1`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const page = (await pageRes.json()) as SellerListBody;
    assert.equal(page.data.length, 1);
    assert.ok(page.meta.totalPages >= 2);
    assert.equal(page.meta.hasNext, true);
    pass("Pagination enforces the limit");

    assert.ok(list.meta.counts.pending >= 1);
    assert.ok(list.meta.counts.approved >= 1);
    assert.ok(list.meta.counts.rejected >= 1);
    pass("Status counts computed server-side");

    /* ---------------------------------------------------------------- */
    /* Reused mutations                                                  */
    /* ---------------------------------------------------------------- */

    // Approve the pending application through the existing endpoint.
    const approve = await fetch(
      `${baseUrl}/admin/seller-applications/${pendingRow.application?.id}/approve`,
      { method: "PATCH", headers: { Authorization: `Bearer ${adminToken}` } },
    );
    assert.equal(approve.status, 200);

    const afterApprove = await fetch(`${baseUrl}/admin/sellers?limit=100`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const afterApproveList = (await afterApprove.json()) as SellerListBody;
    const promoted = afterApproveList.data.find(
      (row) => row.id === String(pending.profile._id),
    );
    assert.ok(promoted, "Promoted account must remain visible");
    assert.equal(promoted.role, "seller");
    assert.equal(promoted.sellerStatus, "approved");
    assert.equal(promoted.application?.status, "approved");
    pass("Approving via the existing endpoint promotes the applicant (regression)");

    // Ban the newly approved seller through the existing endpoint.
    const ban = await fetch(`${baseUrl}/admin/users/${promoted.id}/ban`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ isBanned: true }),
    });
    assert.equal(ban.status, 200);

    const bannedOnly = await fetch(`${baseUrl}/admin/sellers?sellerStatus=approved&isBanned=true&limit=100`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const bannedList = (await bannedOnly.json()) as SellerListBody;
    assert.ok(
      bannedList.data.some((row) => row.id === promoted.id && row.isBanned === true),
      "Banned seller must appear under the isBanned filter",
    );
    assert.ok(bannedList.meta.counts.banned >= 1);
    pass("Ban via the existing endpoint is reflected in the list (regression)");

    // Unban again to leave clean state.
    const unban = await fetch(`${baseUrl}/admin/users/${promoted.id}/ban`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ isBanned: false }),
    });
    assert.equal(unban.status, 200);

    // Last-admin protection regression: the only admin cannot be demoted.
    const adminDoc = await UserProfile.findOne({ email: "admin@bechedaw.com" }).lean();
    assert.ok(adminDoc, "Demo admin must exist");
    const demote = await fetch(`${baseUrl}/admin/users/${String(adminDoc._id)}/role`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "user" }),
    });
    assert.ok(
      demote.status === 403 || demote.status === 409,
      `Expected 403/409 for last-admin demotion, got ${demote.status}`,
    );
    const adminCount = await UserProfile.countDocuments({ role: "admin" });
    assert.ok(adminCount >= 1);
    pass("Last-admin protection still enforced (regression)");

    // Sellers page never mutates: there is no PATCH/DELETE on /admin/sellers.
    const forbiddenPatch = await fetch(`${baseUrl}/admin/sellers/${promoted.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sellerStatus: "approved" }),
    });
    assert.ok(forbiddenPatch.status === 404 || forbiddenPatch.status === 405);
    pass("Read-only seller list (mutations stay in their existing endpoints)");

    console.log(`\nAll ${passed} admin seller tests passed.`);
  } finally {
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    if (createdApplicationIds.length > 0) {
      await SellerApplication.deleteMany({ _id: { $in: createdApplicationIds } });
    }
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
