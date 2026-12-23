import mongoose, { Schema, model, type Model } from "mongoose";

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
  { _id: true },
);

const userSchema = new Schema(
  {
    authUserId: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    image: { type: String, default: null },
    /** Seller contact number shown on the seller profile page. */
    phone: { type: String, default: "", trim: true },
    /** Seller city, e.g. "Dhaka". Rendered as "Dhaka, BD" in profile payloads. */
    city: { type: String, default: "", trim: true },
    /** Short seller bio shown on the seller profile page. */
    bio: { type: String, default: "", trim: true, maxlength: 300 },
    /** Approved business name copied from the approved seller application. */
    businessName: { type: String, default: "", trim: true, maxlength: 100 },
    /** Approved business description shown on the public seller profile. */
    businessDescription: { type: String, default: "", trim: true, maxlength: 1000 },
    /** Display language and currency for the seller's marketplace account. */
    language: { type: String, enum: ["en", "bn"], default: "en" },
    currency: { type: String, enum: ["BDT", "USD"], default: "BDT" },
    role: { type: String, enum: USER_ROLES, default: "user", index: true },
    sellerStatus: { type: String, enum: SELLER_STATUSES, default: "none", index: true },
    isBanned: { type: Boolean, default: false },
    /**
     * Seller-only suspension, distinct from an account ban: a suspended
     * seller keeps buyer access but `requireApprovedSeller` rejects every
     * seller operation. Legacy documents read as not suspended.
     */
    isSellerSuspended: { type: Boolean, default: false },
    sellerSuspendedAt: { type: Date, default: null },
    sellerSuspendedBy: { type: Schema.Types.ObjectId, ref: "UserProfile", default: null },
    sellerSuspensionReason: { type: String, default: null, maxlength: 500 },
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
  phone: string;
  city: string;
  bio: string;
  businessName: string;
  businessDescription: string;
  language: "en" | "bn";
  currency: "BDT" | "USD";
  role: UserRole;
  sellerStatus: SellerStatus;
  isBanned: boolean;
  isSellerSuspended: boolean;
  sellerSuspendedAt: Date | null;
  sellerSuspendedBy: mongoose.Types.ObjectId | null;
  sellerSuspensionReason: string | null;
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
  (mongoose.models.UserProfile as Model<MarketplaceUser> | undefined) ??
  model<MarketplaceUser>("UserProfile", userSchema);
