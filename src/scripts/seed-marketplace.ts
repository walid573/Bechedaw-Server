/**
 * Seeds the marketplace collections used by the seller dashboard:
 * categories, listings (6 active / 2 pending / 4 sold) and orders for the
 * demo seller (seller@bechedaw.com).
 *
 * Prerequisites: run `bun run seed:demo` first so the demo accounts exist.
 * Idempotent: re-running resets the demo rows to their original state.
 *
 *   bun run seed:marketplace
 */
import { Types } from "mongoose";
import { connectToDatabase, disconnectFromDatabase } from "../config/mongoose.ts";
import { Category } from "../models/category.ts";
import { Listing } from "../models/listing.ts";
import { Order, type OrderStatus } from "../models/order.ts";
import { UserProfile } from "../models/user.ts";

const CATEGORIES = [
  {
    name: "Electronics",
    slug: "electronics",
    description: "Phones, laptops, audio and cameras.",
  },
  {
    name: "Fashion & Clothing",
    slug: "fashion-clothing",
    description: "Clothing, shoes, watches and accessories.",
  },
  {
    name: "Home & Living",
    slug: "home-living",
    description: "Furniture, decor, kitchen and lighting.",
  },
  {
    name: "Books & Education",
    slug: "books-education",
    description: "Books, textbooks and study material.",
  },
  {
    name: "Vehicles & Accessories",
    slug: "vehicles-accessories",
    description: "Bicycles, parts and riding gear.",
  },
  {
    name: "Sports & Outdoors",
    slug: "sports-outdoors",
    description: "Fitness, outdoor and sports gear.",
  },
] as const;

type CategorySlug = (typeof CATEGORIES)[number]["slug"];
type ListingStatus = "pending" | "active" | "sold";
type ListingCondition = "new" | "like_new" | "good" | "fair";

interface SeedListing {
  key: string;
  title: string;
  description: string;
  category: CategorySlug;
  condition: ListingCondition;
  price: number;
  location: string;
  image: string;
  status: ListingStatus;
  daysAgo: number;
  hour: number;
  minute?: number;
}

