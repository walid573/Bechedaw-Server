import { Router, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Category } from "../models/category.ts";
import { Listing } from "../models/listing.ts";
import { UserProfile } from "../models/user.ts";
import { success } from "../shared/http/envelope.ts";
import {
  ConflictError,
  NotApprovedError,
  NotFoundError,
} from "../shared/http/errors.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { validate } from "../shared/middleware/validate.ts";

const router = Router();
router.use(authenticate);

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const addWishlistBodySchema = z
  .object({
    listingId: objectIdString,
  })
  .strict();

const listingParamSchema = z.object({
  listingId: objectIdString,
});

export interface WishlistItemDto {
  id: string;
  title: string;
  price: number;
  currency: string;
  condition: string;
  location: string | null;
  category: string;
  image: string;
  imageAlt: string;
  sellerName: string;
  status: "active";
}

// GET /api/v1/users/me/wishlist — own active wishlisted listings
router.get(
  "/me/wishlist",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const profile = await UserProfile.findById(user._id)
      .select("wishlist")
      .lean<{ wishlist?: Types.ObjectId[] } | null>();

    if (!profile) throw new NotFoundError("Marketplace profile");

    const wishlistIds = Array.isArray(profile.wishlist) ? profile.wishlist : [];
    if (wishlistIds.length === 0) {
      res.json(success([], "Wishlist loaded", { total: 0 }));
      return;
    }

    const activeListings = await Listing.find({
      _id: { $in: wishlistIds },
      status: "active",
    })
      .select("title price currency condition location images categoryId sellerId status")
      .lean();

    const categoryIds = activeListings.map((l) => l.categoryId);
    const sellerIds = activeListings.map((l) => l.sellerId);

    const [categories, sellers] = await Promise.all([
      Category.find({ _id: { $in: categoryIds } })
        .select("name")
        .lean<Array<{ _id: Types.ObjectId; name: string }>>(),
      UserProfile.find({ _id: { $in: sellerIds } })
        .select("name")
        .lean<Array<{ _id: Types.ObjectId; name: string }>>(),
    ]);

    const categoryMap = new Map(categories.map((c) => [String(c._id), c.name]));
    const sellerMap = new Map(sellers.map((s) => [String(s._id), s.name]));
    const listingById = new Map(activeListings.map((l) => [String(l._id), l]));

    const items: WishlistItemDto[] = [];
    for (const id of wishlistIds) {
      const listing = listingById.get(String(id));
      if (!listing) continue;
      items.push({
        id: String(listing._id),
        title: listing.title,
        price: listing.price,
        currency: "BDT",
        condition: listing.condition,
        location: listing.location ?? null,
        category: categoryMap.get(String(listing.categoryId)) ?? "Uncategorised",
        image:
          Array.isArray(listing.images) && listing.images[0]
            ? listing.images[0]
            : "/listing-placeholder.svg",
        imageAlt: listing.title,
        sellerName: sellerMap.get(String(listing.sellerId)) ?? "Bechedaw seller",
        status: "active",
      });
    }

    res.json(success(items, "Wishlist loaded", { total: items.length }));
  }),
);

// POST /api/v1/users/me/wishlist — add active listing to own wishlist ($addToSet)
router.post(
  "/me/wishlist",
  validate({ body: addWishlistBodySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { listingId } = req.validatedBody as z.infer<typeof addWishlistBodySchema>;

    const listing = await Listing.findById(listingId)
      .select("_id status")
      .lean();
    if (!listing) throw new NotFoundError("Listing", listingId);
    if (listing.status !== "active") {
      throw new NotApprovedError("Only active listings can be saved to your wishlist");
    }

    const listingObjectId = new Types.ObjectId(listingId);
    const updated = await UserProfile.findOneAndUpdate(
      { _id: user._id, wishlist: { $ne: listingObjectId } },
      { $addToSet: { wishlist: listingObjectId } },
      { returnDocument: "after" },
    )
      .select("wishlist")
      .lean();

    if (!updated) {
      const exists = await UserProfile.findById(user._id).select("_id").lean();
      if (!exists) throw new NotFoundError("Marketplace profile");
      throw new ConflictError("Listing is already in your wishlist");
    }

    res
      .status(201)
      .json(
        success(
          { listingId, total: updated.wishlist.length },
          "Listing saved to wishlist",
        ),
      );
  }),
);

// DELETE /api/v1/users/me/wishlist/:listingId — remove from own wishlist ($pull)
router.delete(
  "/me/wishlist/:listingId",
  validate({ params: listingParamSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { listingId } = req.validatedParams as z.infer<typeof listingParamSchema>;

    const updated = await UserProfile.findByIdAndUpdate(
      user._id,
      { $pull: { wishlist: new Types.ObjectId(listingId) } },
      { returnDocument: "after" },
    )
      .select("wishlist")
      .lean();

    if (!updated) throw new NotFoundError("Marketplace profile");

    res.json(
      success(
        { listingId, total: updated.wishlist.length },
        "Listing removed from wishlist",
      ),
    );
  }),
);

export default router;
