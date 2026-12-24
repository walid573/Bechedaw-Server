import { Types } from "mongoose";
import { Category } from "../models/category.ts";
import { Listing, type ListingDocument } from "../models/listing.ts";
import { Order, ORDER_STATUSES, type OrderDocument, type OrderStatus } from "../models/order.ts";
import { Payment, type PaymentStatus } from "../models/payment.ts";
import { UserProfile, type SellerStatus } from "../models/user.ts";
import { NotFoundError } from "../shared/http/errors.ts";
import { type AuthUser } from "../shared/middleware/auth.ts";
import {
  expireStalePendingOrders,
  toShippingAddressDto,
  type ShippingAddressDto,
} from "./order.ts";

const LISTING_PLACEHOLDER_IMAGE = "/listing-placeholder.svg";
const AVATAR_PLACEHOLDER = "/avatar-demo.svg";
const MONTH_LABELS: readonly string[] = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export type ListingCondition = ListingDocument["condition"];
export type ListingStatus = ListingDocument["status"];

export interface SellerProfilePayload {
  id: string;
  name: string;
  email: string;
  phone: string;
  /** City stored on the profile, e.g. "Dhaka" (empty when not set). */
  city: string;
  /** Display location, e.g. "Dhaka, BD" or "Bangladesh". */
  location: string;
  bio: string;
  /** Approved business name; empty string when not set. */
  businessName: string;
  /** Approved business description; empty string when not set. */
  businessDescription: string;
  avatar: string;
  /** ISO-8601 timestamp of when the marketplace profile was created. */
  memberSince: string;
  sellerStatus: SellerStatus;
  accountStatus: "active" | "banned";
  language: "en" | "bn";
  currency: "BDT" | "USD";
}

export interface SellerProfileUpdateInput {
  name?: string;
  phone?: string;
  city?: string;
  bio?: string;
  businessName?: string;
  businessDescription?: string;
  language?: "en" | "bn";
  currency?: "BDT" | "USD";
  /** Empty string removes the custom avatar (falls back to the placeholder). */
  image?: string;
}

export interface SellerKpiPayload {
  id:
    | "total"
    | "active"
    | "pending"
    | "sold"
    | "ordersReceived"
    | "salesRevenue"
    | "pendingShipments";
  label: string;
  value: number;
  icon:
    | "listings"
    | "active"
    | "pending"
    | "sold"
    | "orders"
    | "revenue"
    | "shipments";
}

export interface SellerDashboardPayload {
  profile: SellerProfilePayload;
  kpis: SellerKpiPayload[];
  salesOverview: {
    currency: "BDT";
    isSampleData: boolean;
    points: Array<{ month: string; revenue: number }>;
  };
  recentOrders: Array<{
    id: string;
    orderNumber: string;
    itemTitle: string;
    amount: number;
    currency: "BDT";
    status: OrderStatus;
    placedAt: string;
  }>;
  recentListings: Array<{
    id: string;
    title: string;
    price: number;
    currency: "BDT";
    status: ListingStatus;
    image: string;
    imageAlt: string;
  }>;
}

export interface SellerListingPayload {
  id: string;
  publicId: string | null;
  title: string;
  category: string;
  condition: ListingCondition;
  price: number;
  currency: "BDT";
  status: ListingStatus;
  image: string;
  imageAlt: string;
  location: string | null;
  /** Server-recorded public detail-page views (0 on legacy documents). */
  views: number;
  createdAt: string;
  rejectionReason: string | null;
}

export interface SellerListingsPayload {
  profile: SellerProfilePayload;
  listings: SellerListingPayload[];
}

export interface SellerOrderPayload {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  /** Separate payment lifecycle state (null until a payment attempt exists). */
  paymentStatus: PaymentStatus | null;
  /** Snapshot address for fulfilling this order (owning seller only). */
  shippingAddress: ShippingAddressDto | null;
  amount: number;
  currency: "BDT";
  placedAt: string;
  paidAt: string | null;
  confirmedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  listing: {
    id: string;
    title: string;
    category: string | null;
    image: string;
    imageAlt: string;
    /** Public `/listing/[id]` slug while the listing is live; otherwise null. */
    publicId: string | null;
  };
  buyer: {
    id: string;
    name: string;
  };
}

export interface SellerOrdersPayload {
  profile: SellerProfilePayload;
  orders: SellerOrderPayload[];
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
}

function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return { page, limit, total, totalPages, hasNext: page < totalPages };
}

