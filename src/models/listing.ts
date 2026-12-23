import mongoose, { Schema, model, type Model } from "mongoose";

export interface ListingInput {
  sellerId: string;
  categoryId: string;
  title: string;
  description: string;
  price: number;
  condition: "new" | "like_new" | "good" | "fair";
  images?: string[];
  location?: string;
}

export interface ListingDocument {
  _id: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  categoryId: mongoose.Types.ObjectId;
  title: string;
  description: string;
  price: number;
  condition: "new" | "like_new" | "good" | "fair";
  images: string[];
  location: string | null;
  status: "pending" | "active" | "rejected" | "sold" | "removed";
  approvedAt: Date | null;
  approvedBy: mongoose.Types.ObjectId | null;
  rejectionReason: string | null;
  /** Admin-curated homepage feature flag. Only meaningful while `active`. */
  isFeatured: boolean;
  /** Soft-removal audit fields (set when an admin removes an active listing). */
  removedAt: Date | null;
  removedBy: mongoose.Types.ObjectId | null;
  removalReason: string | null;
  /** Public detail-page view count used for popularity sorting. Server-managed only. */
  views: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListingModel extends Model<ListingDocument> {
  findActiveSellerListings: (
    sellerId: mongoose.Types.ObjectId,
  ) => Promise<ListingDocument[]>;
  findByCategoryAndStatus: (
    categoryId: mongoose.Types.ObjectId,
    status: "active" | "pending" | "rejected" | "sold" | "removed",
  ) => Promise<ListingDocument[]>;
}

/** Mongoose schema for the `listings` collection (doc 03 §3.3). */
const listingSchema = new Schema<ListingDocument, ListingModel>(
  {
    sellerId: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      required: true,
    },
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: "Category",
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    condition: {
      type: String,
      enum: ["new", "like_new", "good", "fair"],
      required: true,
    },
    images: {
      type: [String],
      default: [],
    },
    location: {
      type: String,
      default: null,
    },
    status: {
      type: String,
      enum: ["pending", "active", "rejected", "sold", "removed"],
      default: "pending",
    },
    // Server-managed (admin feature/unfeature only). Legacy documents without
    // the flag read as false; featured queries always also filter active.
    isFeatured: {
      type: Boolean,
      default: false,
    },
    removedAt: {
      type: Date,
      default: null,
    },
    removedBy: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      default: null,
    },
    removalReason: {
      type: String,
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    approvedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
    },
    // Server-managed popularity counter. Clients can never set it directly
    // (create/update schemas are strict); it only moves via the dedicated
    // view-recording service. Missing on legacy documents reads as 0.
    views: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true, collection: "listings" },
);

// Indexes per doc 03 §3.3: { sellerId: 1 }, { categoryId: 1 }, { status: 1 }, { price: 1 }, { createdAt: -1 }, text index, compound
listingSchema.index({ sellerId: 1 });
listingSchema.index({ categoryId: 1 });
listingSchema.index({ status: 1 });
listingSchema.index({ price: 1 });
listingSchema.index({ createdAt: -1 });
listingSchema.index({ title: "text", description: "text" });
listingSchema.index({ categoryId: 1, status: 1, price: 1 });
// Public browse always filters status="active" first, then sorts. These
// compounds serve the default newest sort and the popularity/name sorts
// without an in-memory sort step.
listingSchema.index({ status: 1, createdAt: -1 });
listingSchema.index({ status: 1, views: -1, createdAt: -1 });
listingSchema.index({ status: 1, title: 1 });
// Featured homepage query: active + featured, newest first.
listingSchema.index({ status: 1, isFeatured: 1, createdAt: -1 });

// Helper methods
listingSchema.statics.findActiveSellerListings = function (
  sellerId: mongoose.Types.ObjectId,
) {
  return this.find({ sellerId, status: "active" });
};

listingSchema.statics.findByCategoryAndStatus = function (
  categoryId: mongoose.Types.ObjectId,
  status: "active" | "pending" | "rejected" | "sold",
) {
  return this.find({ categoryId, status });
};

export const Listing = model<ListingDocument, ListingModel>(
  "Listing",
  listingSchema,
  "listings",
) as ListingModel;

export default Listing;