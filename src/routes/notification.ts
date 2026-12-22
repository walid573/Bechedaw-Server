import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { Types } from "mongoose";

import { authenticate } from "../shared/middleware/authenticate.ts";
import { validate } from "../shared/middleware/validate.ts";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { success } from "../shared/http/envelope.ts";
import { NotFoundError } from "../shared/http/errors.ts";
import {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notifications.ts";
import { type AuthenticatedRequest } from "../shared/middleware/auth.ts";

const router = Router();

// Every notification route is scoped to the authenticated caller.
router.use(authenticate);

/* ------------------------------------------------------------------ */
/* Schemas                                                            */
/* ------------------------------------------------------------------ */

const notificationListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(20).default(20),
  })
  .strict();

const notificationIdParamsSchema = z.object({
  notificationId: z
    .string()
    .refine((val) => Types.ObjectId.isValid(val), "Invalid notification ID"),
});

function normalizeEmptyBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null) {
    req.body = {};
  }
  next();
}

function currentUserId(req: AuthenticatedRequest): string {
  return (req.user as { _id: string })._id;
}

/* ------------------------------------------------------------------ */
/* GET /api/v1/notifications — authenticated user's notifications     */
/* ------------------------------------------------------------------ */

router.get(
  "/",
  validate({ query: notificationListQuerySchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const query = req.validatedQuery as z.infer<typeof notificationListQuerySchema>;
    const notifications = await listNotifications({
      userId: currentUserId(req),
      limit: query.limit,
    });

    res.json(
      success(notifications, "Notifications loaded", {
        page: query.page,
        limit: query.limit,
        count: notifications.length,
      }),
    );
  }),
);

/* ------------------------------------------------------------------ */
/* GET /api/v1/notifications/unread-count                             */
/* ------------------------------------------------------------------ */

router.get(
  "/unread-count",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const unreadCount = await countUnreadNotifications(currentUserId(req));

    res.json(
      success({ unreadCount }, "Unread notification count loaded"),
    );
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/notifications/read-all — must be before /:id         */
/* ------------------------------------------------------------------ */

router.patch(
  "/read-all",
  normalizeEmptyBody,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const updated = await markAllNotificationsRead(currentUserId(req));

    res.json(
      success({ markedRead: updated }, "All notifications marked as read"),
    );
  }),
);

/* ------------------------------------------------------------------ */
/* PATCH /api/v1/notifications/:notificationId/read                   */
/* ------------------------------------------------------------------ */

router.patch(
  "/:notificationId/read",
  validate({ params: notificationIdParamsSchema }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { notificationId } = req.validatedParams as z.infer<
      typeof notificationIdParamsSchema
    >;

    const marked = await markNotificationRead({
      userId: currentUserId(req),
      notificationId,
    });

    if (!marked) {
      throw new NotFoundError("Notification", notificationId);
    }

    res.json(
      success({ notificationId, isRead: true }, "Notification marked as read"),
    );
  }),
);

export default router;
