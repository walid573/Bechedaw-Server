/**
 * Milestone 3 order-status migration (explicit, idempotent — never run on
 * application startup). Run manually via:
 *
 *   bun run migrate:orders        (development and production)
 *
 * Mapping (preserves paidAt/deliveredAt/cancelledAt/paymentId/amount):
 *   paid    -> confirmed   (confirmedAt := paidAt when present)
 *   failed  -> cancelled   (cancelledAt := cancelledAt ?? updatedAt ?? now)
 *   pending / confirmed / shipped / delivered / cancelled / refunded: unchanged
 *
 * Any other unexpected status is reported as a WARNING and left untouched
 * for operator review — records are never discarded. Safe to run repeatedly:
 * converted documents no longer match the source filters.
 *
 * Payment records are not modified.
 */
import { connectToDatabase, disconnectFromDatabase } from "../config/mongoose.ts";
import { Order } from "../models/order.ts";

const NEW_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
] as const;

async function migrateOrderStatuses(): Promise<void> {
  await connectToDatabase();

  const before = await Order.aggregate<{ _id: string; count: number }>([
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  console.log("Before:", JSON.stringify(before));

  // paid -> confirmed, carrying paidAt into confirmedAt when available.
  // Native collection updates are used for aggregation pipelines (Mongoose
  // update typing does not accept pipeline stages on typed models).
  const withPaidAt = await Order.collection.updateMany(
    { status: "paid", paidAt: { $ne: null, $exists: true } },
    [
      {
        $set: {
          status: "confirmed",
          confirmedAt: "$paidAt",
        },
      },
    ],
  );
  const withoutPaidAt = await Order.collection.updateMany(
    { status: "paid" },
    { $set: { status: "confirmed" } },
  );

  // Legacy `failed` orders (dead enum value, never written by services)
  // become cancelled — logged counts below make this explicit, not silent.
  const failedToCancelled = await Order.collection.updateMany(
    { status: "failed" },
    [
      {
        $set: {
          status: "cancelled",
          cancelledAt: {
            $ifNull: ["$cancelledAt", { $ifNull: ["$updatedAt", "$$NOW"] }],
          },
        },
      },
    ],
  );

  const after = await Order.aggregate<{ _id: string; count: number }>([
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  console.log("After:", JSON.stringify(after));
  console.log(
    `Converted paid->confirmed: ${withPaidAt.modifiedCount + withoutPaidAt.modifiedCount} ` +
      `(with paidAt: ${withPaidAt.modifiedCount}), failed->cancelled: ${failedToCancelled.modifiedCount}`,
  );

  const unexpected = after.filter(
    (row) => !(NEW_STATUSES as readonly string[]).includes(row._id),
  );
  if (unexpected.length > 0) {
    console.warn(
      "WARNING: orders with unexpected statuses left untouched for operator review:",
      JSON.stringify(unexpected),
    );
  } else {
    console.log("All orders now carry lifecycle statuses. Migration complete (idempotent).");
  }

  await disconnectFromDatabase();
}

migrateOrderStatuses().catch(async (error) => {
  console.error("Order status migration failed:", error);
  await disconnectFromDatabase().catch(() => undefined);
  process.exit(1);
});
