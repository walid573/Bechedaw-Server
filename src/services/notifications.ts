import { Types } from "mongoose";
import { UserProfile } from "../models/user.ts";

/** Stable set of notification types used across the marketplace. */
export const NOTIFICATION_TYPES = [
  "listing_approved",
  "listing_rejected",
  "seller_application_approved",
  "seller_application_rejected",
  "new_order",
  "payment_success",
  "payment_received",
  "order_confirmed",
  "order_shipped",
  "order_delivered",
  "order_cancelled",
  "order_expired",
  "refund_completed",
  "order_refunded",
  "review_moderated",
  "listing_removed",
  "seller_suspended",
  "seller_restored",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NotificationType = {
  LISTING_APPROVED: "listing_approved" as const,
  LISTING_REJECTED: "listing_rejected" as const,
  SELLER_APPLICATION_APPROVED: "seller_application_approved" as const,
  SELLER_APPLICATION_REJECTED: "seller_application_rejected" as const,
  NEW_ORDER: "new_order" as const,
  PAYMENT_SUCCESS: "payment_success" as const,
  PAYMENT_RECEIVED: "payment_received" as const,
  ORDER_CONFIRMED: "order_confirmed" as const,
  ORDER_SHIPPED: "order_shipped" as const,
  ORDER_DELIVERED: "order_delivered" as const,
  ORDER_CANCELLED: "order_cancelled" as const,
  ORDER_EXPIRED: "order_expired" as const,
  REFUND_COMPLETED: "refund_completed" as const,
  ORDER_REFUNDED: "order_refunded" as const,
  REVIEW_MODERATED: "review_moderated" as const,
  LISTING_REMOVED: "listing_removed" as const,
  SELLER_SUSPENDED: "seller_suspended" as const,
  SELLER_RESTORED: "seller_restored" as const,
} as const;

export interface CreateNotificationInput {
  userId: Types.ObjectId | string;
  type: NotificationType;
  title: string;
  body: string;
  relatedId?: Types.ObjectId | string | null;
}

export interface NotificationResult {
  success: boolean;
  modified: boolean;
}

/**
 * Appends a notification to a user's embedded `notifications[]` array.
 *
 * - Keeps only the 20 most recent notifications via `$slice: -20`.
 * - Defaults `isRead` to `false` and sets `createdAt` on the server.
 * - Best-effort: a missing user or database error never throws, so a failed
 *   notification can never reverse or crash a successful business operation.
 * - Returns whether the write was acknowledged and whether a document matched.
 */
export async function createNotification(
  input: CreateNotificationInput,
): Promise<NotificationResult> {
  const userId =
    input.userId instanceof Types.ObjectId
      ? input.userId
      : new Types.ObjectId(String(input.userId));

  const relatedId =
    input.relatedId == null
      ? null
      : input.relatedId instanceof Types.ObjectId
        ? input.relatedId
        : new Types.ObjectId(String(input.relatedId));

  try {
    const result = await UserProfile.updateOne(
      { _id: userId },
      {
        $push: {
          notifications: {
            $each: [
              {
                type: input.type,
                title: input.title,
                body: input.body,
                isRead: false,
                relatedId,
                createdAt: new Date(),
              },
            ],
            $slice: -20,
          },
        },
      },
    );

    return {
      success: true,
      modified: result.modifiedCount > 0,
    };
  } catch {
    return { success: false, modified: false };
  }
}

/**
 * Safely assigns stable `_id`s to any embedded notifications that lack them.
 *
 * Mongoose only generates `_id` for newly pushed subdocuments; notifications
 * written before the schema change (when `{ _id: false }` was in effect) do not
 * have one. This function is idempotent: users whose notifications already all
 * have `_id` are skipped, and no notification is ever deleted or reordered.
 *
 * Bounded to a single user so it can be called lazily per request without
 * scanning the whole collection.
 */
export async function ensureNotificationIds(
  userId: Types.ObjectId | string,
): Promise<boolean> {
  const id =
    userId instanceof Types.ObjectId ? userId : new Types.ObjectId(String(userId));

  const profile = await UserProfile.findById(id)
    .select("notifications")
    .lean<{ notifications?: Array<{ _id?: Types.ObjectId }> | null }>();

  const notifications = profile?.notifications ?? [];
  if (notifications.length === 0) return true;

  const missingId = notifications.some((n) => !n._id);
  if (!missingId) return true;

  const updated = notifications.map((n) => ({
    ...n,
    _id: n._id ?? new Types.ObjectId(),
  }));

  const result = await UserProfile.updateOne(
    { _id: id },
    { $set: { notifications: updated } },
  );
  return result.modifiedCount > 0 || true;
}

/**
 * Returns the authenticated user's notifications, newest first, bounded by
 * `limit` (max 20). Ensures legacy notifications have stable IDs before
 * returning them so clients can reference each notification by `id`.
 */
export async function listNotifications(options: {
  userId: Types.ObjectId | string;
  limit?: number;
}): Promise<Array<{
  id: string;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  relatedId: Types.ObjectId | null;
  createdAt: Date;
}>> {
  const userId =
    options.userId instanceof Types.ObjectId
      ? options.userId
      : new Types.ObjectId(String(options.userId));

  await ensureNotificationIds(userId);

  const limit = Math.min(Math.max(options.limit ?? 20, 1), 20);

  const profile = await UserProfile.findById(userId)
    .select("notifications")
    .lean<{ notifications?: Array<{
      _id?: Types.ObjectId;
      type: string;
      title: string;
      body: string;
      isRead: boolean;
      relatedId: Types.ObjectId | null;
      createdAt: Date;
    }> | null }>();

  const notifications = (profile?.notifications ?? [])
    .map((n) => ({
      id: n._id ? String(n._id) : String(n.createdAt.getTime()),
      type: n.type,
      title: n.title,
      body: n.body,
      isRead: n.isRead,
      relatedId: n.relatedId ?? null,
      createdAt: n.createdAt,
    }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);

  return notifications;
}

export async function countUnreadNotifications(
  userId: Types.ObjectId | string,
): Promise<number> {
  const id =
    userId instanceof Types.ObjectId ? userId : new Types.ObjectId(String(userId));

  await ensureNotificationIds(id);

  const profile = await UserProfile.findById(id)
    .select("notifications")
    .lean<{ notifications?: Array<{ isRead: boolean }> | null }>();

  return (profile?.notifications ?? []).filter((n) => !n.isRead).length;
}

export async function markNotificationRead(options: {
  userId: Types.ObjectId | string;
  notificationId: string;
}): Promise<boolean> {
  const userId =
    options.userId instanceof Types.ObjectId
      ? options.userId
      : new Types.ObjectId(String(options.userId));

  await ensureNotificationIds(userId);

  if (!Types.ObjectId.isValid(options.notificationId)) return false;

  const result = await UserProfile.updateOne(
    {
      _id: userId,
      "notifications._id": new Types.ObjectId(options.notificationId),
    },
    { $set: { "notifications.$.isRead": true } },
  );
  return result.modifiedCount > 0;
}

export async function markAllNotificationsRead(
  userId: Types.ObjectId | string,
): Promise<number> {
  const id =
    userId instanceof Types.ObjectId ? userId : new Types.ObjectId(String(userId));

  await ensureNotificationIds(id);

  const result = await UserProfile.updateOne(
    { _id: id },
    { $set: { "notifications.$[].isRead": true } },
  );
  return result.modifiedCount > 0 ? 1 : 0;
}
