import mongoose, { Schema, model, type Model } from "mongoose";

export interface CategoryDocument {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
  /** Admin-uploaded category image URL; null/absent on legacy documents. */
  image?: string | null;
  /** Inactive categories are hidden from public browsing/new listings. */
  isActive: boolean;
  parentId?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CategoryModel extends Model<CategoryDocument> {}

const categorySchema = new Schema<CategoryDocument, CategoryModel>(
  {
    name: {
      type: String,
      required: true,
      unique: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
    },
    description: {
      type: String,
      default: undefined,
    },
    image: {
      type: String,
      default: null,
    },
    // Legacy documents may not have this field; treat missing as active in
    // every read path (`isActive !== false`) rather than migrating rows.
    isActive: {
      type: Boolean,
      default: true,
    },
    parentId: {
      type: Schema.Types.ObjectId,
      ref: "Category",
      default: null,
    },
  },
  { timestamps: true, collection: "categories" },
);

// Indexes
categorySchema.index({ name: 1 });
categorySchema.index({ slug: 1 });
categorySchema.index({ parentId: 1 });

export const Category = model<CategoryDocument, CategoryModel>(
  "Category",
  categorySchema,
  "categories",
) as CategoryModel;

export default Category;