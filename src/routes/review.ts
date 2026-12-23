import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Listing } from "../models/listing.ts";
import { Order } from "../models/order.ts";
import { Review } from "../models/review.ts";
import { UserProfile } from "../models/user.ts";
import { createPaginationMeta, success } from "../shared/http/envelope.ts";
import {
  ConflictError,
  NotDeliveredError,
  NotFoundError,
} from "../shared/http/errors.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { validate } from "../shared/middleware/validate.ts";

const router = Router();

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const listingReviewsQuerySchema = z
  .object({
    listingId: objectIdString,
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

// GET /api/v1/reviews?listingId=... — public reviews for one listing.
// Registered before `router.use(authenticate)` so guests can read them.
// Only safe fields are exposed; the referenced listing must exist.
router.get(
  "/",
  validate({ query: listingReviewsQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { listingId, page, limit } = req.validatedQuery as z.infer<
      typeof listingReviewsQuerySchema
    >;

    const listing = await Listing.findById(listingId).select("_id").lean();
    if (!listing) {
      throw new NotFoundError("Listing", listingId);
    }

    const filter = { listingId: new Types.ObjectId(listingId) };
    const [total, reviews, ratingStats] = await Promise.all([
      Review.countDocuments(filter),
      Review.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      // Whole-listing average, not page-local.
      Review.aggregate<{ _id: null; averageRating: number | null }>([
        { $match: filter },
        { $group: { _id: null, averageRating: { $avg: "$rating" } } },
      ]),
    ]);
    const averageRating =
      ratingStats[0]?.averageRating != null
        ? Number(ratingStats[0].averageRating.toFixed(2))
        : null;

    const reviewerIds = Array.from(
      new Set(reviews.map((review) => String(review.reviewerId))),
    ).map((id) => new Types.ObjectId(id));
    const reviewers =
      reviewerIds.length > 0
        ? await UserProfile.find({ _id: { $in: reviewerIds } })
            .select("_id name image")
            .lean<
              Array<{ _id: Types.ObjectId; name?: string; image?: string | null }>
            >()
        : [];

    const reviewerById = new Map(reviewers.map((r) => [String(r._id), r]));

    const data = reviews.map((review) => {
      const reviewer = reviewerById.get(String(review.reviewerId));
      return {
        id: String(review._id),
        rating: review.rating,
        comment: review.comment,
        createdAt: review.createdAt.toISOString(),
        reviewer: reviewer
          ? {
              id: String(reviewer._id),
              name: reviewer.name ?? "Bechedaw buyer",
              image: reviewer.image ?? null,
            }
          : null,
      };
    });

    res.json(
      success(data, "Listing reviews loaded", {
        ...createPaginationMeta(page, limit, total),
        averageRating,
      }),
    );
  }),
);

router.use(authenticate);

const createReviewSchema = z
  .object({
    orderId: objectIdString,
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(1000).optional(),
  })
  .strict();

const reviewIdParamSchema = z.object({ id: objectIdString });

// GET /api/v1/reviews/me — caller's submitted reviews + delivered orders eligible for review
router.get(
  "/me",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const reviewerId = new Types.ObjectId(user._id);

    const [reviews, deliveredOrders] = await Promise.all([
      Review.find({ reviewerId }).sort({ createdAt: -1 }).lean(),
      Order.find({ buyerId: reviewerId, status: "delivered" })
        .sort({ deliveredAt: -1, createdAt: -1 })
        .lean(),
    ]);

    const reviewedOrderIds = new Set(reviews.map((r) => String(r.orderId)));
    const pendingOrders = deliveredOrders.filter(
      (o) => !reviewedOrderIds.has(String(o._id)),
    );

    const listingIds = [
      ...reviews.map((r) => r.listingId),
      ...pendingOrders.map((o) => o.listingId),
    ];
    const sellerIds = [
      ...reviews.map((r) => r.sellerId),
      ...pendingOrders.map((o) => o.sellerId),
    ];

    const [listings, sellers] = await Promise.all([
      Listing.find({ _id: { $in: listingIds } })
        .select("title images status")
        .lean(),
      UserProfile.find({ _id: { $in: sellerIds } })
        .select("name")
        .lean<Array<{ _id: Types.ObjectId; name: string }>>(),
    ]);

    const listingMap = new Map(listings.map((l) => [String(l._id), l]));
    const sellerMap = new Map(sellers.map((s) => [String(s._id), s.name]));

    const submitted = reviews.map((r) => {
      const listing = listingMap.get(String(r.listingId));
      return {
        id: String(r._id),
        orderId: String(r.orderId),
        listingId: String(r.listingId),
        listingTitle: listing?.title ?? "Listing unavailable",
        // Public listing route only resolves while active; sold/removed
        // listings intentionally expose no public link.
        listingPublicId:
          listing && listing.status === "active" ? String(r.listingId) : null,
        listingImage:
          listing && Array.isArray(listing.images) && listing.images[0]
            ? listing.images[0]
            : "/listing-placeholder.svg",
        sellerName: sellerMap.get(String(r.sellerId)) ?? "Bechedaw seller",
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt.toISOString(),
      };
    });

    const eligibleOrders = pendingOrders.map((o) => {
      const listing = listingMap.get(String(o.listingId));
      return {
        orderId: String(o._id),
        orderNumber: o.orderNumber,
        listingId: String(o.listingId),
        listingTitle: listing?.title ?? "Listing unavailable",
        listingImage:
          listing && Array.isArray(listing.images) && listing.images[0]
            ? listing.images[0]
            : "/listing-placeholder.svg",
        sellerName: sellerMap.get(String(o.sellerId)) ?? "Bechedaw seller",
        deliveredAt: o.deliveredAt ? o.deliveredAt.toISOString() : null,
      };
    });

    res.json(
      success(
        { reviews: submitted, eligibleOrders },
        "Buyer reviews loaded",
      ),
    );
  }),
);

// POST /api/v1/reviews — buyer reviews a delivered order (one review per order)
router.post(
  "/",
  validate({ body: createReviewSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { orderId, rating, comment } = req.validatedBody as z.infer<
      typeof createReviewSchema
    >;

    const order = await Order.findById(orderId).lean();
    if (!order || String(order.buyerId) !== user._id) {
      throw new NotFoundError("Order");
    }

    if (order.status !== "delivered") {
      throw new NotDeliveredError(
        "Only delivered orders can be reviewed",
      );
    }

    try {
      const created = await Review.create({
        orderId: order._id,
        listingId: order.listingId,
        reviewerId: new Types.ObjectId(user._id),
        sellerId: order.sellerId,
        rating,
        comment: comment ?? "",
      });

      res.status(201).json(
        success(
          {
            id: String(created._id),
            orderId: String(created.orderId),
            listingId: String(created.listingId),
            rating: created.rating,
            comment: created.comment,
            createdAt: created.createdAt.toISOString(),
          },
          "Review submitted successfully",
        ),
      );
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: unknown }).code === 11000
      ) {
        throw new ConflictError("You have already reviewed this order");
      }
      throw error;
    }
  }),
);

// DELETE /api/v1/reviews/:id — owner deletes own review
router.delete(
  "/:id",
  validate({ params: reviewIdParamSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const { id } = req.validatedParams as z.infer<typeof reviewIdParamSchema>;

    const deleted = await Review.findOneAndDelete({
      _id: id,
      reviewerId: new Types.ObjectId(user._id),
    }).lean();

    if (!deleted) {
      throw new NotFoundError("Review");
    }

    res.json(success({ id }, "Review deleted"));
  }),
);

export default router;
