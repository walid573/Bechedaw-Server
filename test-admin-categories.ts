/**
 * Milestone 2 - admin category management (GET/POST/PATCH/DELETE
 * /api/v1/admin/categories).
 *
 * Covers RBAC, CRUD, duplicate name/slug rejection, slug generation,
 * reference-safe deletion (listings + child categories), search, pagination
 * and the listing-count aggregation.
 *
 * Run: bun test-admin-categories.ts
 * Requires the demo users from `bun run seed:demo`.
 */

import assert from "node:assert/strict";
import { Types } from "mongoose";
import { createApp } from "./src/app.ts";
import {
  connectToDatabase,
  disconnectFromDatabase,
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

interface CategoryDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  listingCount: number;
  childCategoryCount: number;
}

interface ListBody {
  success: boolean;
  data: CategoryDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: { total: number; deletable: number; inUse: number };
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

  const createdCategoryIds: Types.ObjectId[] = [];
  const createdListingIds: Types.ObjectId[] = [];
  const createdUserIds: Types.ObjectId[] = [];
  const createdEmails: string[] = [];

  try {
    const [adminToken, buyerToken] = await Promise.all([
      getBearerToken(origin, "admin@bechedaw.com"),
      getBearerToken(origin, "buyer@bechedaw.com"),
    ]);

    // An approved seller is also not an admin.
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const sellerEmail = `cat-seller-${suffix}@bechedaw.test`;
    const signUp = await fetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: sellerEmail,
        password: DEMO_PASSWORD,
        name: `Category Seller ${suffix}`,
      }),
    });
    assert.equal(signUp.status, 200, "Test seller signup failed");
    const sellerDoc = await UserProfile.findOneAndUpdate(
      { email: sellerEmail },
      { $set: { role: "seller", sellerStatus: "approved" } },
      { returnDocument: "after" },
    ).lean();
    assert.ok(sellerDoc, "Test seller profile missing");
    createdUserIds.push(sellerDoc._id);
    createdEmails.push(sellerEmail);
    const sellerToken = await getBearerToken(origin, sellerEmail);

    /* ---------------------------------------------------------------- */
    /* RBAC                                                              */
    /* ---------------------------------------------------------------- */

    const anon = await fetch(`${baseUrl}/admin/categories`);
    assert.equal(anon.status, 401);
    pass("Unauthenticated request rejected with 401");

    const buyerList = await fetch(`${baseUrl}/admin/categories`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerList.status, 403);
    const buyerCreate = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${buyerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Sneaky category" }),
    });
    assert.equal(buyerCreate.status, 403);
    pass("Buyer rejected with 403 on list and create");

    const sellerList = await fetch(`${baseUrl}/admin/categories`, {
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(sellerList.status, 403);
    pass("Approved seller rejected with 403");

    /* ---------------------------------------------------------------- */
    /* List                                                              */
    /* ---------------------------------------------------------------- */

    const listRes = await fetch(`${baseUrl}/admin/categories`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()) as ListBody;
    assert.equal(list.success, true);
    assert.ok(Array.isArray(list.data));
    assert.ok(list.data.length > 0, "Seeded categories must exist");
    for (const category of list.data) {
      assert.ok(category.id);
      assert.ok(category.name);
      assert.ok(category.slug);
      assert.equal(typeof category.listingCount, "number");
      assert.equal(typeof category.childCategoryCount, "number");
      assert.ok(!("authUserId" in category), "DTO must not leak private fields");
    }
    assert.ok(list.meta.counts.total >= list.data.length);
    assert.ok(list.meta.counts.deletable >= 0 && list.meta.counts.inUse >= 0);
    pass("Admin list returns seeded categories with reference counts");

    /* ---------------------------------------------------------------- */
    /* Create                                                            */
    /* ---------------------------------------------------------------- */

    const unique = `Audit Cat ${suffix}`;

    const createRes = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: unique, description: "Created by the audit test" }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { data: CategoryDto };
    createdCategoryIds.push(new Types.ObjectId(created.data.id));
    assert.equal(created.data.name, unique);
    assert.match(created.data.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.equal(created.data.listingCount, 0);
    pass("Create generates a URL-safe slug from the name");

    const explicitRes = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: `${unique} Two`, slug: `explicit-${suffix}` }),
    });
    assert.equal(explicitRes.status, 201);
    const explicit = (await explicitRes.json()) as { data: CategoryDto };
    createdCategoryIds.push(new Types.ObjectId(explicit.data.id));
    assert.equal(explicit.data.slug, `explicit-${suffix}`);
    pass("Create honours an explicit slug");

    // Duplicates
    const dupName = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: unique.toLowerCase() }),
    });
    assert.equal(dupName.status, 409);
    pass("Duplicate name (case-insensitive) rejected with 409");

    const dupSlug = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: `${unique} Three`, slug: `explicit-${suffix}` }),
    });
    assert.equal(dupSlug.status, 409);
    pass("Duplicate slug rejected with 409");

    const tooShort = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "ab" }),
    });
    assert.equal(tooShort.status, 400);
    pass("Name shorter than 3 characters rejected with 400");

    const unknownField = await fetch(`${baseUrl}/admin/categories`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: `${unique} Four`, isActive: true }),
    });
    assert.equal(unknownField.status, 400);
    pass("Unknown writable fields rejected with 400 (strict body)");

    /* ---------------------------------------------------------------- */
    /* Update                                                            */
    /* ---------------------------------------------------------------- */

    const rename = await fetch(`${baseUrl}/admin/categories/${created.data.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: `${unique} Renamed` }),
    });
    assert.equal(rename.status, 200);
    const renamed = (await rename.json()) as { data: CategoryDto };
    assert.equal(renamed.data.name, `${unique} Renamed`);
    pass("Rename succeeds");

    const slugChange = await fetch(`${baseUrl}/admin/categories/${created.data.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ slug: `renamed-${suffix}` }),
    });
    assert.equal(slugChange.status, 200);
    const slugged = (await slugChange.json()) as { data: CategoryDto };
    assert.equal(slugged.data.slug, `renamed-${suffix}`);
    pass("Slug edit succeeds with validation");

    const slugDup = await fetch(`${baseUrl}/admin/categories/${created.data.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ slug: `explicit-${suffix}` }),
    });
    assert.equal(slugDup.status, 409);
    pass("Slug edit to an existing slug rejected with 409");

    const emptyPatch = await fetch(`${baseUrl}/admin/categories/${created.data.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);
    pass("Empty update payload rejected with 400");

    const missing = await fetch(`${baseUrl}/admin/categories/${new Types.ObjectId()}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ghost category" }),
    });
    assert.equal(missing.status, 404);
    pass("Updating an unknown category returns 404");

    /* ---------------------------------------------------------------- */
    /* Reference counts + safe deletion                                  */
    /* ---------------------------------------------------------------- */

    const sellerId = sellerDoc._id;
    const listing = await Listing.create({
      sellerId,
      categoryId: created.data.id,
      title: "Category reference listing",
      description: "Listing used to verify category delete protection.",
      price: 1000,
      condition: "good",
      images: [],
    });
    createdListingIds.push(listing._id);

    // There is intentionally no GET-by-id route; the list is the read surface.
    const afterListing = await fetch(
      `${baseUrl}/admin/categories?search=${encodeURIComponent(`${unique} Renamed`)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    const afterListingBody = (await afterListing.json()) as { data: CategoryDto[] };
    const refreshed = afterListingBody.data.find((c) => c.id === created.data.id);
    assert.ok(refreshed, "Edited category must appear in search results");
    assert.equal(refreshed.listingCount, 1);
    pass("Listing count aggregation reflects a new listing");

    const deleteWithListing = await fetch(`${baseUrl}/admin/categories/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteWithListing.status, 409);
    const deleteWithListingBody = (await deleteWithListing.json()) as { message: string };
    assert.ok(deleteWithListingBody.message.includes("1 listing"));
    pass("Deleting a referenced category is rejected with 409");

    // Child category reference
    const child = await Category.create({
      name: `${unique} Child`,
      slug: `child-${suffix}`,
      parentId: created.data.id,
    });
    createdCategoryIds.push(child._id);

    const deleteWithChild = await fetch(`${baseUrl}/admin/categories/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteWithChild.status, 409);
    const childBody = (await deleteWithChild.json()) as { message: string };
    assert.ok(childBody.message.includes("child"));
    pass("Deleting a category with children is rejected with 409");

    // Still intact after both refused deletions.
    const stillThere = await Category.findById(created.data.id).lean();
    assert.ok(stillThere, "Refused deletions must not remove the category");
    const stillListings = await Listing.countDocuments({ categoryId: created.data.id });
    assert.equal(stillListings, 1, "Listings must never be reassigned or deleted");
    pass("Refused deletion leaves listings and children untouched");

    /* ---------------------------------------------------------------- */
    /* Successful delete of a clean category                             */
    /* ---------------------------------------------------------------- */

    const deleteClean = await fetch(`${baseUrl}/admin/categories/${explicit.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteClean.status, 200);
    const gone = await Category.findById(explicit.data.id).lean();
    assert.equal(gone, null);
    pass("Unreferenced category deletes successfully");

    const deleteMissing = await fetch(`${baseUrl}/admin/categories/${explicit.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteMissing.status, 404);
    pass("Deleting an already-deleted category returns 404");

    /* ---------------------------------------------------------------- */
    /* Search + pagination                                               */
    /* ---------------------------------------------------------------- */

    const searchRes = await fetch(
      `${baseUrl}/admin/categories?search=${encodeURIComponent("Renamed")}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    const search = (await searchRes.json()) as ListBody;
    assert.ok(search.data.length >= 1);
    assert.ok(
      search.data.every(
        (c) => c.name.includes("Renamed") || c.slug.includes("renamed"),
      ),
    );
    pass("Search filters by name/slug server-side");

    for (let index = 0; index < 3; index += 1) {
      const res = await fetch(`${baseUrl}/admin/categories`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: `${unique} Page ${index}` }),
      });
      assert.equal(res.status, 201);
      const body = (await res.json()) as { data: CategoryDto };
      createdCategoryIds.push(new Types.ObjectId(body.data.id));
    }

    const pageRes = await fetch(`${baseUrl}/admin/categories?sort=newest&page=1&limit=2`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const page = (await pageRes.json()) as ListBody;
    assert.equal(page.data.length, 2);
    assert.ok(page.meta.totalPages >= 2);
    assert.equal(page.meta.hasNext, true);
    pass("Pagination enforces limit and reports hasNext");

    const nameAsc = await fetch(`${baseUrl}/admin/categories?sort=name_asc&limit=100`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const nameAscBody = (await nameAsc.json()) as ListBody;
    const names = nameAscBody.data.map((c) => c.name.toLowerCase());
    const sorted = [...names].sort();
    assert.deepEqual(names, sorted);
    pass("Sorting by name works");

    console.log(`\nAll ${passed} admin category tests passed.`);
  } finally {
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    if (createdCategoryIds.length > 0) {
      await Category.deleteMany({ _id: { $in: createdCategoryIds } });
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
