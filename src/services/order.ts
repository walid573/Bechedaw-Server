import { Types } from "mongoose";
import { Order } from "../models/order";
import { ForbiddenError, NotFoundError, ValidationError } from "../shared/http/errors";
import { type AuthUser } from "../shared/middleware/auth";

export interface DeliveredOrderPayload {
  id: string;
  orderNumber: string;
  status: "delivered";
  deliveredAt: string;
}

/**
 * Marks a `paid` order as `delivered` (doc 04 §7: POST /orders/:id/deliver).
 * Only the seller who owns the order may call this; any other state is rejected.
 */
export async function markOrderDelivered(
  orderId: string,
  user: AuthUser,
): Promise<DeliveredOrderPayload> {
  if (!Types.ObjectId.isValid(orderId)) {
    throw new ValidationError("Invalid order ID format");
  }

  const order = await Order.findById(orderId);
  if (!order) {
    throw new NotFoundError("Order", orderId);
  }

  if (order.sellerId.toString() !== user._id) {
    throw new ForbiddenError("Only the seller of this order can mark it delivered");
  }

  if (order.status !== "paid") {
    throw new ValidationError("Invalid state transition: order must be paid", {
      currentStatus: order.status,
    });
  }

  const deliveredAt = new Date();
  order.status = "delivered";
  order.deliveredAt = deliveredAt;
  await order.save();

  return {
    id: String(order._id),
    orderNumber: order.orderNumber,
    status: "delivered",
    deliveredAt: deliveredAt.toISOString(),
  };
}
