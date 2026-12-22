/**
 * Milestone 3 Phase 2 refund-fields backfill (explicit, idempotent — never run
 * on application startup). Run manually via:
 *
 *   bun run migrate:refunds        (development and production)
 *
 * Backfills only missing fields on legacy documents:
 *   payments: refundStatus = "none" and null refund metadata fields
 *   orders:   refundedAt = null
 *
 * Preserves every existing payment/order status and history; does not alter
 * paid/refunded records created by Phase 2. Safe to run repeatedly (documents
 * that already carry `refundStatus` / `refundedAt` are skipped). Also ensures
 * the Phase 2 indexes are present.
 */
import { connectToDatabase, disconnectFromDatabase } from "../config/mongoose.ts";
import { Order } from "../models/order.ts";
import { Payment } from "../models/payment.ts";

async function migratePaymentRefunds(): Promise<void> {
  await connectToDatabase();

  const paymentsMissing = await Payment.collection.countDocuments({
    refundStatus: { $exists: false },
  });
  const ordersMissing = await Order.collection.countDocuments({
    refundedAt: { $exists: false },
  });
  console.log(
    `Before: payments missing refund fields: ${paymentsMissing}, orders missing refundedAt: ${ordersMissing}`,
  );

  const paymentsResult = await Payment.collection.updateMany(
    { refundStatus: { $exists: false } },
    [
      {
        $set: {
          refundStatus: "none",
          refundId: { $ifNull: ["$refundId", null] },
          refundAmount: { $ifNull: ["$refundAmount", null] },
          refundRequestedAt: { $ifNull: ["$refundRequestedAt", null] },
          refundRequestedBy: { $ifNull: ["$refundRequestedBy", null] },
          refundFailedAt: { $ifNull: ["$refundFailedAt", null] },
          refundFailureReason: { $ifNull: ["$refundFailureReason", null] },
          manualReviewResolvedAt: { $ifNull: ["$manualReviewResolvedAt", null] },
        },
      },
    ],
  );

  const ordersResult = await Order.collection.updateMany(
    { refundedAt: { $exists: false } },
    { $set: { refundedAt: null } },
  );

  // Ensure the refund uniqueness/filter indexes declared on the models exist.
  await Payment.createIndexes();
  await Order.createIndexes();

  console.log(
    `Backfilled payments: ${paymentsResult.modifiedCount}, orders: ${ordersResult.modifiedCount}`,
  );

  const remainingPayments = await Payment.collection.countDocuments({
    refundStatus: { $exists: false },
  });
  const remainingOrders = await Order.collection.countDocuments({
    refundedAt: { $exists: false },
  });
  const statusCounts = await Payment.aggregate<{ _id: string; count: number }>([
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  console.log("After: payment statuses unchanged:", JSON.stringify(statusCounts));
  console.log(
    `Remaining without fields — payments: ${remainingPayments}, orders: ${remainingOrders}`,
  );

  await disconnectFromDatabase();
}

migratePaymentRefunds().catch(async (error) => {
  console.error("Payment refund migration failed:", error);
  await disconnectFromDatabase().catch(() => undefined);
  process.exit(1);
});