/** Pagination meta for seller orders, plus unfiltered status counts/earned. */
export interface SellerOrdersMeta extends PaginationMeta {
  counts: Record<OrderStatus, number>;
  earned: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function primaryImage(images: string[] | undefined): string {
  const first = images?.find((image) => typeof image === "string" && image.trim().length > 0);
  return first ?? LISTING_PLACEHOLDER_IMAGE;
}

function uniqueIds(ids: Types.ObjectId[]): Types.ObjectId[] {
  const seen = new Set<string>();
  const unique: Types.ObjectId[] = [];
  for (const id of ids) {
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(id);
  }
  return unique;
}

interface ProfileDoc {
  name?: string
  email?: string
  phone?: string
  city?: string
  bio?: string
  businessName?: string
  businessDescription?: string
  image?: string | null
  sellerStatus?: SellerStatus
  isBanned?: boolean
  language?: "en" | "bn"
  currency?: "BDT" | "USD"
  createdAt?: Date | string
}

/**
 * Public seller profile derived from the marketplace `users` document.
 * Falls back to the latest listing's location when the seller has not set a
 * city on their profile yet.
 */
export async function buildSellerProfile(user: AuthUser): Promise<SellerProfilePayload> {
  const [profileDoc, locationDoc] = await Promise.all([
    UserProfile.findById(user._id)
      .select("name email phone city bio businessName businessDescription image sellerStatus isBanned language currency createdAt")
      .lean<ProfileDoc>(),
    Listing.findOne({ sellerId: user._id, location: { $nin: [null, ""] } })
      .sort({ createdAt: -1 })
      .select("location")
      .lean<{ location?: string | null }>(),
  ]);

  const city = profileDoc?.city?.trim() || "";
  const listingCity = locationDoc?.location?.trim();
  const location = city
    ? `${city}, BD`
    : listingCity
      ? `${listingCity}, BD`
      : "Bangladesh";

  const memberSinceDate = profileDoc?.createdAt ? new Date(profileDoc.createdAt) : null;
  const memberSince =
    memberSinceDate && !Number.isNaN(memberSinceDate.getTime())
      ? memberSinceDate.toISOString()
      : new Date().toISOString();

  return {
    id: user._id,
    name: profileDoc?.name?.trim() || user.name,
    email: profileDoc?.email ?? user.email,
    phone: profileDoc?.phone ?? "",
    city,
    location,
    bio: profileDoc?.bio ?? "",
    businessName: profileDoc?.businessName ?? "",
    businessDescription: profileDoc?.businessDescription ?? "",
    avatar: profileDoc?.image?.trim() || AVATAR_PLACEHOLDER,
    memberSince,
    sellerStatus: profileDoc?.sellerStatus ?? user.sellerStatus,
    accountStatus: profileDoc?.isBanned ? "banned" : "active",
    language: profileDoc?.language ?? "en",
    currency: profileDoc?.currency ?? "BDT",
  };
}

/**
 * Updates the signed-in seller's editable profile fields in the marketplace
 * `users` collection and returns the refreshed profile payload.
 */
export async function updateSellerProfile(
  user: AuthUser,
  input: SellerProfileUpdateInput,
): Promise<SellerProfilePayload> {
  const update: Record<string, unknown> = {};

  if (input.name !== undefined) update.name = input.name.trim();
  if (input.phone !== undefined) update.phone = input.phone.trim();
  if (input.city !== undefined) update.city = input.city.trim();
  if (input.bio !== undefined) update.bio = input.bio.trim();
  if (input.businessName !== undefined) update.businessName = input.businessName.trim();
  if (input.businessDescription !== undefined) {
    update.businessDescription = input.businessDescription.trim();
  }
  if (input.language !== undefined) update.language = input.language;
  if (input.currency !== undefined) update.currency = input.currency;
  if (input.image !== undefined) update.image = input.image.trim() || null;

  const updated = await UserProfile.findByIdAndUpdate(
    user._id,
    { $set: update },
    { new: true, runValidators: true },
  ).lean<ProfileDoc | null>();

  if (!updated) throw new NotFoundError("Seller profile", user._id);

  return buildSellerProfile(user);
}

function monthKey(year: number, monthIndex: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
}

/** Last six calendar months (oldest first) as `{ key, label }` buckets. */
function buildMonthBuckets(now: Date): Array<{ key: string; label: string }> {
  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1));
    return {
      key: monthKey(date.getUTCFullYear(), date.getUTCMonth()),
      label: MONTH_LABELS[date.getUTCMonth()] ?? "",
    };
  });
}

/**
 * Lifetime successfully-paid sales for a seller, computed from `payments`.
 *
 * Only payments still in `paid` status count: pending/failed/expired never
 * settled, and a confirmed full refund moves the payment to `refunded`
 * (excluded here, as are in-flight `processing`/`succeeded` refunds).
 * Grouping by `orderId` first guarantees one contribution per order even
 * if legacy duplicates exist (the partial unique index already enforces
 * one paid payment per order for new data).
 */
