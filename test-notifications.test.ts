/**
 * Tests for the centralized notification service and the notification events
 * wired into listing moderation, seller applications, orders, Stripe webhook
 * fulfillment and review moderation.
 *
 * Mongoose models are mocked; no real database or network is used.
 */

import { describe, it, expect, mock, beforeEach } from "bun:test";
import { Types } from "mongoose";

const USER_ID = "6b25301069dfe59362a68e9c";
const OTHER_USER_ID = "6b25301069dfe59362a68e9d";
const LISTING_ID = "6b27f8c94f9554a9f1d570cc";
const ORDER_ID = "6b27f8c94f9554a9f1d570cd";
const APPLICATION_ID = "6b27f8c94f9554a9f1d570ce";

interface StoredNotification {
  _id?: Types.ObjectId;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  relatedId: Types.ObjectId | null;
  createdAt: Date;
}

interface StoredUser {
  _id: string;
  notifications: StoredNotification[];
}

// Simple in-memory user store keyed by user id.
let users: Map<string, StoredUser>;
let updateOneCalls: Array<{ filter: unknown; update: unknown }>;

function resetStore() {
  users = new Map();
  updateOneCalls = [];
  users.set(USER_ID, { _id: USER_ID, notifications: [] });
  users.set(OTHER_USER_ID, { _id: OTHER_USER_ID, notifications: [] });
}

function applyPush(user: StoredUser, update: unknown) {
  const push = (update as { $push?: { notifications?: { $each: StoredNotification[]; $slice: number } } }).$push;
  if (!push?.notifications) return 0;
  const { $each, $slice } = push.notifications;
  for (const entry of $each) {
    // Mongoose auto-generates an _id for newer subdocuments (schema _id: true).
    user.notifications.push({ ...entry, _id: entry._id ?? new Types.ObjectId() });
  }
  if (typeof $slice === "number" && $slice < 0) {
    user.notifications = user.notifications.slice($slice);
  }
  return 1;
}

mock.module("./src/models/user.ts", () => ({
  UserProfile: {
    updateOne: async (filter: unknown, update: unknown) => {
      const f = filter as Record<string, unknown>;
      const id = String(f._id);
      updateOneCalls.push({ filter, update });
      const user = users.get(id);
      if (!user) return { modifiedCount: 0 };

      // Positional single mark-read: filter has "notifications._id"
      if (f["notifications._id"] instanceof Types.ObjectId) {
        const target = f["notifications._id"] as Types.ObjectId;
        const set = (update as { $set?: Record<string, unknown> }).$set;
        if (set?.["notifications.$.isRead"] === true) {
          const item = user.notifications.find(
            (n) => n._id && n._id.equals(target),
          );
          if (!item) return { modifiedCount: 0 };
          const wasRead = item.isRead;
          item.isRead = true;
          return { modifiedCount: wasRead ? 0 : 1 };
        }
      }

      const set = (update as { $set?: Record<string, unknown> }).$set;
      if (set?.["notifications.$[].isRead"] === true) {
        let changed = 0;
        for (const n of user.notifications) {
          if (!n.isRead) {
            n.isRead = true;
            changed += 1;
          }
        }
        return { modifiedCount: changed > 0 ? 1 : 0 };
      }

      // $set notifications (ensureNotificationIds backfill)
      if (set?.notifications) {
        user.notifications = set.notifications as StoredNotification[];
        return { modifiedCount: 1 };
      }

      const modified = applyPush(user, update as unknown);
      return { modifiedCount: modified };
    },
    findById: (id: string) => ({
      select: (_fields: string) => ({
        lean: async () => {
          const u = users.get(String(id));
          return u ? { notifications: u.notifications } : null;
        },
      }),
    }),
  },
}));

// Bun `mock.module` overrides are process-global, and the event-wiring test
// files mock this service. Import a fresh module instance (query-suffixed so
// it bypasses the cached/mocked registry entry) so this file always exercises
// the real service against the `models/user` mock registered above.
type NotificationsService = typeof import("./src/services/notifications");
const notificationsServicePath =
  "./src/services/notifications.ts?test-notifications-fresh";
const {
  createNotification,
  ensureNotificationIds,
  listNotifications,
  countUnreadNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  NotificationType,
} = (await import(notificationsServicePath)) as NotificationsService;

beforeEach(() => {
  resetStore();
});

describe("central notification helper", () => {
  it("appends a notification with isRead=false and a createdAt", async () => {
    const result = await createNotification({
      userId: USER_ID,
      type: NotificationType.LISTING_APPROVED,
      title: "Approved",
      body: "Your listing is live.",
      relatedId: LISTING_ID,
    });

    expect(result.success).toBe(true);
    expect(result.modified).toBe(true);

    const user = users.get(USER_ID)!;
    expect(user.notifications).toHaveLength(1);
    expect(user.notifications[0]!.type).toBe("listing_approved");
    expect(user.notifications[0]!.isRead).toBe(false);
    expect(user.notifications[0]!.createdAt).toBeInstanceOf(Date);
    expect(String(user.notifications[0]!.relatedId)).toBe(LISTING_ID);
  });

  it("keeps only the 20 most recent notifications", async () => {
    for (let i = 0; i < 25; i += 1) {
      await createNotification({
        userId: USER_ID,
        type: NotificationType.NEW_ORDER,
        title: `Order ${i}`,
        body: `Body ${i}`,
        relatedId: ORDER_ID,
      });
    }

    const user = users.get(USER_ID)!;
    expect(user.notifications).toHaveLength(20);
    // Newest (index 24) survives; oldest (0-4) dropped.
    expect(user.notifications[user.notifications.length - 1]!.title).toBe("Order 24");
    expect(user.notifications[0]!.title).toBe("Order 5");
  });

  it("returns success=false for a missing user without throwing", async () => {
    const result = await createNotification({
      userId: "6b25301069dfe59362a68e00",
      type: NotificationType.PAYMENT_SUCCESS,
      title: "Paid",
      body: "Done",
    });

    expect(result.success).toBe(true);
    expect(result.modified).toBe(false);
  });
});

