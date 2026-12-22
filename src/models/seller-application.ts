import mongoose, { Schema, model, type Model } from "mongoose";

export interface SellerVerificationDocumentRef {
  /** Internal GridFS files._id in the private verification bucket. Never expose publicly. */
  fileId: mongoose.Types.ObjectId;
  contentType: "application/pdf" | "image/jpeg" | "image/png";
  extension: "pdf" | "jpg" | "png";
  sizeBytes: number;
  uploadedAt: Date;
}

export interface SellerApplicationDocument {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  status: "pending" | "approved" | "rejected";
  data: Record<string, any>;
  submittedAt: Date;
  /** Internal pointer + safe metadata for the applicant's private verification document. */
  verificationDocument?: SellerVerificationDocumentRef | null;
  reviewedBy?: mongoose.Types.ObjectId | null;
  reviewedAt?: Date | null;
  reason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SellerApplicationModel extends Model<SellerApplicationDocument> {}

const verificationDocumentSchema = new Schema<SellerVerificationDocumentRef>(
  {
    fileId: { type: Schema.Types.ObjectId, required: true },
    contentType: {
      type: String,
      enum: ["application/pdf", "image/jpeg", "image/png"],
      required: true,
    },
    extension: { type: String, enum: ["pdf", "jpg", "png"], required: true },
    sizeBytes: { type: Number, required: true, min: 1 },
    uploadedAt: { type: Date, required: true },
  },
  { _id: false },
);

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
    verificationDocument: {
      type: verificationDocumentSchema,
      default: null,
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