export async function aggregateSellerPaidSales(
  sellerId: Types.ObjectId,
): Promise<{ revenue: number; paidOrderCount: number }> {
  const [row] = await Payment.aggregate<{
    _id: null;
    revenue: number;
    paidOrderCount: number;
  }>([
    {
      $match: {
        sellerId,
        status: "paid",
        refundStatus: { $nin: ["processing", "succeeded"] },
      },
    },
    { $group: { _id: "$orderId", amount: { $sum: "$amount" } } },
    {
      $group: {
        _id: null,
        revenue: { $sum: "$amount" },
        paidOrderCount: { $sum: 1 },
      },
    },
  ]);
  return {
    revenue: row?.revenue ?? 0,
    paidOrderCount: row?.paidOrderCount ?? 0,
  };
}

/**
 * Seller dashboard summary for `GET /sellers/me/dashboard`.
 * KPIs, revenue chart, recent orders and recent listings are all computed
 * from the `listings` and `orders` collections.
 */
export async function getSellerDashboard(user: AuthUser): Promise<SellerDashboardPayload> {
  const sellerId = new Types.ObjectId(user._id);
  // Lazily expire this seller's stale unpaid pending orders first (bounded,
  // race-safe via the existing order-expiry service) so pending KPI counts and
  // recent orders never include policy-expired pending records. Paid orders
  // awaiting confirmation are preserved.
  await expireStalePendingOrders({ sellerId });

  const now = new Date();
  const monthBuckets = buildMonthBuckets(now);
  const windowStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1),
  );

  const [
    profile,
    totalListings,
    activeListings,
    pendingListings,
    soldListings,
    totalOrdersReceived,
    paidSales,
    pendingShipments,
    recentOrderDocs,
    recentListingDocs,
    revenueRows,
  ] = await Promise.all([
    buildSellerProfile(user),
    Listing.countDocuments({ sellerId }),
    Listing.countDocuments({ sellerId, status: "active" }),
    Listing.countDocuments({ sellerId, status: "pending" }),
    Listing.countDocuments({ sellerId, status: "sold" }),
    // Orders received excludes buyer-cancelled/expired and refunded orders,
    // which never became retained sales; pending, in-flight, delivered count.
    Order.countDocuments({ sellerId, status: { $nin: ["cancelled", "refunded"] } }),
    aggregateSellerPaidSales(sellerId),
    // Paid orders awaiting shipment = seller-confirmed orders (confirmation
    // requires a paid payment) whose linked payment is still `paid`.
    Order.aggregate<{ _id: null; count: number }>([
      { $match: { sellerId, status: "confirmed" } },
      {
        $lookup: {
          from: "payments",
          localField: "paymentId",
          foreignField: "_id",
          as: "linkedPayment",
        },
      },
      {
        $match: {
          linkedPayment: {
            $elemMatch: { status: "paid", refundStatus: { $nin: ["processing", "succeeded"] } },
          },
        },
      },
      { $group: { _id: null, count: { $sum: 1 } } },
    ])
      .then((rows) => rows[0]?.count ?? 0)
      .catch(() => 0),
    Order.find({ sellerId }).sort({ createdAt: -1 }).limit(3).lean(),
    Listing.find({ sellerId }).sort({ createdAt: -1 }).limit(3).lean(),
    Order.aggregate<{ _id: string; revenue: number }>([
      { $match: { sellerId, status: { $in: ["confirmed", "shipped", "delivered"] } } },
      { $addFields: { revenueAt: { $ifNull: ["$paidAt", "$confirmedAt", "$createdAt"] } } },
      { $match: { revenueAt: { $gte: windowStart } } },
      {
        $group: {
          _id: {
            $dateToString: { format: "%Y-%m", date: "$revenueAt", timezone: "UTC" },
          },
          revenue: { $sum: "$amount" },
        },
      },
    ]),
  ]);

  const revenueByMonth = new Map(revenueRows.map((row) => [row._id, row.revenue]));

  const orderListingDocs = await Listing.find({
    _id: { $in: uniqueIds(recentOrderDocs.map((order) => order.listingId)) },
  })
    .select("title")
    .lean<Array<{ _id: Types.ObjectId; title: string }>>();
  const listingTitleById = new Map(
    orderListingDocs.map((listing) => [String(listing._id), listing.title]),
  );

  const recentOrders = recentOrderDocs.map((order) => ({
    id: String(order._id),
    orderNumber: order.orderNumber,
    itemTitle: listingTitleById.get(String(order.listingId)) ?? "Listing unavailable",
    amount: order.amount,
    currency: "BDT" as const,
    status: order.status,
    placedAt:
      order.createdAt instanceof Date
        ? order.createdAt.toISOString()
        : new Date(order.createdAt).toISOString(),
  }));

  const recentListings = recentListingDocs.map((listing) => ({
    id: String(listing._id),
    title: listing.title,
    price: listing.price,
    currency: "BDT" as const,
    status: listing.status,
    image: primaryImage(listing.images),
    imageAlt: listing.title,
  }));

  return {
    profile,
    kpis: [
      { id: "total", label: "Total Listings", value: totalListings, icon: "listings" },
      { id: "active", label: "Active", value: activeListings, icon: "active" },
      { id: "pending", label: "Pending", value: pendingListings, icon: "pending" },
      { id: "sold", label: "Sold", value: soldListings, icon: "sold" },
      {
        id: "ordersReceived",
        label: "Total Orders Received",
        value: totalOrdersReceived,
        icon: "orders",
      },
      {
        id: "salesRevenue",
        label: "Total Sales Revenue",
        value: paidSales.revenue,
        icon: "revenue",
      },
      {
        id: "pendingShipments",
        label: "Pending Shipments",
        value: pendingShipments,
        icon: "shipments",
      },
    ],
    salesOverview: {
      currency: "BDT",
      isSampleData: false,
      points: monthBuckets.map((bucket) => ({
        month: bucket.label,
        revenue: revenueByMonth.get(bucket.key) ?? 0,
      })),
    },
    recentOrders,
    recentListings,
  };
}

