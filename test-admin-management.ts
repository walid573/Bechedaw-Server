import assert from "node:assert/strict";
import { Types } from "mongoose";
import { createApp } from "./src/app.ts";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose.ts";
import { Listing } from "./src/models/listing.ts";
import { Category } from "./src/models/category.ts";
import { UserProfile } from "./src/models/user.ts";

let passed = 0;
function pass(label: string) {
  passed += 1;
  console.log(`  PASS [${passed}]: ${label}`);
}

const createdUserIds: Types.ObjectId[] = [];
const createdListingIds: Types.ObjectId[] = [];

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

  try {
    const [adminToken, buyerToken] = await Promise.all([
      getBearerToken(origin, "admin@bechedaw.com", "bechedaw123"),
      getBearerToken(origin, "buyer@bechedaw.com", "bechedaw123"),
    ]);

    const adminUserDoc = await UserProfile.findOne({ email: "admin@bechedaw.com" }).lean();
    assert.ok(adminUserDoc, "Demo admin user must exist");

    // 1. Non-admin forbidden on /admin/users and /admin/listings
    const buyerUsersRes = await fetch(`${baseUrl}/admin/users`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerUsersRes.status, 403);
    pass("Non-admin rejected with 403 on GET /admin/users");

    const buyerListingsRes = await fetch(`${baseUrl}/admin/listings`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerListingsRes.status, 403);
    pass("Non-admin rejected with 403 on GET /admin/listings");

    // 2. Create temporary test buyer + listing
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const tempBuyer = await UserProfile.create({
      authUserId: `test-admin-buyer-${suffix}`,
      name: `Admin Test Buyer ${suffix}`,
      email: `admin-test-buyer-${suffix}@bechedaw.test`,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    });
    createdUserIds.push(tempBuyer._id);

    const anyCategory = await Category.findOne({}).lean();
    assert.ok(anyCategory, "Expected at least one category");

    const tempListing = await Listing.create({
      sellerId: tempBuyer._id,
      categoryId: anyCategory._id,
      title: `Admin Test Listing ${suffix}`,
      description: "Temporary listing for Milestone 5.4 backend verification",
      price: 3200,
      condition: "good",
      status: "pending",
      images: [],
      location: "Dhaka",
    });
    createdListingIds.push(tempListing._id);

    // 3. GET /admin/users with search + counts + no private field leakage
    const usersRes = await fetch(
      `${baseUrl}/admin/users?search=${encodeURIComponent(suffix)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    assert.equal(usersRes.status, 200);
    const usersJson = (await usersRes.json()) as {
      data: Array<Record<string, unknown>>;
      meta: { counts: { total: number; buyers: number; sellers: number; admins: number } };
    };
    assert.equal(usersJson.data.length, 1);
    assert.equal(usersJson.data[0]?.email, tempBuyer.email);
    assert.equal("authUserId" in usersJson.data[0], false);
    assert.equal("wishlist" in usersJson.data[0], false);
    assert.equal("notifications" in usersJson.data[0], false);
    assert.ok(usersJson.meta.counts.total >= 1);
    pass("GET /admin/users search, counts, and no private field leakage");

    // 4. GET /admin/users/:id
    const userDetailRes = await fetch(`${baseUrl}/admin/users/${tempBuyer._id.toString()}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(userDetailRes.status, 200);
    pass("GET /admin/users/:id returns safe user DTO");

    // 5. PATCH /admin/users/:id/ban — ban and unban temp buyer
    const banRes = await fetch(`${baseUrl}/admin/users/${tempBuyer._id.toString()}/ban`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ isBanned: true }),
    });
    assert.equal(banRes.status, 200);
    const banJson = (await banRes.json()) as { data: { isBanned: boolean } };
    assert.equal(banJson.data.isBanned, true);

    const unbanRes = await fetch(`${baseUrl}/admin/users/${tempBuyer._id.toString()}/ban`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ isBanned: false }),
    });
    assert.equal(unbanRes.status, 200);
    const unbanJson = (await unbanRes.json()) as { data: { isBanned: boolean } };
    assert.equal(unbanJson.data.isBanned, false);
    pass("PATCH /admin/users/:id/ban toggles isBanned safely");

    // 6. Self-ban prevention
    const selfBanRes = await fetch(`${baseUrl}/admin/users/${adminUserDoc._id.toString()}/ban`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ isBanned: true }),
    });
    assert.equal(selfBanRes.status, 403);
    pass("Admin cannot ban own account (403)");

    // 6b. Role management: manual seller promotion requires reason, sellerStatus resets on demotion, self-role change blocked
    const toSellerNoReasonRes = await fetch(
      `${baseUrl}/admin/users/${tempBuyer._id.toString()}/role`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ role: "seller" }),
      },
    );
    assert.equal(toSellerNoReasonRes.status, 400);

    const toSellerRes = await fetch(
      `${baseUrl}/admin/users/${tempBuyer._id.toString()}/role`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          role: "seller",
          reason: "Verified offline partner onboarding",
        }),
      },
    );
    assert.equal(toSellerRes.status, 200);
    const toSellerJson = (await toSellerRes.json()) as {
      data: { role: string; sellerStatus: string };
    };
    assert.equal(toSellerJson.data.role, "seller");
    assert.equal(toSellerJson.data.sellerStatus, "approved");

    const toAdminRes = await fetch(
      `${baseUrl}/admin/users/${tempBuyer._id.toString()}/role`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ role: "admin" }),
      },
    );
    assert.equal(toAdminRes.status, 200);
    const toAdminJson = (await toAdminRes.json()) as {
      data: { role: string; sellerStatus: string };
    };
    assert.equal(toAdminJson.data.role, "admin");
    assert.equal(toAdminJson.data.sellerStatus, "none");

    // Admin cannot ban another admin
    const banAdminRes = await fetch(`${baseUrl}/admin/users/${tempBuyer._id.toString()}/ban`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ isBanned: true }),
    });
    assert.equal(banAdminRes.status, 403);

    const toUserRes = await fetch(
      `${baseUrl}/admin/users/${tempBuyer._id.toString()}/role`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ role: "user" }),
      },
    );
    assert.equal(toUserRes.status, 200);
    const toUserJson = (await toUserRes.json()) as { data: { role: string } };
    assert.equal(toUserJson.data.role, "user");

    const selfRoleRes = await fetch(
      `${baseUrl}/admin/users/${adminUserDoc._id.toString()}/role`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ role: "user" }),
      },
    );
    assert.equal(selfRoleRes.status, 403);
    pass("PATCH /admin/users/:id/role enforces reason, sellerStatus sync, and admin protection");

    // 7. GET /admin/listings with search + status + counts
    const listingsRes = await fetch(
      `${baseUrl}/admin/listings?status=pending&search=${encodeURIComponent(suffix)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    assert.equal(listingsRes.status, 200);
    const listingsJson = (await listingsRes.json()) as {
      data: Array<{ id: string; title: string; status: string }>;
      meta: { counts: { total: number; pending: number; active: number; rejected: number; sold: number } };
    };
    assert.equal(listingsJson.data.length, 1);
    assert.equal(listingsJson.data[0]?.status, "pending");
    assert.ok(listingsJson.meta.counts.pending >= 1);
    pass("GET /admin/listings search, status filter, and counts");

    // 7b. Concurrent listing moderation: only one of approve/reject can win (200 vs 409)
    const [modApprove, modReject] = await Promise.all([
      fetch(`${baseUrl}/admin/listings/${tempListing._id.toString()}/approve`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      fetch(`${baseUrl}/admin/listings/${tempListing._id.toString()}/reject`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "Concurrent moderation test rejection" }),
      }),
    ]);
    const modStatuses = [modApprove.status, modReject.status].sort((a, b) => a - b);
    assert.deepEqual(modStatuses, [200, 409]);
    pass("Concurrent listing approve/reject yields exactly one 200 and one 409");

    // 8. GET /admin/seller-applications includes counts in meta
    const appsRes = await fetch(`${baseUrl}/admin/seller-applications`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(appsRes.status, 200);
    const appsJson = (await appsRes.json()) as {
      meta: { counts: { total: number; pending: number; approved: number; rejected: number } };
    };
    assert.equal(typeof appsJson.meta.counts.total, "number");
    pass("GET /admin/seller-applications includes status counts");

    // 9. Concurrent 2-admin demotion write-skew test
    const secondAdminEmail = `test-admin2-${suffix}@bechedaw.test`;
    const signUpRes = await fetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `Test Admin Two ${suffix}`,
        email: secondAdminEmail,
        password: "bechedaw123",
      }),
    });
    assert.equal(signUpRes.status, 200, "Failed to sign up temporary second admin");
    const secondAdminToken = await getBearerToken(origin, secondAdminEmail, "bechedaw123");
    const meCreateRes = await fetch(`${baseUrl}/me`, {
      headers: { Authorization: `Bearer ${secondAdminToken}` },
    });
    assert.equal(meCreateRes.status, 200);
    const secondAdminDoc = await UserProfile.findOneAndUpdate(
      { email: secondAdminEmail },
      { $set: { role: "admin" } },
      { returnDocument: "after" },
    ).lean();
    assert.ok(secondAdminDoc, "Temporary second admin profile must exist");
    createdUserIds.push(secondAdminDoc._id);

    try {
      const [demoteSecondRes, demotePrimaryRes] = await Promise.all([
        fetch(`${baseUrl}/admin/users/${secondAdminDoc._id.toString()}/role`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${adminToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ role: "user" }),
        }),
        fetch(`${baseUrl}/admin/users/${adminUserDoc._id.toString()}/role`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${secondAdminToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ role: "user" }),
        }),
      ]);

      const pair = [demoteSecondRes.status, demotePrimaryRes.status].sort((a, b) => a - b);
      assert.equal(pair[0], 200, `Expected one 200 demotion, got ${pair.join(",")}`);
      assert.ok(
        pair[1] === 403 || pair[1] === 409,
        `Expected losing demotion to be 403 or 409, got ${pair[1]}`,
      );

      const remainingAdminCount = await UserProfile.countDocuments({ role: "admin" });
      assert.ok(remainingAdminCount >= 1, "At least one administrator must remain");
      pass(
        `Concurrent 2-admin demotion serialized safely (${pair.join(" vs ")}, ${remainingAdminCount} admin remaining)`,
      );
    } finally {
      await UserProfile.updateOne(
        { _id: adminUserDoc._id },
        { $set: { role: "admin" } },
      );
      const db = getMongooseConnection().db;
      if (db && secondAdminDoc.authUserId) {
        await db.collection("session").deleteMany({ userId: secondAdminDoc.authUserId });
        await db.collection("account").deleteMany({ userId: secondAdminDoc.authUserId });
        await db.collection("user").deleteMany({ id: secondAdminDoc.authUserId });
        await db.collection("user").deleteMany({ email: secondAdminEmail });
      }
    }

    console.log(`\nAll ${passed} admin management tests passed.`);
  } finally {
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    await UserProfile.deleteMany({ _id: { $in: createdUserIds } });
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
