import { Listing, ListingDocument } from "../models/listing";
import { Types } from "mongoose";

export async function getListings(
  filter: Record<string, any>,
  sort: Record<string, any>,
  page: number,
  limit: number,
): Promise<ListingDocument[]> {
  return Listing.find(filter)
    .sort(sort)
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();
}

export async function getListingsCount(filter: Record<string, any>): Promise<number> {
  return Listing.countDocuments(filter);
}

export async function getListingById(id: string): Promise<ListingDocument | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  return Listing.findById(id).lean();
}