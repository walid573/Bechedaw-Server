import mongoose, { Schema, model, models, type Model } from "mongoose";

export const USER_ROLES = ["user", "seller", "admin"] as const;
export const SELLER_STATUSES = ["none", "pending", "approved", "rejected"] as const;

export type UserRole = (typeof USER_ROLES)[number];
export type SellerStatus = (typeof SELLER_STATUSES)[number];

const notificationSchema = new Schema(
  {
    type: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    isRead: { type: Boolean, default: false },
    relatedId: { type: Schema.Types.ObjectId, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    authUserId: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    image: { type: String, default: null },
    role: { type: String, enum: USER_ROLES, default: "user", index: true },
    sellerStatus: { type: String, enum: SELLER_STATUSES, default: "none", index: true },
    isBanned: { type: Boolean, default: false },
    wishlist: { type: [{ type: Schema.Types.ObjectId, ref: "Listing" }], default: [] },
    notifications: { type: [notificationSchema], default: [] },
  },
  { timestamps: true, collection: "users" },
);

userSchema.index({ createdAt: -1 });

export interface MarketplaceUser {
  _id: mongoose.Types.ObjectId;
  authUserId: string;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
  sellerStatus: SellerStatus;
  isBanned: boolean;
  wishlist: mongoose.Types.ObjectId[];
  notifications: Array<{
    type: string;
    title: string;
    body: string;
    isRead: boolean;
    relatedId: mongoose.Types.ObjectId | null;
    createdAt: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

export const UserProfile: Model<MarketplaceUser> =
  (models.UserProfile as Model<MarketplaceUser> | undefined) ??
  model<MarketplaceUser>("UserProfile", userSchema);
