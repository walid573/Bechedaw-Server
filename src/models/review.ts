import mongoose, { Schema, model, type Model } from "mongoose";

export interface ReviewDocument {
  _id: mongoose.Types.ObjectId;
  listingId: mongoose.Types.ObjectId;
  orderId: mongoose.Types.ObjectId;
  reviewerId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  rating: number;
  comment: string;
  createdAt: Date;
  updatedAt: Date;
}

export type ReviewModel = Model<ReviewDocument>;

/** Mongoose schema for the `reviews` collection (doc 03 §3.6). */
const reviewSchema = new Schema<ReviewDocument, ReviewModel>(
  {
    listingId: {
      type: Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
    },
    reviewerId: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      required: true,
    },
    sellerId: {
      type: Schema.Types.ObjectId,
      ref: "UserProfile",
      required: true,
    },
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
    },
    comment: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1000,
    },
  },
  { timestamps: true, collection: "reviews" },
);

reviewSchema.index({ listingId: 1 });
reviewSchema.index({ orderId: 1 }, { unique: true });
reviewSchema.index({ reviewerId: 1 });
reviewSchema.index({ sellerId: 1 });
reviewSchema.index({ rating: -1 });
reviewSchema.index({ createdAt: -1 });

export const Review = model<ReviewDocument, ReviewModel>(
  "Review",
  reviewSchema,
  "reviews",
) as ReviewModel;

export default Review;
