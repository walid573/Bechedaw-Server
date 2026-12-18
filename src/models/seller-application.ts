import mongoose, { Schema, model, models, type Model } from "mongoose";
import { type UserRole, type SellerStatus } from "./user";

export interface SellerApplicationDocument {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  status: "pending" | "approved" | "rejected";
  data: Record<string, any>;
  submittedAt: Date;
  reviewedBy?: mongoose.Types.ObjectId | null;
  reviewedAt?: Date | null;
  reason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SellerApplicationModel extends Model<SellerApplicationDocument> {}

const sellerApplicationSchema = new Schema<SellerApplicationDocument, SellerApplicationModel>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      required: true,
    },
    data: {
      type: Object,
      required: true,
    },
    submittedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reason: {
      type: String,
      default: null,
    },
  },
  { timestamps: true, collection: "sellerApplications" },
);

// Indexes
sellerApplicationSchema.index({ userId: 1 }, { unique: true });
sellerApplicationSchema.index({ status: 1 });
sellerApplicationSchema.index({ submittedAt: -1 });

export const SellerApplication = model<SellerApplicationDocument, SellerApplicationModel>(
  "SellerApplication",
  sellerApplicationSchema,
  "sellerApplications",
) as SellerApplicationModel;

export default SellerApplication;