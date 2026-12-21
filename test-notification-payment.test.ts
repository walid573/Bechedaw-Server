/**
 * Stripe webhook notification tests.
 *
 * Verifies that a buyer is notified ONLY on a genuine successful fulfillment,
 * and never on amount/currency mismatch, duplicate deliveries, or non-paid
 * outcomes. Models are mocked; the Stripe event is a plain object.
 */

import { describe, it, expect, mock, beforeEach } from "bun:test";
import { Types } from "mongoose";

const BUYER_ID = "6b25301069dfe59362a68e9c";
const SELLER_ID = "6b25301069dfe59362a68e9d";
const ORDER_ID = "6b27f8c94f9554a9f1d570cc";
const PAYMENT_ID = "6b27f8c94f9554a9f1d570cd";
const LISTING_ID = "6b27f8c94f9554a9f1d570ce";

interface NotificationCall {
  userId: unknown;
  type: string;
  title: string;
  body: string;
  relatedId?: unknown;
}

let notificationCalls: NotificationCall[] = [];
let processedEventIds: string[] = [];

function resetCalls() {
  notificationCalls = [];
  processedEventIds = [];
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
/* Payment / Order / Listing mocks                                    */
/* ------------------------------------------------------------------ */

const paymentDoc = {
  _id: new Types.ObjectId(PAYMENT_ID),
  orderId: new Types.ObjectId(ORDER_ID),
  buyerId: new Types.ObjectId(BUYER_ID),
  sellerId: new Types.ObjectId(SELLER_ID),
  listingId: new Types.ObjectId(LISTING_ID),
  amount: 21000,
  currency: "BDT",
  status: "pending",
};

mock.module("./src/models/payment.ts", () => ({
  PAYMENT_STATUSES: ["pending", "paid", "failed", "expired", "refunded"],
  Payment: {
    findOne: () => ({
      lean: async () => ({
        ...paymentDoc,
        processedEventIds: [...processedEventIds],
      }),
    }),
    findOneAndUpdate: () => ({
      lean: async () => ({ ...paymentDoc, status: "paid" }),
    }),
    startSession: async () => ({
      withTransaction: async () => {
        throw Object.assign(new Error("Transactions not supported"), { code: 20 });
      },
      endSession: async () => undefined,
    }),
  },
}));

mock.module("./src/models/order.ts", () => ({
  ORDER_STATUSES: ["pending", "paid", "delivered", "failed", "cancelled"],
  Order: {
    findById: () => ({
      select: () => ({ session: () => ({ lean: async () => ({ status: "pending" }) }) }),
      lean: async () => ({
        _id: new Types.ObjectId(ORDER_ID),
        orderNumber: "ORD-TEST1234",
        buyerId: new Types.ObjectId(BUYER_ID),
        sellerId: new Types.ObjectId(SELLER_ID),
        listingId: new Types.ObjectId(LISTING_ID),
        amount: 21000,
        currency: "BDT",
        status: "pending",
      }),
    }),
    findOneAndUpdate: () => ({
      lean: async () => ({ _id: new Types.ObjectId(ORDER_ID), status: "paid" }),
    }),
  },
}));

mock.module("./src/models/listing.ts", () => ({
  Listing: {
    findById: () => ({
      select: () => ({ session: () => ({ lean: async () => ({ status: "active" }) }) }),
    }),
    findOneAndUpdate: () => ({
      lean: async () => ({ _id: new Types.ObjectId(LISTING_ID), status: "sold" }),
    }),
  },
}));

const { handleStripeWebhookEvent } = await import("./src/services/stripe-webhook");

function paidSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_test_123",
    payment_status: "paid",
    amount_total: 21000 * 100,
    currency: "bdt",
    payment_intent: "pi_test_123",
    metadata: {
      orderId: ORDER_ID,
      paymentId: PAYMENT_ID,
      listingId: LISTING_ID,
    },
    ...overrides,
  };
}

function completedEvent(session: Record<string, unknown>, eventId = "evt_1") {
  return {
    id: eventId,
    type: "checkout.session.completed",
    data: { object: session },
  };
}

beforeEach(() => {
  resetCalls();
});

describe("stripe webhook payment notifications", () => {
  it("notifies the buyer on a genuine successful fulfillment", async () => {
    const result = await handleStripeWebhookEvent(
      completedEvent(paidSession()) as never,
    );

    expect(result.outcome).toBe("fulfilled");
    expect(notificationCalls).toHaveLength(1);
    expect(notificationCalls[0]!.type).toBe("payment_success");
    expect(String(notificationCalls[0]!.userId)).toBe(BUYER_ID);
    expect(String(notificationCalls[0]!.relatedId)).toBe(ORDER_ID);
  });

  it("does not notify on an amount/currency mismatch", async () => {
    const result = await handleStripeWebhookEvent(
      completedEvent(paidSession({ amount_total: 1 })) as never,
    );

    expect(result.outcome).toBe("mismatch");
    expect(notificationCalls).toHaveLength(0);
  });

  it("does not notify when the event was already processed (duplicate)", async () => {
    processedEventIds = ["evt_dup"];

    const result = await handleStripeWebhookEvent(
      completedEvent(paidSession(), "evt_dup") as never,
    );

    expect(result.outcome).toBe("duplicate");
    expect(notificationCalls).toHaveLength(0);
  });

  it("does not notify for an unpaid completed session", async () => {
    const result = await handleStripeWebhookEvent(
      completedEvent(paidSession({ payment_status: "unpaid" })) as never,
    );

    expect(result.outcome).toBe("awaiting_async_payment");
    expect(notificationCalls).toHaveLength(0);
  });

  it("does not notify for an expired session", async () => {
    const result = await handleStripeWebhookEvent({
      id: "evt_exp",
      type: "checkout.session.expired",
      data: { object: paidSession({ payment_status: "unpaid" }) },
    } as never);

    expect(result.outcome).toBe("expired");
    expect(notificationCalls).toHaveLength(0);
  });
});
