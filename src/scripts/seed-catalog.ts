/**
 * Non-destructive marketplace catalogue seed.
 *
 * Adds the expanded category set and realistic Bangladesh marketplace
 * listings on top of whatever already exists in the database.
 *
 * Safety guarantees:
 * - Never drops, resets or deletes any collection or document.
 * - Existing categories are matched by slug or case-insensitive name and left
 *   untouched (their ids and fields are preserved).
 * - Listings are matched by `{ sellerId, title }`. If a matching listing
 *   already exists it is skipped, so user-created listings are never
 *   overwritten and re-running the script is idempotent.
 * - Existing orders, payments, reviews, users and seller applications are
 *   never modified.
 * - Listings are owned by the existing approved demo seller account
 *   (`seller@bechedaw.com`) and approved by the existing admin account.
 *
 * Run with: `bun run seed:catalog`
 */
import { connectToDatabase, disconnectFromDatabase, getDatabaseName } from "../config/mongoose.ts";
import { Category } from "../models/category.ts";
import { Listing, type ListingDocument } from "../models/listing.ts";
import { UserProfile } from "../models/user.ts";

type ListingCondition = "new" | "like_new" | "good" | "fair";

interface SeedCategory {
  name: string;
  slug: string;
  description: string;
  image: string;
}

interface SeedListing {
  key: string;
  title: string;
  description: string;
  categorySlug: string;
  price: number;
  condition: ListingCondition;
  location: string;
  image: string;
}

const NEW_CATEGORIES: SeedCategory[] = [
  {
    name: "Mobile Phones & Tablets",
    slug: "mobile-phones-tablets",
    description: "Smartphones, tablets and mobile accessories for everyday use.",
    image: "/category-mobile-phones-tablets.jpg",
  },
  {
    name: "Computers & Accessories",
    slug: "computers-accessories",
    description: "Laptops, monitors, keyboards and computer accessories.",
    image: "/category-computers-accessories.jpg",
  },
  {
    name: "Home Appliances",
    slug: "home-appliances",
    description: "Refrigerators, microwaves, kettles and everyday home appliances.",
    image: "/category-home-appliances.jpg",
  },
  {
    name: "Furniture",
    slug: "furniture",
    description: "Sofas, dining sets, wardrobes and solid furniture for every room.",
    image: "/category-furniture.jpg",
  },
  {
    name: "Beauty & Personal Care",
    slug: "beauty-personal-care",
    description: "Skincare, haircare, grooming tools and personal care essentials.",
    image: "/category-beauty-personal-care.jpg",
  },
  {
    name: "Toys & Games",
    slug: "toys-games",
    description: "Board games, building sets, remote-control toys and fun for all ages.",
    image: "/category-toys-games.jpg",
  },
  {
    name: "Musical Instruments",
    slug: "musical-instruments",
    description: "Guitars, keyboards, drums and musical instruments for every level.",
    image: "/category-musical-instruments.jpg",
  },
  {
    name: "Pets & Pet Supplies",
    slug: "pets-pet-supplies",
    description: "Food bowls, carriers, grooming and everyday supplies for your pets.",
    image: "/category-pets-pet-supplies.jpg",
  },
  {
    name: "Tools & Hardware",
    slug: "tools-hardware",
    description: "Power drills, hand tools and hardware for home repairs and DIY projects.",
    image: "/category-tools-hardware.jpg",
  },
];

