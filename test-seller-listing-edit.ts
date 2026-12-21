/**
 * Milestone 1 - seller listing editing (PATCH /api/v1/listings/:id).
 *
 * Covers the contract the dashboard edit form relies on:
 *   - only approved sellers may edit (buyers are rejected)
 *   - only the owning seller may edit (cross-seller edits are rejected)
 *   - only allowlisted fields are accepted (moderation fields are refused)
 *   - a rejected listing re-enters moderation when its owner edits it
 *   - the owner can read their own non-public listing (needed to prefill the form)
 *
 * Run: bun test-seller-listing-edit.ts
 * Requires the demo users from `bun run seed:demo`.
 */

import assert from "node:assert/strict";
import { Types } from "mongoose";
import { createApp } from "./src/app.ts";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose.ts";
import { Category } from "./src/models/category.ts";
import { Listing } from "./src/models/listing.ts";
import { UserProfile } from "./src/models/user.ts";

let passed = 0;
function pass(label: string) {
  passed += 1;
  console.log(`  PASS [${passed}]: ${label}`);
}

const DEMO_PASSWORD = "bechedaw123";

interface CreatedUser {
  email: string;
  profileId: Types.ObjectId;
  token: string;
}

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

/** Signs up a throwaway account and promotes it to an approved seller. */
async function createApprovedSeller(origin: string, label: string): Promise<CreatedUser> {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const email = `edit-${label}-${suffix}@bechedaw.test`;

  const signUpRes = await fetch(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: DEMO_PASSWORD, name: `Edit ${label} ${suffix}` }),
  });
  assert.equal(signUpRes.status, 200, `Signup failed for ${email}`);

  const profile = await UserProfile.findOneAndUpdate(
    { email },
    { $set: { role: "seller", sellerStatus: "approved" } },
    { returnDocument: "after" },
  ).lean();
  assert.ok(profile, `Profile missing for ${email}`);

  const token = await getBearerToken(origin, email);
  return { email, profileId: profile._id, token };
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
  const createdEmails: string[] = [];

  try {
    const category = await Category.findOne({}).select("_id").lean();
    assert.ok(category, "A category must exist (run `bun run seed:categories`)");

    const [buyerToken, adminToken] = await Promise.all([
      getBearerToken(origin, "buyer@bechedaw.com"),
      getBearerToken(origin, "admin@bechedaw.com"),
    ]);

    const owner = await createApprovedSeller(origin, "owner");
    const rival = await createApprovedSeller(origin, "rival");
    createdUserIds.push(owner.profileId, rival.profileId);
    createdEmails.push(owner.email, rival.email);

    /* ---------------------------------------------------------------- */
    /* Seller creates a listing (starts pending)                         */
    /* ---------------------------------------------------------------- */

    const createRes = await fetch(`${baseUrl}/listings`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Edit test listing",
        description: "Original description used by the listing edit test.",
        price: 5000,
        categoryId: category._id.toString(),
        condition: "good",
        images: ["https://example.com/original.jpg"],
        location: "Dhaka",
      }),
    });
    assert.equal(createRes.status, 201);
    const createBody = (await createRes.json()) as { data: { _id: string; status: string } };
    const listingId = createBody.data._id;
    createdListingIds.push(new Types.ObjectId(listingId));
    assert.equal(createBody.data.status, "pending");
    pass("Owner creates a pending listing");

    /* ---------------------------------------------------------------- */
    /* Guards                                                            */
    /* ---------------------------------------------------------------- */

    const buyerPatch = await fetch(`${baseUrl}/listings/${listingId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${buyerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Buyer hijack" }),
    });
    assert.equal(buyerPatch.status, 403, "A buyer must not edit listings");
    pass("Buyer without an approved seller account cannot edit (403)");

    const rivalPatch = await fetch(`${baseUrl}/listings/${listingId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${rival.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Rival hijack" }),
    });
    assert.equal(rivalPatch.status, 403, "Another seller must not edit the listing");
    pass("Another approved seller cannot edit a listing they do not own (403)");

    const rivalRead = await fetch(`${baseUrl}/listings/${listingId}`, {
      headers: { Authorization: `Bearer ${rival.token}` },
    });
    assert.equal(rivalRead.status, 404, "Non-owners must not read a non-public listing");
    pass("Another seller cannot read the pending listing (404)");

    const ownerRead = await fetch(`${baseUrl}/listings/${listingId}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(ownerRead.status, 200, "The owner must be able to read their listing");
    const ownerReadBody = (await ownerRead.json()) as {
      data: { title: string; description: string; price: number; status: string; images: string[] };
    };
    assert.equal(ownerReadBody.data.title, "Edit test listing");
    assert.equal(ownerReadBody.data.status, "pending");
    assert.equal(ownerReadBody.data.price, 5000);
    pass("Owner can read their own pending listing for the edit form");

    /* ---------------------------------------------------------------- */
    /* Owner edit                                                        */
    /* ---------------------------------------------------------------- */

    const ownerPatch = await fetch(`${baseUrl}/listings/${listingId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Edit test listing (updated)",
        description: "Updated description written by the seller edit form.",
        price: 6500,
        condition: "like_new",
        images: ["https://example.com/updated-a.jpg", "https://example.com/updated-b.jpg"],
        location: "Dhaka, Dhanmondi",
      }),
    });
    assert.equal(ownerPatch.status, 200);
    const patchBody = (await ownerPatch.json()) as { data: Record<string, unknown> };
    assert.equal(patchBody.data.title, "Edit test listing (updated)");
    assert.equal(patchBody.data.price, 6500);
    assert.equal(patchBody.data.condition, "like_new");
    assert.equal(patchBody.data.location, "Dhaka, Dhanmondi");
    assert.equal(patchBody.data.status, "pending", "Pending listings stay pending");
    assert.deepEqual(patchBody.data.images, [
      "https://example.com/updated-a.jpg",
      "https://example.com/updated-b.jpg",
    ]);
    pass("Owner updates allowed fields and the listing stays pending");

    const forbiddenFieldPatch = await fetch(`${baseUrl}/listings/${listingId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "active" }),
    });
    assert.equal(forbiddenFieldPatch.status, 400, "Moderation fields must be refused");
    pass("Server-managed fields (status) are rejected with 400");

    const emptyPatch = await fetch(`${baseUrl}/listings/${listingId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);
    pass("Empty update payload is rejected with 400");

    /* ---------------------------------------------------------------- */
    /* Rejected listing re-enters moderation on edit                     */
    /* ---------------------------------------------------------------- */

    const rejectRes = await fetch(`${baseUrl}/admin/listings/${listingId}/reject`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reason: "Photos do not show the actual item" }),
    });
    assert.equal(rejectRes.status, 200, "Admin must be able to reject the listing");

    const rejectedDoc = await Listing.findById(listingId).lean();
    assert.equal(rejectedDoc?.status, "rejected");
    assert.ok(rejectedDoc?.rejectionReason);
    pass("Admin rejects the listing");

    const resubmitRes = await fetch(`${baseUrl}/listings/${listingId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${owner.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        description: "Rewritten description with the real product photos attached.",
        images: ["https://example.com/resubmitted.jpg"],
      }),
    });
    assert.equal(resubmitRes.status, 200);
    const resubmitBody = (await resubmitRes.json()) as {
      data: { status: string; rejectionReason: string | null };
    };
    assert.equal(resubmitBody.data.status, "pending", "Editing a rejected listing resubmits it");
    assert.equal(resubmitBody.data.rejectionReason, null, "The rejection reason is cleared");

    const afterDoc = await Listing.findById(listingId).lean();
    assert.equal(afterDoc?.status, "pending");
    assert.equal(afterDoc?.rejectionReason, null);
    pass("Editing a rejected listing returns it to the pending moderation queue");

    // A stranger still cannot see it again now that it is pending.
    const rivalReadAgain = await fetch(`${baseUrl}/listings/${listingId}`, {
      headers: { Authorization: `Bearer ${rival.token}` },
    });
    assert.equal(rivalReadAgain.status, 404);
    pass("Resubmitted listing stays hidden from other sellers");

    console.log(`\nAll ${passed} seller listing edit tests passed.`);
  } finally {
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    if (createdUserIds.length > 0) {
      await UserProfile.deleteMany({ _id: { $in: createdUserIds } });
    }
    const db = getMongooseConnection().db;
    if (db) {
      for (const email of createdEmails) {
        const authUser = await db
          .collection("user")
          .findOne({ email }, { projection: { id: 1 } });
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
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
