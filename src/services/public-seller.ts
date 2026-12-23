import { Types, type SortOrder } from "mongoose";
import { Listing } from "../models/listing.ts";
import { UserProfile } from "../models/user.ts";
import { NotFoundError } from "../shared/http/errors.ts";
import { attachReservationFlags } from "./listing.ts";

const LISTING_PLACEHOLDER_IMAGE = "/listing-placeholder.svg";

export const PUBLIC_SELLER_SORTS = ["newest", "price_asc", "price_desc"] as const;
export type PublicSellerSort = (typeof PUBLIC_SELLER_SORTS)[number];

export interface PublicSellerDto {
  id: string;
  name: string;
  /** Stored seller avatar URL, or null when the seller has not set one. */
  avatar: string | null;
  /** Raw city set on the seller profile (empty string when unset). */
  city: string;
  /** Display location, e.g. "Dhaka, BD" or "Bangladesh". */
  location: string;
  bio: string;
  /** Approved public business name (empty string when not set). */
  businessName: string;
  /** Approved public business description (empty string when not set). */
  businessDescription: string;
  sellerStatus: "approved";
  /** ISO-8601 timestamp of when the seller joined. */
  memberSince: string | null;
  activeListings: number;
}

export interface PublicSellerListingDto {
  id: string;
  title: string;
  category: string;
  price: number;
  currency: "BDT";
  condition: "new" | "like_new" | "good" | "fair";
  location: string;
  image: string;
  imageAlt: string;
  images: string[];
  createdAt: string | null;
  /** Derived from actual pending orders; never exposes order/buyer data. */
  isReserved: boolean;
}

export interface PublicSellerProfilePayload {
  seller: PublicSellerDto;
  listings: PublicSellerListingDto[];
}

export interface PublicSellerPaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
}

/** Allowlisted seller fields — never includes email, phone, authUserId, etc. */
interface PublicSellerRecord {
  _id: Types.ObjectId;
  name?: string;
  image?: string | null;
  city?: string;
  bio?: string;
  businessName?: string;
  businessDescription?: string;
  role?: string;
  sellerStatus?: string;
  isBanned?: boolean;
  createdAt?: Date | string;
}

interface PublicListingRecord {
  _id: Types.ObjectId;
  title?: string;
  price?: number;
  condition?: string;
  images?: unknown;
  location?: string | null;
  createdAt?: Date | string;
  categoryId?: { name?: string } | Types.ObjectId | string | null;
  isReserved?: unknown;
}

const SORT_MAP: Record<PublicSellerSort, Record<string, SortOrder>> = {
  newest: { createdAt: -1, _id: -1 },
  price_asc: { price: 1, _id: 1 },
  price_desc: { price: -1, _id: -1 },
};

const UUID_OBJECT_ID = /^[a-f\d]{24}$/i;

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function sanitizeStrings(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function categoryName(categoryId: PublicListingRecord["categoryId"]): string {
  if (
    categoryId &&
    typeof categoryId === "object" &&
    "name" in categoryId &&
    typeof categoryId.name === "string" &&
    categoryId.name.trim().length > 0
  ) {
    return categoryId.name.trim();
  }
  return "Uncategorised";
}

/** Pure allowlist DTO mapper for a seller listing. */
export function toPublicSellerListingDto(doc: PublicListingRecord): PublicSellerListingDto {
  const images = sanitizeStrings(doc.images);
  const title = typeof doc.title === "string" ? doc.title : "";
  const condition =
    doc.condition === "new" ||
    doc.condition === "like_new" ||
    doc.condition === "good" ||
    doc.condition === "fair"
      ? doc.condition
      : "fair";

  return {
    id: String(doc._id),
    title,
    category: categoryName(doc.categoryId),
    price: typeof doc.price === "number" && Number.isFinite(doc.price) ? doc.price : 0,
    currency: "BDT",
    condition,
    location: doc.location?.trim() || "Bangladesh",
    image: images[0] ?? LISTING_PLACEHOLDER_IMAGE,
    imageAlt: title,
    images,
    createdAt: toIso(doc.createdAt),
    isReserved: doc.isReserved === true,
  };
}

function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PublicSellerPaginationMeta {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return { page, limit, total, totalPages, hasNext: page < totalPages };
}

/**
 * Public seller profile + paginated active listings.
 *
 * Only approved, non-banned sellers have a public profile; everyone else is
 * reported as not found so private/unavailable accounts are never revealed.
 * The returned DTO is an explicit allowlist (no email, phone, authUserId,
 * wishlist, notifications, moderation fields or listing moderation fields).
 */
export async function getPublicSellerProfile(
  sellerId: string,
  options: { page: number; limit: number; sort: PublicSellerSort },
): Promise<{ data: PublicSellerProfilePayload; meta: PublicSellerPaginationMeta }> {
  if (!UUID_OBJECT_ID.test(sellerId)) {
    throw new NotFoundError("Seller", sellerId);
  }

  // Explicit public allowlist projection. isBanned/role/sellerStatus are used
  // only to decide availability and are never returned verbatim except the
  // public "approved" status below.
  const user = await UserProfile.findById(sellerId)
    .select("_id name image city bio businessName businessDescription role sellerStatus isBanned createdAt")
    .lean<PublicSellerRecord | null>();

  if (
    !user ||
    user.isBanned === true ||
    user.role !== "seller" ||
    user.sellerStatus !== "approved"
  ) {
    throw new NotFoundError("Seller", sellerId);
  }

  const sellerObjectId = new Types.ObjectId(sellerId);
  const filter = { sellerId: sellerObjectId, status: "active" as const };
  const skip = (options.page - 1) * options.limit;

  const [total, docs] = await Promise.all([
    Listing.countDocuments(filter),
    Listing.find(filter)
      .sort(SORT_MAP[options.sort])
      .skip(skip)
      .limit(options.limit)
      .populate("categoryId", "name")
      .lean<PublicListingRecord[]>(),
  ]);

  const city = user.city?.trim() ?? "";
  const seller: PublicSellerDto = {
    id: String(user._id),
    name: user.name?.trim() || "Bechedaw Seller",
    avatar: user.image?.trim() || null,
    city,
    location: city ? `${city}, BD` : "Bangladesh",
    bio: user.bio?.trim() ?? "",
    businessName: user.businessName?.trim() ?? "",
    businessDescription: user.businessDescription?.trim() ?? "",
    sellerStatus: "approved",
    memberSince: toIso(user.createdAt),
    activeListings: total,
  };

  // Derived reservation flag for the page's listing cards (one batched
  // indexed query; no order or buyer details exposed).
  const docsWithReservation = await attachReservationFlags(docs);

  return {
    data: {
      seller,
      listings: docsWithReservation.map(toPublicSellerListingDto),
    },
    meta: buildPaginationMeta(options.page, options.limit, total),
  };
}
