import { Types } from "mongoose";
import {
  connectToDatabase,
  disconnectFromDatabase,
  getMongooseConnection,
} from "./src/config/mongoose.ts";
import { SellerApplication } from "./src/models/seller-application.ts";
import { UserProfile } from "./src/models/user.ts";
import {
  approveSellerApplication,
  rejectSellerApplication,
} from "./src/services/seller-application.ts";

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
  role: string;
}

const createdTestUsers: TestUser[] = [];
const createdApplicationIds: string[] = [];
let passedCount = 0;

function recordPass(label: string) {
  passedCount += 1;
  console.log(`  PASS [${passedCount}]: ${label}`);
}

async function parseResponse<T>(res: Response): Promise<HttpResponse<T>> {
  const responseHeaders: Record<string, string | string[]> = {};
  res.headers.forEach((value, key) => {
    const existing = responseHeaders[key];
    if (existing) {
      responseHeaders[key] = Array.isArray(existing)
        ? [...existing, value]
        : [existing, value];
    } else {
      responseHeaders[key] = value;
    }
  });

  if (res.headers.has("set-cookie")) {
    const cookies: string[] = [];
    const headerAny = res.headers as unknown as {
      getSetCookie?: () => string[];
    };
    if (typeof headerAny.getSetCookie === "function") {
      cookies.push(...headerAny.getSetCookie());
    } else {
      const val = res.headers.get("set-cookie");
      if (val) cookies.push(val);
    }
    responseHeaders["set-cookie"] = cookies;
  }

  const text = await res.text();
  let data: T;
  try {
    data = (text ? JSON.parse(text) : {}) as T;
  } catch {
    data = text as unknown as T;
  }

  return { status: res.status, data, headers: responseHeaders };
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
  const cookieArray = Array.isArray(cookies)
    ? cookies
    : cookies
      ? [cookies]
      : [];
  for (const cookie of cookieArray) {
    const sessionCookie = cookie.split(";")[0] ?? "";
    if (sessionCookie.startsWith("better-auth.session_token=")) {
      return sessionCookie.slice("better-auth.session_token=".length);
    }
  }
  throw new Error("No better-auth.session_token in set-cookie headers");
}

async function exchangeJwt(sessionToken: string): Promise<string> {
  const jwtRes = await httpAuth<{ token?: string }>("/api/auth/token", {
    method: "GET",
    headers: { Cookie: `better-auth.session_token=${sessionToken}` },
  });
  if (jwtRes.status !== 200 || !jwtRes.data.token) {
    throw new Error(
      `GET /api/auth/token failed ${jwtRes.status}: ${JSON.stringify(jwtRes.data)}`,
    );
  }
  return jwtRes.data.token;
}

async function signup(email: string, name: string): Promise<TestUser> {
  const res = await httpAuth<{ user?: { id?: string } }>(
    "/api/auth/sign-up/email",
    {
      method: "POST",
      body: JSON.stringify({ email, password: DEMO_PASSWORD, name }),
    },
  );
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(
      `Signup failed ${res.status}: ${JSON.stringify(res.data)}`,
    );
  }
  const sessionToken = extractSessionToken(res);
  const token = await exchangeJwt(sessionToken);
  const me = await http<{ data: { user: { id: string } } }>("/me", {}, token);
  if (me.status !== 200) {
    throw new Error(`GET /me failed ${me.status}: ${JSON.stringify(me.data)}`);
  }
  const user: TestUser = {
    email,
    token,
    userId: me.data.data.user.id,
    authUserId: res.data.user?.id,
    role: "user",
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
    throw new Error(
      `Login failed for ${email} (${res.status}): ${JSON.stringify(res.data)}`,
    );
  }
  const sessionToken = extractSessionToken(res);
  const token = await exchangeJwt(sessionToken);
  const me = await http<{ data: { user: { id: string } } }>("/me", {}, token);
  if (me.status !== 200) {
    throw new Error(`GET /me failed ${me.status}: ${JSON.stringify(me.data)}`);
  }
  return { token, userId: me.data.data.user.id };
}