const LISTINGS: SeedListing[] = [
  {
    key: "iphone",
    title: "iPhone 13 (128GB)",
    description:
      "Midnight iPhone 13 with 128GB storage, 89% battery health and a clear case included.",
    category: "electronics",
    condition: "like_new",
    price: 45000,
    location: "Dhaka",
    image: "/listing-phone.jpg",
    status: "active",
    daysAgo: 1,
    hour: 9,
    minute: 30,
  },
  {
    key: "lamp",
    title: "Matte Ceramic Desk Lamp",
    description:
      "Matte grey ceramic desk lamp with a warm LED bulb and adjustable neck.",
    category: "home-living",
    condition: "like_new",
    price: 1800,
    location: "Chattogram",
    image: "/listing-lamp.jpg",
    status: "pending",
    daysAgo: 1,
    hour: 8,
    minute: 10,
  },
  {
    key: "bicycle",
    title: "Single-Speed City Bicycle",
    description:
      "Lightweight single-speed city bike with a front basket and fresh tyres.",
    category: "vehicles-accessories",
    condition: "good",
    price: 9800,
    location: "Dhaka",
    image: "/category-vehicles.jpg",
    status: "sold",
    daysAgo: 2,
    hour: 15,
    minute: 0,
  },
  {
    key: "textbooks",
    title: "Design & Systems Textbooks",
    description:
      "Bundle of three design and systems engineering textbooks in great shape.",
    category: "books-education",
    condition: "good",
    price: 1450,
    location: "Dhaka",
    image: "/listing-books.jpg",
    status: "pending",
    daysAgo: 2,
    hour: 7,
    minute: 40,
  },
  {
    key: "sony",
    title: "Sony WH-1000XM4 Wireless",
    description:
      "Noise-cancelling over-ear headphones with case, cable and original box.",
    category: "electronics",
    condition: "like_new",
    price: 18900,
    location: "Dhaka",
    image: "/listing-headphones.jpg",
    status: "active",
    daysAgo: 3,
    hour: 19,
    minute: 45,
  },
  {
    key: "nb550",
    title: "New Balance 550 Cream",
    description:
      "Cream and orange New Balance 550 sneakers, worn twice, size 42.",
    category: "fashion-clothing",
    condition: "good",
    price: 6800,
    location: "Chattogram",
    image: "/listing-sneakers.jpg",
    status: "active",
    daysAgo: 5,
    hour: 14,
    minute: 20,
  },
  {
    key: "oak",
    title: "Minimalist Oak Study Desk",
    description:
      "Solid oak study desk with two drawers and a cable tidy, 120 x 60 cm.",
    category: "home-living",
    condition: "good",
    price: 11500,
    location: "Dhaka",
    image: "/listing-desk.jpg",
    status: "active",
    daysAgo: 8,
    hour: 11,
    minute: 5,
  },
  {
    key: "fujifilm",
    title: "Fujifilm X-T200 Mirrorless",
    description:
      "Mirrorless camera body with 15-45mm kit lens, two batteries and a strap.",
    category: "electronics",
    condition: "like_new",
    price: 42000,
    location: "Sylhet",
    image: "/listing-camera.jpg",
    status: "active",
    daysAgo: 11,
    hour: 16,
    minute: 30,
  },
  {
    key: "seiko",
    title: "Seiko 5 Classic Automatic",
    description:
      "Automatic Seiko 5 with day-date window, stainless bracelet and box.",
    category: "fashion-clothing",
    condition: "good",
    price: 12400,
    location: "Dhaka",
    image: "/listing-watch.jpg",
    status: "active",
    daysAgo: 14,
    hour: 10,
    minute: 15,
  },
  {
    key: "yoga",
    title: "Yoga Mat Set (2 pcs)",
    description:
      "Two rolled yoga mats with 6mm cushioning, wiped clean and ready to use.",
    category: "sports-outdoors",
    condition: "like_new",
    price: 1200,
    location: "Chattogram",
    image: "/category-sports.jpg",
    status: "sold",
    daysAgo: 23,
    hour: 17,
    minute: 25,
  },
  {
    key: "sofa",
    title: "3-Seater Fabric Sofa",
    description:
      "Light grey three-seater fabric sofa, stain-free with removable covers.",
    category: "home-living",
    condition: "good",
    price: 24000,
    location: "Dhaka",
    image: "/category-home.jpg",
    status: "sold",
    daysAgo: 30,
    hour: 12,
    minute: 50,
  },
  {
    key: "milk",
    title: "Milk and Honey - Rupi Kaur",
    description:
      "Paperback copy of Milk and Honey by Rupi Kaur with no markings inside.",
    category: "books-education",
    condition: "good",
    price: 450,
    location: "Dhaka",
    image: "/category-books.jpg",
    status: "sold",
    daysAgo: 39,
    hour: 9,
    minute: 5,
  },
];

interface SeedOrder {
  orderNumber: string;
  listingKey: string;
  buyer: "buyer" | "buyer2";
  status: OrderStatus;
  daysAgo: number;
  hour: number;
  minute?: number;
}