/**
 * Seller-owned listings for `GET /sellers/me/listings`.
 * Includes pending / rejected / sold rows that never appear publicly.
 */
export async function getSellerListings(
  user: AuthUser,
  options: { status?: ListingStatus; page: number; limit: number },
): Promise<{ data: SellerListingsPayload; meta: PaginationMeta }> {
  const sellerId = new Types.ObjectId(user._id);
  const filter: Record<string, unknown> = { sellerId };
  if (options.status) filter.status = options.status;

  const skip = (options.page - 1) * options.limit;
  const [profile, total, docs] = await Promise.all([
    buildSellerProfile(user),
    Listing.countDocuments(filter),
    Listing.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .lean(),
  ]);

  const categoryDocs = await Category.find({
    _id: { $in: uniqueIds(docs.map((listing) => listing.categoryId)) },
  })
    .select("name")
    .lean<Array<{ _id: Types.ObjectId; name: string }>>();
  const categoryNameById = new Map(
    categoryDocs.map((category) => [String(category._id), category.name]),
  );

  const listings: SellerListingPayload[] = docs.map((listing) => ({
    id: String(listing._id),
    publicId: listing.status === "active" ? String(listing._id) : null,
    title: listing.title,
    category: categoryNameById.get(String(listing.categoryId)) ?? "Uncategorised",
    condition: listing.condition,
    price: listing.price,
    currency: "BDT",
    status: listing.status,
    image: primaryImage(listing.images),
    imageAlt: listing.title,
    location: listing.location ?? null,
    views: listing.views ?? 0,
    createdAt:
      listing.createdAt instanceof Date
        ? listing.createdAt.toISOString()
        : new Date(listing.createdAt).toISOString(),
    rejectionReason:
      listing.status === "rejected"
        ? (listing.rejectionReason ?? "Not approved by admin")
        : null,
  }));

  return {
    data: { profile, listings },
    meta: buildPaginationMeta(options.page, options.limit, total),
  };
}

/**
 * Orders placed on the seller's listings for `GET /sellers/me/orders`.
 * Includes every lifecycle status (pending / confirmed / shipped / delivered / cancelled / refunded).
 */