const LISTINGS: SeedListing[] = [
  /* Electronics */
  {
    key: "jbl-flip-3",
    title: "JBL Flip 3 Bluetooth Speaker",
    description:
      "Original JBL Flip 3 with strong bass and 10-hour battery backup. Used mostly indoors, comes with the charging cable and original box. Sound is clean with no distortion.",
    categorySlug: "electronics",
    price: 4200,
    condition: "good",
    location: "Dhaka",
    image: "/listings/jbl-flip-3.jpg",
  },
  {
    key: "xiaomi-mi-band",
    title: "Xiaomi Mi Band Fitness Tracker",
    description:
      "Xiaomi Mi Band fitness tracker with step counting, heart-rate and sleep monitoring. Battery lasts up to a week. Screen and strap are in good condition with no deep scratches.",
    categorySlug: "electronics",
    price: 2200,
    condition: "good",
    location: "Chattogram",
    image: "/listings/xiaomi-mi-band.jpg",
  },
  {
    key: "rgb-gaming-headset",
    title: "RGB Gaming Headset with Microphone",
    description:
      "RGB gaming headset with a flexible boom mic and comfortable over-ear cushions. Works with PC and consoles via 3.5mm jack. Used for a few months, no crackling and cable is in good shape.",
    categorySlug: "electronics",
    price: 4500,
    condition: "like_new",
    location: "Sylhet",
    image: "/listings/rgb-gaming-headset.jpg",
  },

  /* Mobile Phones & Tablets */
  {
    key: "iphone-12-64gb",
    title: "iPhone 12 64GB",
    description:
      "iPhone 12 64GB in good condition with 86% battery health. Face ID works, no display issues and all cameras are original. Comes with a case and lightning cable.",
    categorySlug: "mobile-phones-tablets",
    price: 52000,
    condition: "good",
    location: "Dhaka",
    image: "/listings/iphone-12-64gb.jpg",
  },
  {
    key: "samsung-galaxy-a54",
    title: "Samsung Galaxy A54 5G",
    description:
      "Samsung Galaxy A54 5G (8GB/128GB) bought last year and always used with a cover. AMOLED screen is spotless, battery is healthy and the box with original charger is included.",
    categorySlug: "mobile-phones-tablets",
    price: 34000,
    condition: "like_new",
    location: "Chattogram",
    image: "/listings/samsung-galaxy-a54.jpg",
  },
  {
    key: "redmi-note-11",
    title: "Xiaomi Redmi Note 11 (6/128GB)",
    description:
      "Redmi Note 11 with 6GB RAM and 128GB storage. Works smoothly for daily use, fingerprint sensor and cameras are fine. Small wear on the back cover, screen protector applied.",
    categorySlug: "mobile-phones-tablets",
    price: 17500,
    condition: "good",
    location: "Rajshahi",
    image: "/listings/redmi-note-11.jpg",
  },
  /* Computers & Accessories */
  {
    key: "hp-pavilion-14",
    title: "HP Pavilion 14 Laptop (i5 11th Gen)",
    description:
      "HP Pavilion 14 with Intel Core i5 11th Gen, 8GB RAM and 512GB SSD. Good for office work, freelancing and online classes. Battery holds around 4 hours, charger included.",
    categorySlug: "computers-accessories",
    price: 52000,
    condition: "good",
    location: "Dhaka",
    image: "/listings/hp-pavilion-14.jpg",
  },
  {
    key: "mechanical-keyboard",
    title: "Compact Mechanical Keyboard",
    description:
      "Compact mechanical keyboard with tactile brown switches and white backlight. Works with Mac and Windows via USB-C or Bluetooth. Keycaps are clean and all keys respond properly.",
    categorySlug: "computers-accessories",
    price: 5500,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/mechanical-keyboard.jpg",
  },
  {
    key: "dell-monitor",
    title: "Dell UltraWide IPS Monitor",
    description:
      "Dell ultrawide IPS monitor with HDMI and DisplayPort inputs. Sharp colours and wide viewing angles make it great for design work and multitasking. No dead pixels or scratches, comes with stand and power cable.",
    categorySlug: "computers-accessories",
    price: 18500,
    condition: "good",
    location: "Chattogram",
    image: "/listings/dell-monitor.jpg",
  },
  /* Fashion & Clothing */
  {
    key: "mens-cotton-shirt",
    title: "Men's White Cotton Casual Shirt (L)",
    description:
      "White cotton casual shirt, size L. Worn only a couple of times, freshly washed and ironed. No stains or missing buttons, perfect for office casual or weekend wear.",
    categorySlug: "fashion-clothing",
    price: 850,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/mens-cotton-shirt.jpg",
  },
  {
    key: "womens-leather-handbag",
    title: "Women's Patterned Leather Handbag",
    description:
      "Patterned leather handbag with an adjustable shoulder strap and zipped pockets. Looks great with both eastern and western outfits. Zips work smoothly and the inside is clean.",
    categorySlug: "fashion-clothing",
    price: 3200,
    condition: "good",
    location: "Chattogram",
    image: "/listings/womens-leather-handbag.jpg",
  },
  {
    key: "plaid-winter-jacket",
    title: "Warm Plaid Winter Jacket (M)",
    description:
      "Red and black plaid winter jacket in size M. Warm inner lining, front button closure and two pockets. Worn one winter season, no tears or fading.",
    categorySlug: "fashion-clothing",
    price: 2500,
    condition: "good",
    location: "Sylhet",
    image: "/listings/plaid-winter-jacket.jpg",
  },

  /* Home & Living */
  {
    key: "office-chair",
    title: "Comfortable Office Desk Chair",
    description:
      "Padded office desk chair with adjustable height and smooth-rolling wheels. Very comfortable for long work sessions. Frame is sturdy with only light use.",
    categorySlug: "home-living",
    price: 7500,
    condition: "good",
    location: "Dhaka",
    image: "/listings/office-chair.jpg",
  },
  {
    key: "wooden-bookshelf",
    title: "Wooden Bookshelf with Shelves",
    description:
      "Birch-finish wooden bookshelf with six shelves, great for books, files and small decor. Assembled and used at home, no water marks or major scratches.",
    categorySlug: "home-living",
    price: 5500,
    condition: "good",
    location: "Chattogram",
    image: "/listings/wooden-bookshelf.jpg",
  },
  {
    key: "ceramic-flower-vase",
    title: "Hand-Painted Ceramic Vase",
    description:
      "Decorative hand-painted ceramic vase in green and gold tones. A nice statement piece for a living room shelf or dining table. No chips or cracks.",
    categorySlug: "home-living",
    price: 1500,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/ceramic-flower-vase.jpg",
  },

  /* Home Appliances */
  {
    key: "refrigerator",
    title: "Samsung French Door Refrigerator",
    description:
      "Samsung French door refrigerator with a water dispenser, stainless steel finish and spacious shelves. Cooling is strong and the interior is clean. Selling because we are shifting to a bigger unit.",
    categorySlug: "home-appliances",
    price: 45000,
    condition: "good",
    location: "Dhaka",
    image: "/listings/refrigerator.jpg",
  },
  {
    key: "panasonic-microwave",
    title: "Panasonic 23L Microwave Oven",
    description:
      "Panasonic 23-litre microwave oven with grill function. Heats evenly and the glass turntable is intact. Ideal for a small family, includes original manual.",
    categorySlug: "home-appliances",
    price: 9500,
    condition: "good",
    location: "Chattogram",
    image: "/listings/panasonic-microwave.jpg",
  },
  {
    key: "electric-kettle",
    title: "1.7L Electric Kettle",
    description:
      "1.7-litre stainless steel electric kettle. Heats water quickly and auto shut-off works properly. Very lightly used, only minor marks on the base.",
    categorySlug: "home-appliances",
    price: 1400,
    condition: "like_new",
    location: "Rajshahi",
    image: "/listings/electric-kettle.jpg",
  },
  {
    key: "lg-washing-machine",
    title: "LG 7kg Washing Machine",
    description:
      "LG 7kg top-load washing machine in reliable working condition. Washes and spins well with no leakage. Recently serviced, selling after moving abroad.",
    categorySlug: "home-appliances",
    price: 28500,
    condition: "good",
    location: "Khulna",
    image: "/listings/lg-washing-machine.jpg",
  },

  /* Books & Education */
  {
    key: "programming-books-bundle",
    title: "Programming & Startup Books Bundle",
    description:
      "Bundle of five programming and business books, including The Startup Playbook and The Corporate Startup. Pages are clean with only light notes in one book.",
    categorySlug: "books-education",
    price: 1800,
    condition: "good",
    location: "Dhaka",
    image: "/listings/programming-books-bundle.jpg",
  },
  {
    key: "science-textbooks",
    title: "Science Textbooks Bundle",
    description:
      "Bundle of school and college science textbooks covering physics, chemistry and biology basics. Covers are intact and no pages are missing. Useful for HSC and admission preparation.",
    categorySlug: "books-education",
    price: 1200,
    condition: "good",
    location: "Cumilla",
    image: "/listings/science-textbooks.jpg",
  },
  {
    key: "english-grammar-books",
    title: "Cambridge English Grammar Book",
    description:
      "The Cambridge Grammar of the English Language in good condition. A complete reference for advanced learners and teachers. Binding is tight with clean pages and no heavy highlighting.",
    categorySlug: "books-education",
    price: 2200,
    condition: "good",
    location: "Sylhet",
    image: "/listings/english-grammar-books.jpg",
  },
  /* Vehicles & Accessories */
  {
    key: "motorcycle-helmet",
    title: "Full-Face Motorcycle Helmet",
    description:
      "Full-face motorcycle helmet with clear visor and breath guard. Size large, fits comfortably and all pads are in good condition. Never been dropped.",
    categorySlug: "vehicles-accessories",
    price: 2800,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/motorcycle-helmet.jpg",
  },
  {
    key: "car-dash-camera",
    title: "Car Dash Camera 1080p",
    description:
      "1080p car dash camera with night vision, loop recording and suction mount. Works well with a microSD card (not included). Bought six months ago, box available.",
    categorySlug: "vehicles-accessories",
    price: 4500,
    condition: "good",
    location: "Chattogram",
    image: "/listings/car-dash-camera.jpg",
  },
  {
    key: "bicycle-floor-pump",
    title: "Bicycle Floor Pump with Gauge",
    description:
      "Steel floor pump with pressure gauge and dual valve head for bicycle and motorbike tyres. Pumps smoothly and the gauge is accurate. Paint has a few scuffs.",
    categorySlug: "vehicles-accessories",
    price: 1100,
    condition: "good",
    location: "Rajshahi",
    image: "/listings/bicycle-floor-pump.jpg",
  },

  /* Sports & Outdoors */
  {
    key: "badminton-racket",
    title: "Badminton Racket with Cover",
    description:
      "Lightweight badminton racket with fresh strings and grippy wrap. Well balanced for attacking play. Comes with a full-length cover.",
    categorySlug: "sports-outdoors",
    price: 2800,
    condition: "like_new",
    location: "Chattogram",
    image: "/listings/badminton-racket.jpg",
  },
  {
    key: "adjustable-dumbbell-set",
    title: "Adjustable Dumbbell Set 20kg",
    description:
      "Pair of adjustable dumbbells totaling 20kg with spinlock plates. Great for home workouts and strength training. Plates have minor paint wear but no bends.",
    categorySlug: "sports-outdoors",
    price: 3500,
    condition: "good",
    location: "Khulna",
    image: "/listings/adjustable-dumbbell-set.jpg",
  },
  {
    key: "camping-tent",
    title: "2-Person Camping Tent",
    description:
      "Water-resistant two-person camping tent with carrying bag and pegs. Easy to set up, used on two trips only. Zippers and poles are in perfect shape.",
    categorySlug: "sports-outdoors",
    price: 4200,
    condition: "like_new",
    location: "Cox's Bazar",
    image: "/listings/camping-tent.jpg",
  },

  /* Gaming & Entertainment */
  {
    key: "ps4-slim-console",
    title: "PlayStation 4 Slim 1TB Console",
    description:
      "PS4 Slim 1TB with one controller, HDMI cable and power cable. Runs quietly and reads discs without issues. Account will be removed before handover.",
    categorySlug: "gaming-entertainment",
    price: 24500,
    condition: "good",
    location: "Dhaka",
    image: "/listings/ps4-slim-console.jpg",
  },
  {
    key: "dualshock-4-controller",
    title: "DualShock 4 Wireless Controller",
    description:
      "Original DualShock 4 controller in black. Sticks and triggers are tight, all buttons respond well and the battery holds a good charge. Slight shine on grips.",
    categorySlug: "gaming-entertainment",
    price: 3200,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/dualshock-4-controller.jpg",
  },
  {
    key: "dualsense-controller",
    title: "DualSense Wireless Controller",
    description:
      "Original PS5 DualSense wireless controller in cobalt blue. Sticks, triggers and touchpad all work perfectly, and the battery holds a good charge. Comes with a USB-C cable.",
    categorySlug: "gaming-entertainment",
    price: 6500,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/dualsense-controller.jpg",
  },

  /* Kids & Baby */
  {
    key: "foldable-baby-stroller",
    title: "Foldable Baby Stroller",
    description:
      "Lightweight foldable stroller with adjustable canopy, footrest and bottom storage basket. Folds easily for car rides. Fabric cleaned and wheels run smoothly.",
    categorySlug: "kids-baby",
    price: 6500,
    condition: "good",
    location: "Dhaka",
    image: "/listings/foldable-baby-stroller.jpg",
  },
  {
    key: "baby-activity-walker",
    title: "Foldable Baby Walker",
    description:
      "Foldable baby walker with a sturdy metal frame and smooth-gliding wheels. Easy to fold for storage and travel. Cleaned and ready for a new family.",
    categorySlug: "kids-baby",
    price: 2200,
    condition: "good",
    location: "Chattogram",
    image: "/listings/baby-activity-walker.jpg",
  },
  {
    key: "kids-building-blocks",
    title: "Kids Building Blocks Set (150 pcs)",
    description:
      "Large 150-piece building blocks set in a storage bag. Bright colors, smooth edges and all pieces counted. Great for improving creativity in young children.",
    categorySlug: "kids-baby",
    price: 1100,
    condition: "like_new",
    location: "Sylhet",
    image: "/listings/kids-building-blocks.jpg",
  },

  /* Furniture */
  {
    key: "fabric-sofa",
    title: "Comfortable Fabric Sofa",
    description:
      "Comfortable fabric sofa in a deep green tone with removable cushion covers. Solid frame with no sagging. Used in a family living room, covers cleaned recently.",
    categorySlug: "furniture",
    price: 28000,
    condition: "good",
    location: "Dhaka",
    image: "/listings/fabric-sofa.jpg",
  },
  {
    key: "dining-table-set",
    title: "Dining Table with Chairs",
    description:
      "Modern dining table with matching chairs, a clean white finish and sturdy legs. Seats up to six people comfortably. Minor wear on one chair leg, pickup from Chattogram.",
    categorySlug: "furniture",
    price: 28000,
    condition: "good",
    location: "Chattogram",
    image: "/listings/dining-table-set.jpg",
  },
  {
    key: "wooden-wardrobe",
    title: "Classic Two-Door Wooden Wardrobe",
    description:
      "Classic two-door wooden wardrobe with carved detailing, a hanging rail and shelves inside. Doors open smoothly and the wood is termite-free. Minor wear on the side.",
    categorySlug: "furniture",
    price: 18500,
    condition: "good",
    location: "Narayanganj",
    image: "/listings/wooden-wardrobe.jpg",
  },

  /* Beauty & Personal Care */
  {
    key: "philips-hair-dryer",
    title: "Philips 1600W Hair Dryer",
    description:
      "Philips 1600W hair dryer with two heat settings and a cool shot button. Works perfectly with no weird noise. Comes with concentrator nozzle, lightly used.",
    categorySlug: "beauty-personal-care",
    price: 2500,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/philips-hair-dryer.jpg",
  },
  {
    key: "philips-electric-shaver",
    title: "Philips Rechargeable Electric Shaver",
    description:
      "Philips rechargeable rotary electric shaver with a sharp three-head blade. Battery holds charge and charging cable is included. Cleaned and sanitized, works perfectly.",
    categorySlug: "beauty-personal-care",
    price: 4500,
    condition: "good",
    location: "Sylhet",
    image: "/listings/philips-electric-shaver.jpg",
  },
  {
    key: "makeup-gift-set",
    title: "Beauty & Makeup Gift Set",
    description:
      "Complete makeup palette and brush set with a mix of eyeshadows, lip colours and applicators. Used only once and sanitized. A great starter set or gift.",
    categorySlug: "beauty-personal-care",
    price: 2200,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/makeup-gift-set.jpg",
  },

  /* Toys & Games */
  {
    key: "lego-city-fire-truck",
    title: "LEGO City Fire Truck Set",
    description:
      "LEGO City fire truck building set with minifigures and all pieces sorted in a zip bag. Instruction booklet included. Built once and displayed on a shelf.",
    categorySlug: "toys-games",
    price: 4200,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/lego-city-fire-truck.jpg",
  },
  {
    key: "monopoly-classic",
    title: "Monopoly Classic Board Game",
    description:
      "Monopoly classic board game in good condition with board, cards, money and tokens. All pieces checked and complete. Fun for family game nights.",
    categorySlug: "toys-games",
    price: 1200,
    condition: "good",
    location: "Chattogram",
    image: "/listings/monopoly-classic.jpg",
  },
  {
    key: "rc-racing-car",
    title: "Remote Control Racing Car",
    description:
      "Rechargeable remote control racing car with controller and USB charger. Runs forward, backward and turns smoothly. Body has a few scuffs but works great.",
    categorySlug: "toys-games",
    price: 1800,
    condition: "like_new",
    location: "Cumilla",
    image: "/listings/rc-racing-car.jpg",
  },

  /* Musical Instruments */
  {
    key: "acoustic-guitar",
    title: "Acoustic Guitar with Padded Bag",
    description:
      "Full-size acoustic guitar with a warm tone and comfortable neck. Fresh strings installed recently, no cracks or warping. Comes with a padded gig bag and capo.",
    categorySlug: "musical-instruments",
    price: 12500,
    condition: "good",
    location: "Dhaka",
    image: "/listings/acoustic-guitar.jpg",
  },
  {
    key: "yamaha-keyboard",
    title: "Yamaha 61-Key Portable Keyboard",
    description:
      "Yamaha 61-key portable keyboard with touch response and built-in rhythms. All keys and speakers work properly. Includes music rest and power adapter.",
    categorySlug: "musical-instruments",
    price: 14500,
    condition: "like_new",
    location: "Chattogram",
    image: "/listings/yamaha-keyboard.jpg",
  },
  {
    key: "darbuka-drum",
    title: "Darbuka Drum (Clay Body)",
    description:
      "Handmade clay darbuka with a tight synthetic head and clear resonant tone. Light cosmetic wear on the body, no cracks. Great for folk and acoustic sessions.",
    categorySlug: "musical-instruments",
    price: 3500,
    condition: "good",
    location: "Sylhet",
    image: "/listings/darbuka-drum.jpg",
  },

  /* Pets & Pet Supplies */
  {
    key: "pet-feeding-bowls",
    title: "Stainless Steel Pet Bowls (Set of 2)",
    description:
      "Set of two stainless steel pet bowls with non-slip rubber bases. Easy to clean and suitable for food and water. New in box, bought a size too small.",
    categorySlug: "pets-pet-supplies",
    price: 750,
    condition: "new",
    location: "Dhaka",
    image: "/listings/pet-feeding-bowls.jpg",
  },
  {
    key: "cat-scratching-post",
    title: "Cat Scratching Post",
    description:
      "Sturdy cat scratching post with sisal rope and a dangling toy ball. Base is stable and carpet is clean. My cat prefers the sofa, so this needs a new home.",
    categorySlug: "pets-pet-supplies",
    price: 1800,
    condition: "good",
    location: "Chattogram",
    image: "/listings/cat-scratching-post.jpg",
  },
  {
    key: "pet-travel-carrier",
    title: "Pet Travel Carrier",
    description:
      "Ventilated pet travel carrier for cats and small dogs with secure zip and shoulder strap. Clean inside with no tears. Suitable for vet visits and short trips.",
    categorySlug: "pets-pet-supplies",
    price: 1400,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/pet-travel-carrier.jpg",
  },

  /* Tools & Hardware */
  {
    key: "bosch-cordless-drill",
    title: "Bosch Cordless Drill Set",
    description:
      "Bosch cordless drill set with two drills, batteries, charger and a set of drill bits. Motors are strong and chucks hold bits tightly. Used for a few home projects only.",
    categorySlug: "tools-hardware",
    price: 8500,
    condition: "good",
    location: "Dhaka",
    image: "/listings/bosch-cordless-drill.jpg",
  },
  {
    key: "precision-screwdriver-set",
    title: "Precision Screwdriver Set (20 pcs)",
    description:
      "Precision screwdriver set with 20 bits for phones, laptops, watches and small electronics. Brand new and unused, comes in a clear storage case.",
    categorySlug: "tools-hardware",
    price: 950,
    condition: "new",
    location: "Chattogram",
    image: "/listings/screwdriver-set.jpg",
  },
  {
    key: "adjustable-wrench-set",
    title: "Adjustable Wrench Set",
    description:
      "Set of three adjustable wrenches in different sizes with smooth jaw adjustment. Chrome finish has minor wear but grips nuts well. Great starter set for bike and home repairs.",
    categorySlug: "tools-hardware",
    price: 2200,
    condition: "good",
    location: "Rajshahi",
    image: "/listings/adjustable-wrench-set.jpg",
  },

  /* AI assistant demo listings — realistic scenarios for Bechedaw Assistant
     (used iPhone under 30k in Dhaka, used laptop under 40k in Chattogram,
     wireless headphones under 5k, study table under 8k, new football under
     2k, Samsung phone, mechanical keyboard, programming books). */
  {
    key: "iphone-11-64gb-used",
    title: "iPhone 11 Pro 64GB (Used)",
    description:
      "iPhone 11 Pro 64GB, used for about two years and always with a case and tempered glass. Battery health is 84%, Face ID and all cameras work perfectly. Minor scratches on the frame, screen is clean. Comes with a charging cable.",
    categorySlug: "mobile-phones-tablets",
    price: 27000,
    condition: "good",
    location: "Dhaka",
    image: "/listings/iphone-11-64gb-used.jpg",
  },
  {
    key: "dell-latitude-7490-used",
    title: "Dell Latitude 7490 Business Laptop (Used)",
    description:
      "Dell Latitude 7490 with Intel Core i5 8th Gen, 8GB RAM and 256GB SSD. Solid business laptop for office work, classes and light programming. Battery lasts around 3 hours, charger included. Light wear on the palm rest.",
    categorySlug: "computers-accessories",
    price: 35000,
    condition: "good",
    location: "Chattogram",
    image: "/listings/dell-latitude-7490-used.jpg",
  },
  {
    key: "sony-wh-ch520-wireless-headphones",
    title: "Sony WH-CH520 Wireless Headphones",
    description:
      "Sony WH-CH520 wireless on-ear headphones with up to 50 hours of battery life and multipoint Bluetooth. Bought six months ago, sound is clean and the ear cushions are fresh. Charging cable included.",
    categorySlug: "electronics",
    price: 4200,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/sony-wh-ch520-wireless-headphones.jpg",
  },
  {
    key: "wooden-study-table",
    title: "Wooden Study Table with Drawers",
    description:
      "Solid wooden study table with two side drawers and a wide desktop. Perfect for students or a home office corner. Strong legs, smooth drawers, only minor surface scratches from regular use.",
    categorySlug: "furniture",
    price: 6500,
    condition: "good",
    location: "Dhaka",
    image: "/listings/wooden-study-table.jpg",
  },
  {
    key: "nivia-football-new",
    title: "Football Size 5 (Brand New)",
    description:
      "Brand new size 5 football, machine-stitched with a butyl bladder for great air retention. Never used on the field, still with tags. Ideal for practice matches and everyday play.",
    categorySlug: "sports-outdoors",
    price: 1400,
    condition: "new",
    location: "Dhaka",
    image: "/listings/nivia-football-new.jpg",
  },
  {
    key: "samsung-galaxy-a14",
    title: "Samsung Galaxy A14 (6/128GB)",
    description:
      "Samsung Galaxy A14 with 6GB RAM and 128GB storage. Large 6.6-inch display, 5000mAh battery easily lasts a full day. Used carefully with a cover, screen has no scratches. Box and original charger included.",
    categorySlug: "mobile-phones-tablets",
    price: 15000,
    condition: "good",
    location: "Khulna",
    image: "/listings/samsung-galaxy-a14.jpg",
  },
  {
    key: "royal-kludge-rk61-keyboard",
    title: "Royal Kludge RK61 Mechanical Keyboard",
    description:
      "Royal Kludge RK61 60% mechanical keyboard with red switches, hot-swappable PCB and RGB backlight. Works wired or over Bluetooth. All keys register perfectly, keycaps are clean with no shine.",
    categorySlug: "computers-accessories",
    price: 3300,
    condition: "like_new",
    location: "Dhaka",
    image: "/listings/royal-kludge-rk61-keyboard.jpg",
  },
  {
    key: "python-programming-books",
    title: "Python & Web Development Programming Books",
    description:
      "Set of three programming books covering Python, JavaScript and responsive web design. Clean pages with no torn corners, light pencil notes only in one chapter. Great for university students and self-learners.",
    categorySlug: "books-education",
    price: 1600,
    condition: "like_new",
    location: "Chattogram",
    image: "/listings/python-programming-books.jpg",
  },
];

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function seedCatalog(): Promise<void> {
  await connectToDatabase();
  console.log(`Target database: ${getDatabaseName()}`);

  try {
    const [seller, admin] = await Promise.all([
      UserProfile.findOne({
        email: "seller@bechedaw.com",
        role: "seller",
        sellerStatus: "approved",
        isBanned: { $ne: true },
      }).lean(),
      UserProfile.findOne({ role: "admin", isBanned: { $ne: true } }).select("_id").lean(),
    ]);

    if (!seller) {
      throw new Error(
        "Required approved seller seller@bechedaw.com was not found. No listings were created.",
      );
    }

    const categoryIdBySlug = new Map<string, typeof seller._id>();

    // 1. Add only missing categories. Existing categories (matched by exact
    //    slug or case-insensitive name) are preserved exactly as they are.
    let categoriesAdded = 0;
    for (const category of NEW_CATEGORIES) {
      const existing = await Category.findOne({
        $or: [
          { slug: category.slug },
          { name: new RegExp(`^${escapeRegex(category.name)}$`, "i") },
        ],
      }).lean();

      if (existing) {
        categoryIdBySlug.set(category.slug, existing._id);
        if (existing.slug) categoryIdBySlug.set(existing.slug, existing._id);
        console.log(`category exists  ${category.slug} -> ${existing._id} (unchanged)`);
        continue;
      }

      const created = await Category.create({
        name: category.name,
        slug: category.slug,
        description: category.description,
        image: category.image,
        isActive: true,
        parentId: null,
      });
      categoryIdBySlug.set(category.slug, created._id);
      categoriesAdded += 1;
      console.log(`category created ${category.slug} -> ${created._id}`);
    }

    // Ensure every category referenced by the catalogue resolves to a real
    // existing category id (including existing categories such as
    // electronics, books-education, kids-baby, etc.).
    const allCategories = await Category.find({}).select("_id slug").lean();
    for (const category of allCategories) {
      if (category.slug) categoryIdBySlug.set(category.slug, category._id);
    }

    const missingCategories = Array.from(
      new Set(LISTINGS.map((item) => item.categorySlug)),
    ).filter((slug) => !categoryIdBySlug.has(slug));
    if (missingCategories.length > 0) {
      throw new Error(`Missing categories for listings: ${missingCategories.join(", ")}`);
    }

    // 2. Insert only listings that do not already exist for this seller.
    //    Matching by seller + title means user-created listings are never
    //    overwritten, and a re-run skips all previously seeded listings.
    const now = new Date();
    let listingsAdded = 0;
    let listingsSkipped = 0;
    const addedByCategory = new Map<string, number>();

    for (const item of LISTINGS) {
      const existing = await Listing.findOne({
        sellerId: seller._id,
        title: item.title,
      })
        .select("_id status")
        .lean();

      if (existing) {
        listingsSkipped += 1;
        console.log(`listing exists   ${item.title} (${existing.status}, unchanged)`);
        continue;
      }

      const categoryId = categoryIdBySlug.get(item.categorySlug);
      if (!categoryId) {
        throw new Error(`Missing category id for ${item.categorySlug}`);
      }

      const listing = await Listing.create({
        sellerId: seller._id,
        categoryId,
        title: item.title,
        description: item.description,
        price: item.price,
        condition: item.condition,
        images: [item.image],
        location: item.location,
        status: "active",
        approvedAt: now,
        approvedBy: admin?._id ?? null,
        rejectionReason: null,
        isFeatured: false,
        removedAt: null,
        removedBy: null,
        removalReason: null,
        views: 0,
      });
      listingsAdded += 1;
      addedByCategory.set(item.categorySlug, (addedByCategory.get(item.categorySlug) ?? 0) + 1);
      console.log(`listing created  ${item.title} -> ${listing._id}`);
    }

    // 3. Read-only summary.
    const [totalCategories, totalListings, activeListings] = await Promise.all([
      Category.countDocuments({}),
      Listing.countDocuments({}),
      Listing.countDocuments({ status: "active" }),
    ]);

    console.log("");
    console.log("Catalogue seed complete (non-destructive).");
    console.log(`Categories added this run: ${categoriesAdded}`);
    console.log(`Listings added this run:   ${listingsAdded}`);
    console.log(`Listings skipped (existing): ${listingsSkipped}`);
    console.log(
      `Added by category: ${Array.from(addedByCategory.entries())
        .map(([slug, count]) => `${slug}=${count}`)
        .join(", ") || "(none)"}`,
    );
    console.log(`Database totals: categories=${totalCategories} listings=${totalListings} active=${activeListings}`);
  } finally {
    await disconnectFromDatabase();
  }
}

export { NEW_CATEGORIES, LISTINGS, seedCatalog };

if (import.meta.main) {
  seedCatalog()
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      console.error("Failed to seed catalogue:", error);
      process.exit(1);
    });
}
