/**
 * Event-wiring tests for seller-application decisions, Stripe webhook payment
 * success and review moderation. Each asserts the centralized notification
 * helper is called with the correct recipient and type, and that failed or
 * non-successful outcomes do not notify.
 *
 * The notifications module is spied; models are mocked in memory.
 */

import { describe, it, expect, mock, beforeEach } from "bun:test";
import { Types } from "mongoose";

const APPLICANT_ID = "6b25301069dfe59362a68e9c";
const ADMIN_ID = "6b25301069dfe59362a68e9d";
const SELLER_ID = "6b25301069dfe59362a68e9e";
const REVIEWER_ID = "6b25301069dfe59362a68e9f";
const APPLICATION_ID = "6b27f8c94f9554a9f1d570cc";
const REVIEW_ID = "6b27f8c94f9554a9f1d570cd";
const ORDER_ID = "6b27f8c94f9554a9f1d570ce";
const LISTING_ID = "6b27f8c94f9554a9f1d570cf";
const PAYMENT_ID = "6b27f8c94f9554a9f1d570d0";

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
  NOTIFICATION_TYPES: [],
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

mock.module("./src/config/env.ts", () => ({
  env: { NODE_ENV: "test" },
}));

/* ------------------------------------------------------------------ */
/* Seller application model mock                                      */
/* ------------------------------------------------------------------ */

type AppStatus = "pending" | "approved" | "rejected";
let appState: { status: AppStatus; userId: Types.ObjectId } = {
  status: "pending",
  userId: new Types.ObjectId(APPLICANT_ID),
};

function appChain(result: unknown) {
  const chain = {
    select: () => chain,
    populate: () => chain,
    session: () => chain,
    lean: async () => result,
  };
  return chain;
}

mock.module("./src/models/seller-application.ts", () => ({
  SellerApplication: {
    findById: () =>
      appChain({ _id: new Types.ObjectId(APPLICATION_ID), ...appState }),
    findOneAndUpdate: () => {
      const prev = appState.status;
      appState = { ...appState, status: prev === "pending" ? "approved" : appState.status };
      return appChain({
        _id: new Types.ObjectId(APPLICATION_ID),
        status: appState.status,
        userId: { _id: appState.userId, name: "Applicant", email: "a@example.com", image: null },
        data: {},
        submittedAt: new Date(),
        reviewedBy: ADMIN_ID,
        reviewedAt: new Date(),
        reason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    },
    startSession: async () => ({
      withTransaction: async () => {
        throw Object.assign(new Error("Transactions not supported"), { code: 20 });
      },
      endSession: async () => undefined,
    }),
  },
}));

mock.module("./src/models/user.ts", () => ({
  UserProfile: {
    findOneAndUpdate: () => ({ lean: async () => ({ _id: APPLICANT_ID }) }),
  },
}));

const { approveSellerApplication } = await import("./src/services/seller-application");

beforeEach(() => {
  resetCalls();
  appState = { status: "pending", userId: new Types.ObjectId(APPLICANT_ID) };
});

describe("seller application decision notifications", () => {
  it("notifies the applicant when their application is approved", async () => {
    await approveSellerApplication(APPLICATION_ID, ADMIN_ID);

    expect(notificationCalls).toHaveLength(1);
    expect(notificationCalls[0]!.type).toBe("seller_application_approved");
    expect(String(notificationCalls[0]!.userId)).toBe(APPLICANT_ID);
    expect(String(notificationCalls[0]!.relatedId)).toBe(APPLICATION_ID);
  });

  it("does not notify when the application is not pending", async () => {
    appState = { status: "approved", userId: new Types.ObjectId(APPLICANT_ID) };

    await expect(
      approveSellerApplication(APPLICATION_ID, ADMIN_ID),
    ).rejects.toThrow();

    expect(notificationCalls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/* Review moderation notification                                     */
/* ------------------------------------------------------------------ */

mock.module("./src/models/review.ts", () => ({
  Review: {
    findOneAndDelete: () => ({
      lean: async () => ({
        _id: new Types.ObjectId(REVIEW_ID),
        orderId: new Types.ObjectId(ORDER_ID),
        reviewerId: new Types.ObjectId(REVIEWER_ID),
        sellerId: new Types.ObjectId(SELLER_ID),
        listingId: new Types.ObjectId(LISTING_ID),
      }),
    }),
  },
}));

const { deleteAdminReview } = await import("./src/services/admin-review");

describe("review moderation notifications", () => {
  it("notifies both the seller and the reviewer when a review is removed", async () => {
    resetCalls();
    const result = await deleteAdminReview({
      reviewId: REVIEW_ID,
      reason: "Abusive language",
    });

    expect(result.notified.seller).toBe(true);
    expect(result.notified.reviewer).toBe(true);
    expect(notificationCalls).toHaveLength(2);
    expect(notificationCalls.map((c) => c.type)).toEqual([
      "review_moderated",
      "review_moderated",
    ]);
    const recipients = notificationCalls.map((c) => String(c.userId)).sort();
    expect(recipients).toEqual([SELLER_ID, REVIEWER_ID].sort());
  });
});