export async function getSellerOrders(
  user: AuthUser,
  options: { status?: OrderStatus; search?: string; page: number; limit: number },
): Promise<{ data: SellerOrdersPayload; meta: SellerOrdersMeta }> {
  const sellerId = new Types.ObjectId(user._id);
  await expireStalePendingOrders({ sellerId });
  const filter: Record<string, unknown> = { sellerId };
  if (options.status) filter.status = options.status;

  // Search mirrors the dashboard's client-side matcher (order number,
  // listing title/category, buyer name) without widening seller scope.
  const search = options.search?.trim();
  if (search) {
    const pattern = new RegExp(escapeRegExp(search), "i");
    const [titleListings, matchingCategories, matchingBuyers] = await Promise.all([
      Listing.find({ sellerId, title: pattern }).select("_id").lean(),
      Category.find({ name: pattern }).select("_id").lean<{ _id: Types.ObjectId }[]>(),
      UserProfile.find({ name: pattern }).select("_id").lean<{ _id: Types.ObjectId }[]>(),
    ]);
    const byCategory = matchingCategories.length
      ? await Listing.find({
          sellerId,
          categoryId: { $in: matchingCategories.map((c) => c._id) },
        })
          .select("_id")
          .lean<{ _id: Types.ObjectId }[]>()
      : [];
    filter.$or = [
      { orderNumber: pattern },
      {
        listingId: {
          $in: [...titleListings, ...byCategory].map((listing) => listing._id),
        },
      },
      { buyerId: { $in: matchingBuyers.map((buyer) => buyer._id) } },
    ];
  }

  const skip = (options.page - 1) * options.limit;
  const [profile, total, docs, statusRows] = await Promise.all([
    buildSellerProfile(user),
    Order.countDocuments(filter),
    Order.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(options.limit)
      .lean(),
    // Tab counts and earned total span ALL of the seller's orders, ignoring
    // the active status/search filters (same semantics as before).
    Order.aggregate<{ _id: OrderStatus; count: number; earned: number }>([
      { $match: { sellerId } },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
          earned: {
            $sum: {
              $cond: [
                { $in: ["$status", ["confirmed", "shipped", "delivered"]] },
                "$amount",
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const counts = Object.fromEntries(
    ORDER_STATUSES.map((status) => [status, 0]),
  ) as Record<OrderStatus, number>;
  let earned = 0;
  for (const row of statusRows) {
    if (row._id in counts) counts[row._id] = row.count;
    earned += row.earned;
  }

  const listingDocs = await Listing.find({
    _id: { $in: uniqueIds(docs.map((order) => order.listingId)) },
  })
    .select("title status categoryId images")
    .lean();
  const buyerDocs = await UserProfile.find({
    _id: { $in: uniqueIds(docs.map((order) => order.buyerId)) },
  })
    .select("name")
    .lean<Array<{ _id: Types.ObjectId; name: string }>>();
  const categoryDocs = await Category.find({
    _id: { $in: uniqueIds(listingDocs.map((listing) => listing.categoryId)) },
  })
    .select("name")
    .lean<Array<{ _id: Types.ObjectId; name: string }>>();

  const paymentDocs = await Payment.find({
    _id: {
      $in: uniqueIds(
        docs
          .map((order: OrderDocument) => order.paymentId)
          .filter((id): id is Types.ObjectId => !!id),
      ),
    },
  })
    .select("status")
    .lean<Array<{ _id: Types.ObjectId; status: PaymentStatus }>>();
  const paymentStatusById = new Map(paymentDocs.map((p) => [String(p._id), p.status]));

  const listingById = new Map(listingDocs.map((listing) => [String(listing._id), listing]));
  const buyerNameById = new Map(buyerDocs.map((buyer) => [String(buyer._id), buyer.name]));
  const categoryNameById = new Map(
    categoryDocs.map((category) => [String(category._id), category.name]),
  );

  const orders: SellerOrderPayload[] = docs.map((order: OrderDocument) => {
    const listing = listingById.get(String(order.listingId));
    const categoryName = listing
      ? (categoryNameById.get(String(listing.categoryId)) ?? null)
      : null;

    return {
      id: String(order._id),
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentId
        ? (paymentStatusById.get(String(order.paymentId)) ?? null)
        : null,
      shippingAddress: toShippingAddressDto(order.shippingAddress),
      amount: order.amount,
      currency: "BDT",
      placedAt:
        order.createdAt instanceof Date
          ? order.createdAt.toISOString()
          : new Date(order.createdAt).toISOString(),
      paidAt: toIso(order.paidAt),
      confirmedAt: toIso(order.confirmedAt),
      shippedAt: toIso(order.shippedAt),
      deliveredAt: toIso(order.deliveredAt),
      cancelledAt: toIso(order.cancelledAt),
      listing: {
        id: listing ? String(listing._id) : String(order.listingId),
        title: listing?.title ?? "Listing unavailable",
        category: categoryName,
        image: listing ? primaryImage(listing.images) : LISTING_PLACEHOLDER_IMAGE,
        imageAlt: listing?.title ?? "Listing unavailable",
        publicId: listing?.status === "active" ? String(listing._id) : null,
      },
      buyer: {
        id: String(order.buyerId),
        name: buyerNameById.get(String(order.buyerId)) ?? "Bechedaw buyer",
      },
    };
  });

  return {
    data: { profile, orders },
    meta: { ...buildPaginationMeta(options.page, options.limit, total), counts, earned },
  };
}
