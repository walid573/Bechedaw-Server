import { Listing } from "../models/listing.ts";
import { Category } from "../models/category.ts";
import { UserProfile } from "../models/user.ts";

// Assume these user IDs exist from previous seeding
const SELLER_IDS = [
  "6b25300825a10bdca7267f74", // buyer@bechedaw.com (approved seller)
  "6b25300a25a10bdca7267f77", // seller@bechedaw.com
];

// Category slugs to IDs mapping (fetched dynamically)
const CATEGORY_SLUGS = {
  "electronics": "electronics",
  "fashion-clothing": "fashion-clothing",
  "home-living": "home-living",
  "books-education": "books-education",
  "vehicles-accessories": "vehicles-accessories",
  "sports-outdoors": "sports-outdoors",
};

const LISTINGS = [
  {
    sellerId: SELLER_IDS[0],
    category: "electronics",
    title: "Laptop Dell XPS 15",
    description: "High-performance laptop with 16GB RAM, 512GB SSD.",
    price: 1200,
    condition: "like_new",
    images: ["laptop.jpg"],
    location: "Dhaka",
    status: "active",
  },
  {
    sellerId: SELLER_IDS[1],
    category: "fashion-clothing",
    title: "Winter Jacket",
    description: "Waterproof winter jacket, size M.",
    price: 80,
    condition: "good",
    images: ["jacket.jpg"],
    location: "Chittagong",
    status: "pending",
  },
  // Add more listings for other categories
];

async function seedListings() {
  // Fetch category IDs based on slugs
  const categories = await Promise.all(
    Object.values(CATEGORY_SLUGS).map(async (slug) => {
      const category = await Category.findOne({ slug });
      return { slug, id: category?._id };
    })
  );
  const categorySlugToId = categories.reduce((acc, { slug, id }) => {
    if (id) acc[slug] = id;
    return acc;
  }, {} as Record<string, unknown>);

  await Promise.all(
    LISTINGS.map(async (listingData) => {
      const categoryId = categorySlugToId[listingData.category];
      if (!categoryId) {
        console.error(`Category not found for slug: ${listingData.category}`);
        return;
      }
      await Listing.findOneAndUpdate(
        {
          title: listingData.title,
          sellerId: listingData.sellerId,
        },
        {
          ...listingData,
          categoryId,
          // Ensure status defaults to 'pending' if not specified
          status: listingData.status || "pending",
        },
        { upsert: true, new: true }
      );
    })
  );
  console.log("Listings seeded");
}

seedListings().then(() => console.log("Seed complete")).catch(console.error);
