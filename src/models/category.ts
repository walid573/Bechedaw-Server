import mongoose, { Schema, model, models, type Model } from "mongoose";

export interface CategoryDocument {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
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