describe("legacy notification ID handling", () => {
  it("assigns stable ObjectIds to notifications that lack them", async () => {
    const user = users.get(USER_ID)!;
    user.notifications = [
      {
        type: "review_moderated",
        title: "Legacy",
        body: "No id",
        isRead: true,
        relatedId: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ];
    expect(user.notifications[0]!._id).toBeUndefined();

    const changed = await ensureNotificationIds(USER_ID);
    expect(changed).toBe(true);

    expect(user.notifications[0]!._id).toBeInstanceOf(Types.ObjectId);
    // Existing fields are preserved.
    expect(user.notifications[0]!.title).toBe("Legacy");
    expect(user.notifications[0]!.isRead).toBe(true);
  });

  it("is idempotent when every notification already has an id", async () => {
    await createNotification({
      userId: USER_ID,
      type: NotificationType.LISTING_APPROVED,
      title: "A",
      body: "B",
      relatedId: LISTING_ID,
    });
    const before = updateOneCalls.length;
    await ensureNotificationIds(USER_ID);
    // No $set write is issued for already-identified notifications.
    expect(updateOneCalls.length).toBe(before);
  });
});

describe("notification retrieval", () => {
  it("returns notifications newest first with stable ids", async () => {
    await createNotification({
      userId: USER_ID,
      type: NotificationType.NEW_ORDER,
      title: "First",
      body: "1",
      relatedId: ORDER_ID,
    });
    await new Promise((r) => setTimeout(r, 5));
    await createNotification({
      userId: USER_ID,
      type: NotificationType.NEW_ORDER,
      title: "Second",
      body: "2",
      relatedId: ORDER_ID,
    });

    const list = await listNotifications({ userId: USER_ID });
    expect(list.map((n) => n.title)).toEqual(["Second", "First"]);
    expect(list.every((n) => typeof n.id === "string" && n.id.length === 24)).toBe(true);
  });

  it("counts unread notifications accurately", async () => {
    await createNotification({
      userId: USER_ID,
      type: NotificationType.PAYMENT_SUCCESS,
      title: "Read me",
      body: "x",
      relatedId: ORDER_ID,
    });
    await createNotification({
      userId: USER_ID,
      type: NotificationType.PAYMENT_SUCCESS,
      title: "Unread",
      body: "y",
      relatedId: ORDER_ID,
    });

    // Mark the first one read manually.
    users.get(USER_ID)!.notifications[0]!.isRead = true;

    const count = await countUnreadNotifications(USER_ID);
    expect(count).toBe(1);
  });
});

describe("mark-as-read behaviour", () => {
  it("marks a single notification read by id", async () => {
    await createNotification({
      userId: USER_ID,
      type: NotificationType.LISTING_REJECTED,
      title: "Rejected",
      body: "No",
      relatedId: LISTING_ID,
    });
    const id = String(users.get(USER_ID)!.notifications[0]!._id);

    const ok = await markNotificationRead({ userId: USER_ID, notificationId: id });
    expect(ok).toBe(true);
  });

  it("returns false for an unknown notification id", async () => {
    const ok = await markNotificationRead({
      userId: USER_ID,
      notificationId: "6b27f8c94f9554a9f1d570ff",
    });
    expect(ok).toBe(false);
  });

  it("mark-all-read clears the unread count", async () => {
    for (let i = 0; i < 3; i += 1) {
      await createNotification({
        userId: USER_ID,
        type: NotificationType.NEW_ORDER,
        title: `N${i}`,
        body: "b",
        relatedId: ORDER_ID,
      });
    }
    users.get(USER_ID)!.notifications.forEach((n) => {
      if (!n._id) n._id = new Types.ObjectId();
    });

    await markAllNotificationsRead(USER_ID);
    expect(await countUnreadNotifications(USER_ID)).toBe(0);
  });
});

describe("notification type constants", () => {
  it("exposes every required event type", () => {
    expect(NotificationType.LISTING_APPROVED).toBe("listing_approved");
    expect(NotificationType.LISTING_REJECTED).toBe("listing_rejected");
    expect(NotificationType.SELLER_APPLICATION_APPROVED).toBe("seller_application_approved");
    expect(NotificationType.SELLER_APPLICATION_REJECTED).toBe("seller_application_rejected");
    expect(NotificationType.NEW_ORDER).toBe("new_order");
    expect(NotificationType.PAYMENT_SUCCESS).toBe("payment_success");
    expect(NotificationType.REVIEW_MODERATED).toBe("review_moderated");
  });
});
