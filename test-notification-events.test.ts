/**
 * Event-wiring tests: verify each business service fires the centralized
 * notification helper with the correct recipient and type, and that failed
 * operations never notify.
 *
 * The notifications module is replaced with a spy so these tests assert the
 * integration points; the helper itself is exercised in
 * test-notifications.test.ts.
 */

import { describe, it, expect, mock, beforeEach } from "bun:test";
import { Types } from "mongoose";

const SELLER_ID = "6b25301069dfe59362a68e9c";
const BUYER_ID = "6b25301069dfe59362a68e9d";
const REVIEWER_ID = "6b25301069dfe59362a68e9e";
const LISTING_ID = "6b27f8c94f9554a9f1d570cc";
const ORDER_ID = "6b27f8c94f9554a9f1d570cd";
const APPLICATION_ID = "6b27f8c94f9554a9f1d570ce";

interface NotificationCall {
  userId: unknown;
  type: string;
  title: string;
  body: string;
  relatedId?: unknown;
}

let notificationCalls: NotificationCall[] = [];

function resetCalls() {
  notificationCalls = [];
}

mock.module("./src/services/notifications.ts", () => ({
  NOTIFICATION_TYPES: [
    "listing_approved",
    "listing_rejected",
    "seller_application_approved",
    "seller_application_rejected",
    "new_order",
    "payment_success",
    "review_moderated",
  ],
  NotificationType: {
    LISTING_APPROVED: "listing_approved",
    LISTING_REJECTED: "listing_rejected",
    SELLER_APPLICATION_APPROVED: "seller_application_approved",
    SELLER_APPLICATION_REJECTED: "seller_application_rejected",
    NEW_ORDER: "new_order",
    PAYMENT_SUCCESS: "payment_success",
    REVIEW_MODERATED: "review_moderated",
  },
  createNotification: async (input: NotificationCall) => {
    notificationCalls.push(input);
    return { success: true, modified: true };
  },
  ensureNotificationIds: async () => true,
  listNotifications: async () => [],
  countUnreadNotifications: async () => 0,
  markNotificationRead: async () => true,
  markAllNotificationsRead: async () => 1,
}));

/* ------------------------------------------------------------------ */
/* Model mocks                                                        */
/* ------------------------------------------------------------------ */

let listingDoc: Record<string, unknown> | null = null;
let listingUpdateResult: Record<string, unknown> | null = null;

function listingQueryChain(result: unknown) {
  const chain = {
    select: () => chain,
    populate: () => chain,
    lean: async () => result,
  };
  return chain;
}

mock.module("./src/models/listing.ts", () => ({
  Listing: {
    findById: () => listingQueryChain(listingDoc),
    findOneAndUpdate: () => listingQueryChain(listingUpdateResult),
  },
}));

let orderCreateResult: Record<string, unknown> | null = null;

mock.module("./src/models/order.ts", () => ({
  ORDER_STATUSES: ["pending", "paid", "delivered", "failed", "cancelled"],
  Order: {
    create: async () => ({
      toObject: () => orderCreateResult,
    }),
  },
}));

mock.module("./src/models/category.ts", () => ({
  Category: {
    findById: () => ({
      select: () => ({
        lean: async () => ({ _id: LISTING_ID, name: "Electronics" }),
      }),
    }),
  },
}));

mock.module("./src/models/user.ts", () => ({
  UserProfile: {
    findById: () => ({
      select: () => ({
        lean: async () => ({ _id: SELLER_ID, name: "Seller Name" }),
      }),
    }),
    findOneAndUpdate: () => ({
      lean: async () => ({ _id: SELLER_ID }),
    }),
  },
}));

/* ------------------------------------------------------------------ */
/* Listing moderation                                                 */
/* ------------------------------------------------------------------ */

const { approveListing, rejectListing } = await import("./src/services/admin-listing");

function pendingListing() {
  return {
    _id: new Types.ObjectId(LISTING_ID),
    title: "Vintage Camera",
    status: "pending",
    sellerId: { _id: new Types.ObjectId(SELLER_ID), name: "Seller" },
    categoryId: { _id: new Types.ObjectId(), name: "Electronics", slug: "electronics" },
    images: [],
    location: null,
    price: 1000,
    condition: "good",
    description: "desc",
    approvedAt: null,
    approvedBy: null,
    rejectionReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

beforeEach(() => {
  resetCalls();
  listingDoc = { _id: new Types.ObjectId(LISTING_ID), status: "pending" };
  listingUpdateResult = pendingListing();
});

describe("listing moderation notifications", () => {
  it("notifies the seller when a listing is approved", async () => {
    await approveListing(LISTING_ID, BUYER_ID);

    expect(notificationCalls).toHaveLength(1);
    expect(notificationCalls[0]!.type).toBe("listing_approved");
    expect(String(notificationCalls[0]!.userId)).toBe(SELLER_ID);
    expect(String(notificationCalls[0]!.relatedId)).toBe(LISTING_ID);
  });

  it("notifies the seller with the reason when a listing is rejected", async () => {
    await rejectListing(LISTING_ID, "Photo quality too low");

    expect(notificationCalls).toHaveLength(1);
    expect(notificationCalls[0]!.type).toBe("listing_rejected");
    expect(String(notificationCalls[0]!.userId)).toBe(SELLER_ID);
    expect(notificationCalls[0]!.body).toContain("Photo quality too low");
  });
});

/* ------------------------------------------------------------------ */
/* Order creation                                                     */
/* ------------------------------------------------------------------ */

const { createOrder } = await import("./src/services/order");

function activeListing(status = "active") {
  return {
    _id: new Types.ObjectId(LISTING_ID),
    sellerId: new Types.ObjectId(SELLER_ID),
    categoryId: new Types.ObjectId(),
    title: "Sony Headphones",
    status,
    price: 21000,
    images: ["https://example.com/x.jpg"],
  };
}

describe("new order notification", () => {
  it("notifies the seller after a successful order creation", async () => {
    listingDoc = activeListing();
    orderCreateResult = {
      _id: new Types.ObjectId(ORDER_ID),
      orderNumber: "ORD-ABCD1234",
      status: "pending",
      amount: 21000,
      currency: "BDT",
      paymentId: null,
      paidAt: null,
      deliveredAt: null,
      cancelledAt: null,
      createdAt: new Date(),
    };

    await createOrder(LISTING_ID, {
      _id: BUYER_ID,
      authUserId: "auth-buyer",
      name: "Buyer",
      email: "buyer@example.com",
      image: null,
      role: "user",
      sellerStatus: "none",
      isBanned: false,
    });

    expect(notificationCalls).toHaveLength(1);
    expect(notificationCalls[0]!.type).toBe("new_order");
    expect(String(notificationCalls[0]!.userId)).toBe(SELLER_ID);
    expect(String(notificationCalls[0]!.relatedId)).toBe(ORDER_ID);
  });

  it("does not notify when the listing is not active", async () => {
    listingDoc = activeListing("pending");

    await expect(
      createOrder(LISTING_ID, {
        _id: BUYER_ID,
        authUserId: "auth-buyer",
        name: "Buyer",
        email: "buyer@example.com",
        image: null,
        role: "user",
        sellerStatus: "none",
        isBanned: false,
      }),
    ).rejects.toThrow();

    expect(notificationCalls).toHaveLength(0);
  });
});
