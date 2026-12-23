import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { authorize } from "../shared/middleware/authorize.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { type AuthUser, type AuthenticatedRequest } from "../shared/middleware/auth.ts";
import { USER_ROLES, SELLER_STATUSES } from "../models/user.ts";
import {
  getAdminUserById,
  listAdminUsers,
  listAdminUserOrders,
  setAdminSellerSuspension,
  setAdminUserBanStatus,
  updateAdminUserRole,
} from "../services/admin-user.ts";

const router = Router();

router.use(authenticate, authorize("admin"));

const objectIdString = z
  .string()
  .refine((val) => Types.ObjectId.isValid(val), "Invalid MongoDB ObjectId");

const listUsersQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  role: z.enum(USER_ROLES).optional(),
  sellerStatus: z.enum(SELLER_STATUSES).optional(),
  isBanned: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const userIdParamsSchema = z.object({ id: objectIdString });

const banBodySchema = z
  .object({
    isBanned: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

const roleBodySchema = z
  .object({
    role: z.enum(USER_ROLES),
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .strict();

const userOrdersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

const sellerSuspensionBodySchema = z
  .object({
    isSuspended: z.boolean(),
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .strict();

function adminUser(req: Request): AuthUser {
  return (req as AuthenticatedRequest).user as AuthUser;
}

router.get(
  "/",
  validate({ query: listUsersQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof listUsersQuerySchema>;
    const { data, meta } = await listAdminUsers(query);
    res.json(success(data, "Users loaded", { ...meta }));
  }),
);

router.get(
  "/:id",
  validate({ params: userIdParamsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof userIdParamsSchema>;
    const user = await getAdminUserById(id);
    res.json(success(user, "User loaded"));
  }),
);

router.patch(
  "/:id/ban",
  validate({ params: userIdParamsSchema, body: banBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof userIdParamsSchema>;
    const { isBanned } = req.validatedBody as z.infer<typeof banBodySchema>;

    const user = await setAdminUserBanStatus({
      targetUserId: id,
      adminUserId: admin._id,
      isBanned,
    });

    res.json(
      success(
        user,
        isBanned ? "User account banned successfully" : "User account unbanned successfully",
      ),
    );
  }),
);

router.get(
  "/:id/orders",
  validate({ params: userIdParamsSchema, query: userOrdersQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.validatedParams as z.infer<typeof userIdParamsSchema>;
    const query = req.validatedQuery as z.infer<typeof userOrdersQuerySchema>;
    const { data, meta } = await listAdminUserOrders(id, {
      page: query.page,
      limit: query.limit,
    });
    res.json(success(data, "User orders loaded", { ...meta }));
  }),
);

router.patch(
  "/:id/seller-suspension",
  validate({ params: userIdParamsSchema, body: sellerSuspensionBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof userIdParamsSchema>;
    const { isSuspended, reason } = req.validatedBody as z.infer<
      typeof sellerSuspensionBodySchema
    >;

    const user = await setAdminSellerSuspension({
      targetUserId: id,
      adminUserId: admin._id,
      isSuspended,
      reason,
    });

    res.json(
      success(
        user,
        isSuspended ? "Seller suspended successfully" : "Seller restored successfully",
      ),
    );
  }),
);

router.patch(
  "/:id/role",
  validate({ params: userIdParamsSchema, body: roleBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const admin = adminUser(req);
    const { id } = req.validatedParams as z.infer<typeof userIdParamsSchema>;
    const { role, reason } = req.validatedBody as z.infer<typeof roleBodySchema>;

    const user = await updateAdminUserRole({
      targetUserId: id,
      adminUserId: admin._id,
      role,
      reason,
    });

    res.json(success(user, "User role updated successfully"));
  }),
);

export default router;