function assertStatus(res: HttpResponse, expected: number, label: string) {
  if (res.status !== expected) {
    throw new Error(
      `${label}: expected HTTP ${expected}, got ${res.status} -> ${JSON.stringify(res.data)}`,
    );
  }
}

function assertSuccess(res: HttpResponse, label: string) {
  const body = res.data as { success?: boolean };
  if (!body || body.success !== true) {
    throw new Error(
      `${label}: expected success=true -> ${JSON.stringify(res.data)}`,
    );
  }
}

function assertError(res: HttpResponse, expectedCode: string, label: string) {
  const body = res.data as { code?: string; error?: { code?: string } };
  const code = body?.code ?? body?.error?.code;
  if (code !== expectedCode) {
    throw new Error(
      `${label}: expected error code ${expectedCode}, got ${String(code)} -> ${JSON.stringify(body)}`,
    );
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function getMeUser(token: string, label: string) {
  const res = await http<{
    success: true;
    data: { user: Record<string, unknown> };
  }>("/me", {}, token);
  assertStatus(res, 200, label);
  assertSuccess(res, label);
  return res.data.data.user;
}

async function cleanup() {
  console.log("\n=== CLEANUP (scoped to test records only) ===");
  const db = getMongooseConnection().db;
  if (!db) return;

  for (const appId of createdApplicationIds) {
    if (Types.ObjectId.isValid(appId)) {
      await SellerApplication.deleteOne({ _id: new Types.ObjectId(appId) }).catch(
        () => undefined,
      );
    }
  }
  console.log(`Removed ${createdApplicationIds.length} test application(s)`);

  for (const u of createdTestUsers) {
    await SellerApplication.deleteOne({
      userId: new Types.ObjectId(u.userId),
    }).catch(() => undefined);
    await UserProfile.deleteOne({ _id: new Types.ObjectId(u.userId) }).catch(
      () => undefined,
    );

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

  // Detect whether MongoDB supports multi-document transactions.
  let transactionsSupported = false;
  try {
    const hello = await db.admin().command({ hello: 1 });
    transactionsSupported = Boolean(hello.setName || hello.msg === "isdbgrid");
    console.log(
      `MongoDB topology: ${transactionsSupported ? `replica set (${String(hello.setName ?? hello.msg)}) — native transactions active` : "standalone — explicit compensation fallback active"}`,
    );
  } catch (err) {
    console.log(`MongoDB topology check skipped: ${String(err)}`);
  }

  try {
    console.log("\n=== SETUP ===");
    const admin = await login("admin@bechedaw.com");
    const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const buyer1 = await signup(`m48-buyer1-${runTag}@example.com`, "Buyer One");
    const buyer2 = await signup(`m48-buyer2-${runTag}@example.com`, "Buyer Two");
    const buyer3 = await signup(`m48-buyer3-${runTag}@example.com`, "Buyer Three");
    const noAppBuyer = await signup(`m48-noapp-${runTag}@example.com`, "No App Buyer");
    const bannedBuyer = await signup(`m48-banned-${runTag}@example.com`, "Banned Buyer");

    const validData = {
      data: {
        businessName: "  Crafty Corner BD  ",
        businessDescription:
          "  Curated handmade home decor, vintage brassware, and pre-loved accessories in Dhaka.  ",
        phone: "+880 1712-345678",
        city: "Dhaka",
        introduction: "I want to sell handmade crafts and vintage accessories.",
        motivation: "I love giving quality pre-loved items a second home locally.",
      },
    };

    console.log("\n=== TESTS ===");

    // 1. Unique { userId: 1 } index check
    const indexes = await db.collection("sellerApplications").indexes();
    const uniqueUserIdx = indexes.find(
      (idx) =>
        idx.unique === true &&
        idx.key &&
        Object.keys(idx.key).length === 1 &&
        idx.key.userId === 1,
    );
    assert(uniqueUserIdx, "Missing unique { userId: 1 } index on sellerApplications");
    recordPass("Unique { userId: 1 } index exists on sellerApplications");

    // 2. Unauthenticated access blocked on all 5 routes
    assertStatus(await http("/sellers/applications", { method: "POST", body: JSON.stringify(validData) }), 401, "Unauth POST apply");
    assertStatus(await http("/sellers/me/application"), 401, "Unauth GET own app");
    assertStatus(await http("/admin/seller-applications"), 401, "Unauth GET admin list");
    assertStatus(await http(`/admin/seller-applications/${new Types.ObjectId().toString()}/approve`, { method: "PATCH", body: "{}" }), 401, "Unauth PATCH approve");
    assertStatus(await http(`/admin/seller-applications/${new Types.ObjectId().toString()}/reject`, { method: "PATCH", body: JSON.stringify({ reason: "Nope" }) }), 401, "Unauth PATCH reject");
    assertStatus(await http("/me"), 401, "Unauth GET /me");
    recordPass("Unauthenticated requests return 401 across all endpoints");

    // 3. No application returns 200 with data: null
    const noAppRes = await http<{ success: true; data: null }>("/sellers/me/application", {}, noAppBuyer.token);
    assertStatus(noAppRes, 200, "No application");
    assertSuccess(noAppRes, "No application");
    assert(noAppRes.data.data === null, "Expected data: null when user has no application");
    recordPass("GET /sellers/me/application returns 200 with data: null when none exists");

    // 4. Invalid application data rejected (before submitting valid one)
    const { businessName: _bn, ...withoutBusinessName } = validData.data;
    const { businessDescription: _bd, ...withoutBusinessDesc } = validData.data;
    const badPayloads: Array<[string, unknown]> = [
      ["missing businessName", { data: withoutBusinessName }],
      ["businessName too short (<2)", { data: { ...validData.data, businessName: "A" } }],
      ["businessName whitespace only", { data: { ...validData.data, businessName: "   " } }],
      ["businessName too long (>100)", { data: { ...validData.data, businessName: "B".repeat(101) } }],
      ["missing businessDescription", { data: withoutBusinessDesc }],
      ["businessDescription too short (<20)", { data: { ...validData.data, businessDescription: "Too short desc" } }],
      ["businessDescription too long (>1000)", { data: { ...validData.data, businessDescription: "D".repeat(1001) } }],
      ["short phone/city/intro/motivation", { data: { ...validData.data, phone: "123", city: "D", introduction: "short", motivation: "short" } }],
      ["non-digit phone chars", { data: { ...validData.data, phone: "+880 1712-abc678" } }],
      ["city too long (>60)", { data: { ...validData.data, city: "C".repeat(61) } }],
      ["intro too long (>1000)", { data: { ...validData.data, introduction: "I".repeat(1001) } }],
      ["motivation too long (>1000)", { data: { ...validData.data, motivation: "M".repeat(1001) } }],
      ["extra fullName/email", { data: { ...validData.data, fullName: "Dup", email: "dup@example.com" } }],
      ["extra unknown field", { data: { ...validData.data, nidNumber: "1234567890" } }],
      ["extra role/sellerStatus", { data: { ...validData.data, role: "admin", sellerStatus: "approved" } }],
      ["top-level status/reviewedBy injection", { data: validData.data, status: "approved", reviewedBy: buyer1.userId }],
      ["missing data wrapper", validData.data],
    ];
    for (const [label, payload] of badPayloads) {
      const res = await http("/sellers/applications", { method: "POST", body: JSON.stringify(payload) }, buyer1.token);
      assertStatus(res, 400, `Invalid payload (${label})`);
      assertError(res, "VALIDATION_ERROR", `Invalid payload (${label})`);
    }
    recordPass("Invalid application data and injected/duplicated fields rejected with 400");

    // 5. Buyer submits valid application
    const submit1 = await http<{ success: true; data: Record<string, unknown> }>(
      "/sellers/applications",
      { method: "POST", body: JSON.stringify(validData) },
      buyer1.token,
    );
    assertStatus(submit1, 201, "Buyer1 submit");
    assertSuccess(submit1, "Buyer1 submit");
    const app1 = submit1.data.data;
    const app1Id = String(app1.id);
    createdApplicationIds.push(app1Id);
    assert(app1.status === "pending", "Expected status=pending");
    assert(app1.reviewedAt === null && app1.reason === null, "Expected null reviewedAt/reason");
    const app1Data = app1.data as Record<string, unknown>;
    assert(!("fullName" in app1Data) && !("email" in app1Data), "fullName/email must not be in application data");
    assert(app1Data.businessName === "Crafty Corner BD", "Expected trimmed businessName in DTO");
    assert(
      app1Data.businessDescription ===
        "Curated handmade home decor, vintage brassware, and pre-loved accessories in Dhaka.",
      "Expected trimmed businessDescription in DTO",
    );
    const buyer1ProfileAfterSubmit = await getMeUser(buyer1.token, "Buyer1 /me after submit");
    assert(buyer1ProfileAfterSubmit.role === "user" && buyer1ProfileAfterSubmit.sellerStatus === "pending", "Expected user/pending after submit");
    recordPass("Buyer submits valid application (201, trimmed business fields, no fullName/email duplication, sellerStatus=pending)");

    // 6. Duplicate pending submission blocked
    const dupSubmit = await http("/sellers/applications", { method: "POST", body: JSON.stringify(validData) }, buyer1.token);
    assertStatus(dupSubmit, 409, "Duplicate pending submit");
    assertError(dupSubmit, "CONFLICT", "Duplicate pending submit");
    recordPass("Duplicate pending submission blocked with 409 CONFLICT");

    // 7. Own application retrieval & cross-user isolation
    const buyer1Own = await http<{ success: true; data: { id: string; status: string } }>(
      "/sellers/me/application",
      {},
      buyer1.token,
    );
    assertStatus(buyer1Own, 200, "Buyer1 GET own app");
    assert(buyer1Own.data.data.id === app1Id && buyer1Own.data.data.status === "pending", "Own app mismatch");

    const crossCheck = await http<{ success: true; data: null }>(
      `/sellers/me/application?userId=${buyer1.userId}`,
      {},
      noAppBuyer.token,
    );
    assertStatus(crossCheck, 200, "Cross-user GET own app");
    assert(crossCheck.data.data === null, "Other user must not see buyer1's application via query param");
    recordPass("Own application retrieval and cross-user isolation verified");

    // 8. Non-admin forbidden on admin routes
    assertStatus(await http("/admin/seller-applications", {}, buyer1.token), 403, "Buyer GET admin list");
    assertStatus(await http(`/admin/seller-applications/${app1Id}/approve`, { method: "PATCH", body: "{}" }, buyer1.token), 403, "Buyer PATCH approve");
    assertStatus(await http(`/admin/seller-applications/${app1Id}/reject`, { method: "PATCH", body: JSON.stringify({ reason: "Unauthorized" }) }, buyer1.token), 403, "Buyer PATCH reject");
    recordPass("Non-admin users receive 403 on all admin moderation routes");

    // 9. Admin cannot apply
    const adminApply = await http("/sellers/applications", { method: "POST", body: JSON.stringify(validData) }, admin.token);
    assertStatus(adminApply, 403, "Admin apply");
    assertError(adminApply, "FORBIDDEN", "Admin apply");
    recordPass("Admin cannot submit a seller application (403 FORBIDDEN)");

    // 10. Existing listing authorization unaffected (pending buyer cannot create/read seller listings)
    const pendingListCreate = await http(
      "/sellers/me/listings",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Test",
          description: "Test listing body",
          price: 100,
          categoryId: new Types.ObjectId().toString(),
          condition: "new",
          location: "Dhaka",
          images: [],
        }),
      },
      buyer1.token,
    );
    assertStatus(pendingListCreate, 403, "Pending buyer POST /sellers/me/listings");
    const pendingListGet = await http("/sellers/me/listings", {}, buyer1.token);
    assertStatus(pendingListGet, 403, "Pending buyer GET /sellers/me/listings");
    recordPass("Existing listing authorization blocks pending applicants (403)");

    // 11. Admin approves buyer1 & checks body validation + role/sellerStatus sync + no private leakage
    const approveWithBody = await http(
      `/admin/seller-applications/${app1Id}/approve`,
      { method: "PATCH", body: JSON.stringify({ reason: "not allowed" }) },
      admin.token,
    );
    assertStatus(approveWithBody, 400, "Approve with unexpected body");
    assertError(approveWithBody, "VALIDATION_ERROR", "Approve with unexpected body");

    const approve1 = await http<{ success: true; data: Record<string, unknown> }>(
      `/admin/seller-applications/${app1Id}/approve`,
      { method: "PATCH" },
      admin.token,
    );
    assertStatus(approve1, 200, "Approve buyer1");
    assertSuccess(approve1, "Approve buyer1");
    assert(approve1.data.data.status === "approved", "Expected status=approved");
    assert(approve1.data.data.reviewedBy === admin.userId, "reviewedBy should equal admin marketplace id");
    assert(approve1.data.data.reviewedAt !== null && approve1.data.data.reason === null, "Expected reviewedAt set and reason=null");

    const buyer1AfterApprove = await getMeUser(buyer1.token, "Buyer1 /me after approve");
    assert(buyer1AfterApprove.role === "seller", `Expected role=seller, got ${String(buyer1AfterApprove.role)}`);
    assert(buyer1AfterApprove.sellerStatus === "approved", `Expected sellerStatus=approved, got ${String(buyer1AfterApprove.sellerStatus)}`);
    recordPass("Admin approves application (empty body allowed, non-empty rejected, role=seller, sellerStatus=approved)");

    // 12. Approved seller cannot apply again
    const approvedReapply = await http("/sellers/applications", { method: "POST", body: JSON.stringify(validData) }, buyer1.token);
    assertStatus(approvedReapply, 409, "Approved seller reapply");
    assertError(approvedReapply, "CONFLICT", "Approved seller reapply");
    recordPass("Approved seller cannot apply again (409 CONFLICT)");

    // 13. Second buyer applies -> invalid rejection reasons -> valid padded rejection reason
    const submit2 = await http<{ success: true; data: { id: string } }>(
      "/sellers/applications",
      { method: "POST", body: JSON.stringify(validData) },
      buyer2.token,
    );
    assertStatus(submit2, 201, "Buyer2 submit");
    const app2Id = submit2.data.data.id;
    createdApplicationIds.push(app2Id);

    const badReasons: unknown[] = [
      {},
      { reason: "" },
      { reason: "     " },
      { reason: "  ab  " },
      { reason: "x".repeat(501) },
      { reason: "Valid reason", extra: "forbidden" },
    ];
    for (const payload of badReasons) {
      const res = await http(`/admin/seller-applications/${app2Id}/reject`, { method: "PATCH", body: JSON.stringify(payload) }, admin.token);
      assertStatus(res, 400, `Bad reject reason ${JSON.stringify(payload)}`);
      assertError(res, "VALIDATION_ERROR", `Bad reject reason ${JSON.stringify(payload)}`);
    }

    const reject2 = await http<{ success: true; data: Record<string, unknown> }>(
      `/admin/seller-applications/${app2Id}/reject`,
      { method: "PATCH", body: JSON.stringify({ reason: "   Please add clearer product details.   " }) },
      admin.token,
    );
    assertStatus(reject2, 200, "Reject buyer2");
    assert(reject2.data.data.status === "rejected", "Expected status=rejected");
    assert(reject2.data.data.reason === "Please add clearer product details.", "Rejection reason must be trimmed");
    assert(reject2.data.data.reviewedBy === admin.userId, "reviewedBy should match admin id");
    const buyer2AfterReject = await getMeUser(buyer2.token, "Buyer2 /me after reject");
    assert(buyer2AfterReject.role === "user" && buyer2AfterReject.sellerStatus === "rejected", "Expected user/rejected");
    recordPass("Rejection reason validation (trim, 3-500 chars, strict) and rejection state verified");

    // 14. Reapplication after rejection updates SAME document and clears review metadata
    const reapplyPayload = {
      data: {
        businessName: "Chattogram Electronics Hub",
        businessDescription:
          "Verified pre-owned laptops, keyboards, and camera accessories with 7-day check.",
        phone: "+880 1812-987654",
        city: "Chattogram",
        introduction: "Updated introduction with detailed list of electronics I sell.",
        motivation: "Updated motivation explaining my verified sourcing and return policy.",
      },
    };
    const reapply2 = await http<{ success: true; data: Record<string, unknown> }>(
      "/sellers/applications",
      { method: "POST", body: JSON.stringify(reapplyPayload) },
      buyer2.token,
    );
    assertStatus(reapply2, 201, "Buyer2 reapply");
    assert(reapply2.data.data.id === app2Id, "Reapplication must update the existing document in place");
    assert(reapply2.data.data.status === "pending", "Reapplication must reset status to pending");
    assert(reapply2.data.data.reviewedAt === null && reapply2.data.data.reason === null, "Reapplication must clear reviewedAt and reason");
    const rawApp2 = await SellerApplication.findById(app2Id).lean();
    assert(rawApp2 && rawApp2.reviewedBy === null, "Reapplication must clear reviewedBy in DB");
    const countForBuyer2 = await SellerApplication.countDocuments({ userId: new Types.ObjectId(buyer2.userId) });
    assert(countForBuyer2 === 1, "Must keep exactly one sellerApplications doc per user");
    const reapplyData = reapply2.data.data.data as Record<string, unknown>;
    assert(reapplyData.businessName === "Chattogram Electronics Hub", "Reapplication must update businessName");
    const buyer2AfterReapply = await getMeUser(buyer2.token, "Buyer2 /me after reapply");
    assert(buyer2AfterReapply.sellerStatus === "pending", "Expected sellerStatus=pending after reapply");
    recordPass("Reapplication updates existing doc in place, clears reviewedBy/reviewedAt/reason, keeps 1 doc");

    // 14b. Legacy application record without businessName/businessDescription serializes safely
    const legacyDoc = await SellerApplication.create({
      userId: new Types.ObjectId(noAppBuyer.userId),
      status: "pending",
      data: {
        phone: "+880 1700-000000",
        city: "Sylhet",
        introduction: "Legacy seller introduction without business fields.",
        motivation: "Legacy seller motivation without business fields.",
      },
      submittedAt: new Date(),
    });
    createdApplicationIds.push(legacyDoc._id.toString());
    const legacyMeRes = await http<{ success: true; data: { data: Record<string, unknown> } }>(
      "/sellers/me/application",
      {},
      noAppBuyer.token,
    );
    assertStatus(legacyMeRes, 200, "Legacy application GET /me/application");
    assert(legacyMeRes.data.data.data.businessName === "", "Legacy record businessName should fallback to empty string");
    assert(legacyMeRes.data.data.data.businessDescription === "", "Legacy record businessDescription should fallback to empty string");
    recordPass("Legacy application records without business fields remain readable in DTOs");

    // 15. Admin queue pagination, filtering, and private-field safety
    const invalidFilter = await http("/admin/seller-applications?status=bogus", {}, admin.token);
    assertStatus(invalidFilter, 400, "Invalid admin status filter");

    const pendingPage = await http<{ success: true; data: Array<Record<string, unknown>>; meta: Record<string, number | boolean> }>(
      "/admin/seller-applications?status=pending&page=1&limit=1",
      {},
      admin.token,
    );
    assertStatus(pendingPage, 200, "Admin list pending page=1 limit=1");
    assert(pendingPage.data.meta.page === 1 && pendingPage.data.meta.limit === 1, "Pagination meta mismatch");
    assert(pendingPage.data.data.every((item) => item.status === "pending"), "Filter status=pending leaked non-pending item");

    const approvedList = await http<{ success: true; data: Array<Record<string, unknown>> }>(
      "/admin/seller-applications?status=approved",
      {},
      admin.token,
    );
    assertStatus(approvedList, 200, "Admin list approved");
    assert(approvedList.data.data.some((item) => item.id === app1Id), "Approved app1 missing from status=approved filter");
    assert(approvedList.data.data.every((item) => item.status === "approved"), "Filter status=approved leaked non-approved item");

    const privateFields = ["authUserId", "wishlist", "notifications", "isBanned"];
    for (const item of [...pendingPage.data.data, ...approvedList.data.data]) {
      const applicant = item.applicant as Record<string, unknown> | null;
      if (applicant) {
        for (const f of [...privateFields, "role", "sellerStatus"]) {
          assert(!(f in applicant), `Admin DTO applicant leaked field: ${f}`);
        }
        assert("name" in applicant && "email" in applicant && "image" in applicant, "Applicant must expose name/email/image");
      }
    }
    const meFieldsCheck = await getMeUser(buyer1.token, "Private field check /me");
    for (const f of privateFields) {
      assert(!(f in meFieldsCheck), `/api/v1/me leaked private field: ${f}`);
    }
    recordPass("Admin pagination/filtering works and no private fields leak in admin DTOs or /me");

    // 16. Missing and malformed application IDs
    assertStatus(await http("/admin/seller-applications/not-an-object-id/approve", { method: "PATCH", body: "{}" }, admin.token), 400, "Malformed approve ID");
    assertStatus(await http("/admin/seller-applications/not-an-object-id/reject", { method: "PATCH", body: JSON.stringify({ reason: "Valid reason" }) }, admin.token), 400, "Malformed reject ID");
    const missingId = new Types.ObjectId().toString();
    assertStatus(await http(`/admin/seller-applications/${missingId}/approve`, { method: "PATCH", body: "{}" }, admin.token), 404, "Missing approve ID");
    assertStatus(await http(`/admin/seller-applications/${missingId}/reject`, { method: "PATCH", body: JSON.stringify({ reason: "Valid reason" }) }, admin.token), 404, "Missing reject ID");
    recordPass("Malformed IDs return 400 and missing IDs return 404");

    // 17. True concurrent moderation attempts (approve vs reject race)
    const submit3 = await http<{ success: true; data: { id: string } }>(
      "/sellers/applications",
      { method: "POST", body: JSON.stringify(validData) },
      buyer3.token,
    );
    assertStatus(submit3, 201, "Buyer3 submit");
    const app3Id = submit3.data.data.id;
    createdApplicationIds.push(app3Id);

    const [raceApprove, raceReject] = await Promise.all([
      http(`/admin/seller-applications/${app3Id}/approve`, { method: "PATCH", body: "{}" }, admin.token),
      http(`/admin/seller-applications/${app3Id}/reject`, { method: "PATCH", body: JSON.stringify({ reason: "Concurrent moderation race test" }) }, admin.token),
    ]);
    const raceStatuses = [raceApprove.status, raceReject.status].sort();
    assert(
      raceStatuses[0] === 200 && raceStatuses[1] === 409,
      `Expected concurrent race [200, 409], got [${raceApprove.status}, ${raceReject.status}]`,
    );
    const loser = raceApprove.status === 409 ? raceApprove : raceReject;
    assertError(loser, "ALREADY_DECIDED", "Concurrent moderation loser");
    const app3Final = await SellerApplication.findById(app3Id).lean();
    const user3Final = await UserProfile.findById(buyer3.userId).lean();
    assert(app3Final && user3Final, "Race docs missing");
    if (raceApprove.status === 200) {
      assert(app3Final.status === "approved" && user3Final.role === "seller" && user3Final.sellerStatus === "approved", "Post-race approved state inconsistent");
    } else {
      assert(app3Final.status === "rejected" && user3Final.role === "user" && user3Final.sellerStatus === "rejected", "Post-race rejected state inconsistent");
    }
    recordPass("True concurrent approve vs reject race resolves atomically (one 200, one 409 ALREADY_DECIDED, consistent DB state)");

    // 18. Banned user blocked without modifying existing application document
    const bannedSubmit = await http<{ success: true; data: { id: string } }>(
      "/sellers/applications",
      { method: "POST", body: JSON.stringify(validData) },
      bannedBuyer.token,
    );
    assertStatus(bannedSubmit, 201, "Banned buyer initial submit");
    const bannedAppId = bannedSubmit.data.data.id;
    createdApplicationIds.push(bannedAppId);
    const beforeBan = await SellerApplication.findById(bannedAppId).lean();
    assert(beforeBan, "Banned buyer application missing before ban");

    await UserProfile.updateOne({ _id: new Types.ObjectId(bannedBuyer.userId) }, { $set: { isBanned: true } });
    const bannedGet = await http("/sellers/me/application", {}, bannedBuyer.token);
    assertStatus(bannedGet, 403, "Banned user GET own app");
    assertError(bannedGet, "FORBIDDEN", "Banned user GET own app");
    const bannedPost = await http("/sellers/applications", { method: "POST", body: JSON.stringify(validData) }, bannedBuyer.token);
    assertStatus(bannedPost, 403, "Banned user POST apply");
    assertError(bannedPost, "FORBIDDEN", "Banned user POST apply");
    const afterBan = await SellerApplication.findById(bannedAppId).lean();
    assert(
      afterBan &&
        afterBan.status === beforeBan.status &&
        String(afterBan.updatedAt) === String(beforeBan.updatedAt),
      "Banning user must not modify existing application document",
    );
    recordPass("Banned user blocked by authenticate (403) and existing application document left untouched");

    // 19. Atomic rollback / compensation on missing applicant profile
    const orphanUserId = new Types.ObjectId();
    const orphanDoc = await SellerApplication.create({
      userId: orphanUserId,
      status: "pending",
      data: validData.data,
      submittedAt: new Date(),
      reviewedBy: null,
      reviewedAt: null,
      reason: null,
    });
    const orphanAppId = String(orphanDoc._id);
    createdApplicationIds.push(orphanAppId);

    let approveRolledBack = false;
    try {
      await approveSellerApplication(orphanAppId, admin.userId);
    } catch {
      approveRolledBack = true;
    }
    assert(approveRolledBack, "Expected approve on missing profile to throw");
    const afterFailedApprove = await SellerApplication.findById(orphanAppId).lean();
    assert(
      afterFailedApprove &&
        afterFailedApprove.status === "pending" &&
        afterFailedApprove.reviewedBy === null &&
        afterFailedApprove.reviewedAt === null &&
        afterFailedApprove.reason === null,
      "Failed approve must roll back application to pending",
    );

    let rejectRolledBack = false;
    try {
      await rejectSellerApplication(orphanAppId, "Should roll back cleanly", admin.userId);
    } catch {
      rejectRolledBack = true;
    }
    assert(rejectRolledBack, "Expected reject on missing profile to throw");
    const afterFailedReject = await SellerApplication.findById(orphanAppId).lean();
    assert(
      afterFailedReject &&
        afterFailedReject.status === "pending" &&
        afterFailedReject.reviewedBy === null &&
        afterFailedReject.reviewedAt === null &&
        afterFailedReject.reason === null,
      "Failed reject must roll back application to pending",
    );
    recordPass(`Atomic rollback verified for missing applicant profile (${transactionsSupported ? "MongoDB transaction" : "explicit compensation"})`);

    console.log(`\n========================================`);
    console.log(`ALL ${passedCount} CHECKS PASSED`);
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
