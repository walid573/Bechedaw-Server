import { Category } from "../models/category.ts";

const CATEGORIES = [
  {
    name: "Electronics",
    slug: "electronics",
  },
  {
    name: "Fashion & Clothing",
    slug: "fashion-clothing",
  },
  {
    name: "Home & Living",
    slug: "home-living",
  },
  {
    name: "Books & Education",
    slug: "books-education",
  },
  {
    name: "Vehicles & Accessories",
    slug: "vehicles-accessories",
  },
  {
    name: "Sports & Outdoors",
    slug: "sports-outdoors",
  },
];

async function seedCategories() {
  await Promise.all(
    CATEGORIES.map(async (categoryData) => {
      await Category.findOneAndUpdate(
        { slug: categoryData.slug },
        { $set: categoryData },
        { upsert: true, new: true }
      );
    })
  );
  console.log("Categories seeded");
}

seedCategories().then(() => console.log("Seed complete")).catch(console.error);