const ORDERS: SeedOrder[] = [
  // Recent activity (pending / confirmed / delivered / cancelled)
  { orderNumber: "ORD-8421", listingKey: "iphone", buyer: "buyer", status: "pending", daysAgo: 1, hour: 10, minute: 24 },
  { orderNumber: "ORD-8416", listingKey: "seiko", buyer: "buyer", status: "confirmed", daysAgo: 2, hour: 16, minute: 5 },
  { orderNumber: "ORD-8409", listingKey: "sofa", buyer: "buyer2", status: "delivered", daysAgo: 3, hour: 11, minute: 40 },
  { orderNumber: "ORD-8404", listingKey: "lamp", buyer: "buyer", status: "cancelled", daysAgo: 4, hour: 8, minute: 30 },
  { orderNumber: "ORD-8402", listingKey: "yoga", buyer: "buyer2", status: "cancelled", daysAgo: 5, hour: 9, minute: 10 },
  { orderNumber: "ORD-8398", listingKey: "fujifilm", buyer: "buyer2", status: "pending", daysAgo: 6, hour: 13, minute: 25 },
  // Revenue history spread across the last six months (confirmed / delivered)
  { orderNumber: "ORD-8390", listingKey: "milk", buyer: "buyer", status: "delivered", daysAgo: 9, hour: 14, minute: 15 },
  { orderNumber: "ORD-8384", listingKey: "oak", buyer: "buyer2", status: "delivered", daysAgo: 14, hour: 10, minute: 5 },
  { orderNumber: "ORD-8376", listingKey: "sony", buyer: "buyer", status: "delivered", daysAgo: 20, hour: 17, minute: 30 },
  { orderNumber: "ORD-8368", listingKey: "nb550", buyer: "buyer2", status: "delivered", daysAgo: 31, hour: 12, minute: 45 },
  { orderNumber: "ORD-8361", listingKey: "textbooks", buyer: "buyer", status: "delivered", daysAgo: 42, hour: 9, minute: 20 },
  { orderNumber: "ORD-8352", listingKey: "seiko", buyer: "buyer2", status: "delivered", daysAgo: 53, hour: 15, minute: 10 },
  { orderNumber: "ORD-8344", listingKey: "lamp", buyer: "buyer", status: "delivered", daysAgo: 64, hour: 11, minute: 55 },
  { orderNumber: "ORD-8335", listingKey: "oak", buyer: "buyer2", status: "delivered", daysAgo: 75, hour: 16, minute: 40 },
  { orderNumber: "ORD-8327", listingKey: "sofa", buyer: "buyer", status: "delivered", daysAgo: 86, hour: 13, minute: 5 },
  { orderNumber: "ORD-8318", listingKey: "yoga", buyer: "buyer2", status: "delivered", daysAgo: 97, hour: 10, minute: 30 },
  { orderNumber: "ORD-8310", listingKey: "sony", buyer: "buyer", status: "delivered", daysAgo: 108, hour: 14, minute: 50 },
  { orderNumber: "ORD-8301", listingKey: "nb550", buyer: "buyer2", status: "delivered", daysAgo: 119, hour: 11, minute: 15 },
  { orderNumber: "ORD-8293", listingKey: "textbooks", buyer: "buyer", status: "delivered", daysAgo: 130, hour: 16, minute: 20 },
  { orderNumber: "ORD-8284", listingKey: "seiko", buyer: "buyer2", status: "delivered", daysAgo: 141, hour: 9, minute: 45 },
  { orderNumber: "ORD-8276", listingKey: "oak", buyer: "buyer", status: "delivered", daysAgo: 152, hour: 15, minute: 35 },
  { orderNumber: "ORD-8267", listingKey: "milk", buyer: "buyer2", status: "delivered", daysAgo: 163, hour: 12, minute: 10 },
];

/** `daysAgo` days before now at the given Bangladesh (UTC+6) wall-clock time. */
function daysAgoAt(days: number, hour: number, minute = 0): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  date.setUTCHours(hour - 6, minute, 0, 0);
  return date;
}

