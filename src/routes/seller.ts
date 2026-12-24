import { Router, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { authenticate } from "../shared/middleware/authenticate.ts";
import { requireApprovedSeller } from "../shared/middleware/requireApprovedSeller.ts";
import { validate } from "../shared/middleware/validate.ts";
import { success } from "../shared/http/envelope.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import {
  buildSellerProfile,
  getSellerDashboard,
  getSellerListings,
  getSellerOrders,
  updateSellerProfile,
  type ListingStatus,
} from "../services/seller.ts";
import { ORDER_STATUSES, type OrderStatus } from "../models/order.ts";
import { isAllowedAvatarUrl, normalizeAvatarUpdate } from "../shared/validation/avatar.ts";
import { syncAuthUserProfile } from "../services/auth-user-sync.ts";

const router = Router();

// Every route under /api/v1/sellers/me requires an approved seller.
router.use(authenticate, requireApprovedSeller);

const paginationFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
};

const listingsQuerySchema = z.object({
  status: z.enum(["pending", "active", "rejected", "sold", "removed"]).optional(),
  ...paginationFields,
});

const ordersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  search: z.string().trim().max(100).optional(),
  ...paginationFields,
});

const phoneSchema = z
  .string()
  .trim()
  .max(24, "Phone number is too long")
  .refine(
    (value) => {
      if (value === "") return true;
      if (!/^\+?[0-9\s\-()]+$/.test(value)) return false;
      const digits = value.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15;
    },
    { message: "Enter a valid phone number (10-15 digits)" },
  );

const profileUpdateSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(80, "Name is too long").optional(),
    phone: phoneSchema.optional(),
    city: z.string().trim().max(60, "City name is too long").optional(),
    bio: z.string().trim().max(300, "Bio must be 300 characters or fewer").optional(),
    // Business profile fields use the same bounds as seller application data.
    businessName: z
      .string()
      .trim()
      .min(2, "Business name must be at least 2 characters")
      .max(100, "Business name must be 100 characters or fewer")
      .optional(),
    businessDescription: z
      .string()
      .trim()
      .min(20, "Business description must be at least 20 characters")
      .max(1000, "Business description must be 1000 characters or fewer")
      .optional(),
    language: z.enum(["en", "bn"]).optional(),
    currency: z.enum(["BDT", "USD"]).optional(),
    // Avatars must be uploaded Cloudinary URLs (or legacy local uploads), or
    // empty to reset to the placeholder. Arbitrary external URLs are rejected.
    image: z
      .string()
      .trim()
      .max(500, "Image URL is too long")
      .refine((value) => value === "" || isAllowedAvatarUrl(value), {
        message: "Image must be an uploaded Cloudinary avatar URL or empty to clear it",
      })
      .optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one profile field to update",
  });

// GET /api/v1/sellers/me/profile
router.get(
  "/profile",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const profile = await buildSellerProfile(user);
    res.json(success({ profile }, "Seller profile loaded"));
  }),
);

// PATCH /api/v1/sellers/me/profile
router.patch(
  "/profile",
  validate({ body: profileUpdateSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const body = req.validatedBody as z.infer<typeof profileUpdateSchema>;
    const profile = await updateSellerProfile(user, body);

    if (body.image !== undefined || body.name !== undefined) {
      await syncAuthUserProfile(user.authUserId, {
        ...(body.name !== undefined ? { name: profile.name } : {}),
        ...(body.image !== undefined
          ? { image: normalizeAvatarUpdate(body.image) ?? null }
          : {}),
      });
    }

    res.json(success({ profile }, "Seller profile updated"));
  }),
);

// GET /api/v1/sellers/me/dashboard
router.get(
  "/dashboard",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const data = await getSellerDashboard(user);
    res.json(success(data, "Seller dashboard loaded"));
  }),
);

// GET /api/v1/sellers/me/listings?status=&page=&limit=
router.get(
  "/listings",
  validate({ query: listingsQuerySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const query = req.validatedQuery as z.infer<typeof listingsQuerySchema>;
    const { data, meta } = await getSellerListings(user, {
      status: query.status as ListingStatus | undefined,
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "Seller listings loaded", { ...meta }));
  }),
);

// GET /api/v1/sellers/me/orders?status=&search=&page=&limit=
router.get(
  "/orders",
  validate({ query: ordersQuerySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user as AuthUser;
    const query = req.validatedQuery as z.infer<typeof ordersQuerySchema>;
    const { data, meta } = await getSellerOrders(user, {
      status: query.status as OrderStatus | undefined,
      search: query.search,
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "Seller orders loaded", { ...meta }));
  }),
);

export default router;