async function seedMarketplace(): Promise<void> {
  await connectToDatabase();

  try {
    const [seller, admin, buyer, secondBuyerDoc] = await Promise.all([
      UserProfile.findOne({ email: "seller@bechedaw.com" }).lean(),
      UserProfile.findOne({ email: "admin@bechedaw.com" }).lean(),
      UserProfile.findOne({ email: "buyer@bechedaw.com" }).lean(),
      UserProfile.findOne({ email: "nusrat@example.com" }).lean(),
    ]);

    if (!seller || seller.role !== "seller" || seller.sellerStatus !== "approved") {
      throw new Error(
        "Demo seller (seller@bechedaw.com, approved) is missing. Run `bun run seed:demo` first.",
      );
    }
    if (!admin) {
      throw new Error("Demo admin (admin@bechedaw.com) is missing. Run `bun run seed:demo` first.");
    }
    if (!buyer) {
      throw new Error("Demo buyer (buyer@bechedaw.com) is missing. Run `bun run seed:demo` first.");
    }
    const secondBuyer = secondBuyerDoc ?? buyer;
    const buyerIds: Record<"buyer" | "buyer2", Types.ObjectId> = {
      buyer: buyer._id,
      buyer2: secondBuyer._id,
    };

    // 1. Categories
    const categoryIdBySlug = new Map<string, Types.ObjectId>();
    for (const category of CATEGORIES) {
      const doc = await Category.findOneAndUpdate(
        { slug: category.slug },
        {
          $set: {
            name: category.name,
            slug: category.slug,
            description: category.description,
            parentId: null,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).lean();
      categoryIdBySlug.set(category.slug, doc._id);
    }

    // 2. Listings owned by the demo seller
    const listingByKey = new Map<string, { id: Types.ObjectId; price: number }>();
    for (const item of LISTINGS) {
      const categoryId = categoryIdBySlug.get(item.category);
      if (!categoryId) throw new Error(`Missing category slug: ${item.category}`);

      const createdAt = daysAgoAt(item.daysAgo, item.hour, item.minute ?? 0);
      const approved = item.status !== "pending";

      const doc = await Listing.findOneAndUpdate(
        { sellerId: seller._id, title: item.title },
        {
          $set: {
            sellerId: seller._id,
            categoryId,
            title: item.title,
            description: item.description,
            price: item.price,
            condition: item.condition,
            images: [item.image],
            location: item.location,
            status: item.status,
            approvedAt: approved
              ? new Date(createdAt.getTime() + 2 * 60 * 60 * 1000)
              : null,
            approvedBy: approved ? admin._id : null,
            rejectionReason: null,
            createdAt,
            updatedAt: createdAt,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true, timestamps: false },
      ).lean();

      listingByKey.set(item.key, { id: doc._id, price: item.price });
    }

    // 3. Orders for those listings
    for (const item of ORDERS) {
      const listing = listingByKey.get(item.listingKey);
      if (!listing) throw new Error(`Unknown listing key in seed orders: ${item.listingKey}`);

      const createdAt = daysAgoAt(item.daysAgo, item.hour, item.minute ?? 0);
      const paidAt =
        item.status === "confirmed" || item.status === "shipped" || item.status === "delivered"
          ? new Date(createdAt.getTime() + 20 * 60 * 1000)
          : null;
      const confirmedAt =
        item.status === "confirmed" || item.status === "shipped" || item.status === "delivered"
          ? new Date(createdAt.getTime() + 25 * 60 * 1000)
          : null;
      const deliveredAt =
        item.status === "delivered" && paidAt
          ? new Date(paidAt.getTime() + 20 * 60 * 60 * 1000)
          : null;
      const cancelledAt =
        item.status === "cancelled"
          ? new Date(createdAt.getTime() + 35 * 60 * 1000)
          : null;

      await Order.findOneAndUpdate(
        { orderNumber: item.orderNumber },
        {
          $set: {
            orderNumber: item.orderNumber,
            buyerId: buyerIds[item.buyer],
            sellerId: seller._id,
            listingId: listing.id,
            amount: listing.price,
            currency: "BDT",
            status: item.status,
            paymentId: null,
            paidAt,
            confirmedAt,
            shippedAt: null,
            deliveredAt,
            cancelledAt,
            createdAt,
            updatedAt: createdAt,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true, timestamps: false },
      );
    }

    const [categoryCount, listingCount, orderCount] = await Promise.all([
      Category.countDocuments({ slug: { $in: CATEGORIES.map((category) => category.slug) } }),
      Listing.countDocuments({ sellerId: seller._id }),
      Order.countDocuments({ sellerId: seller._id }),
    ]);

    console.log(`Categories ready: ${categoryCount}`);
    console.log(`Listings for ${seller.email}: ${listingCount}`);
    console.log(`Orders for ${seller.email}: ${orderCount}`);
    console.log("Marketplace seed complete.");
  } finally {
    await disconnectFromDatabase();
  }
}

seedMarketplace()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Failed to seed marketplace:", error);
    process.exit(1);
  });
