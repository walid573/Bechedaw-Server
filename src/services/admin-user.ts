import { Types, type ClientSession } from "mongoose";
import { getMongooseConnection } from "../config/mongoose.ts";
import {
  UserProfile,
  USER_ROLES,
  SELLER_STATUSES,
  type MarketplaceUser,
  type UserRole,
  type SellerStatus,
} from "../models/user.ts";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../shared/http/errors.ts";

export interface AdminUserDto {
  id: string;
  name: string;
  email: string;
  image: string | null;
  phone: string;
  city: string;
  role: UserRole;
  sellerStatus: SellerStatus;
  isBanned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUsersCounts {
  total: number;
  buyers: number;
  sellers: number;
  admins: number;
}

export interface AdminUsersPage {
  data: AdminUserDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: AdminUsersCounts;
  };
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

/** Explicit allowlisted admin DTO — never exposes authUserId, wishlist, or notifications. */
function toAdminUserDto(doc: MarketplaceUser): AdminUserDto {
  return {
    id: String(doc._id),
    name: doc.name,
    email: doc.email,
    image: doc.image ?? null,
    phone: doc.phone ?? "",
    city: doc.city ?? "",
    role: doc.role,
    sellerStatus: doc.sellerStatus,
    isBanned: Boolean(doc.isBanned),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

export async function listAdminUsers(options: {
  search?: string;
  role?: UserRole;
  sellerStatus?: SellerStatus;
  isBanned?: boolean;
  sort?: "newest" | "oldest";
  page: number;
  limit: number;
}): Promise<AdminUsersPage> {
  const filter: Record<string, unknown> = {};

  if (options.role && USER_ROLES.includes(options.role)) {
    filter.role = options.role;
  }
  if (options.sellerStatus && SELLER_STATUSES.includes(options.sellerStatus)) {
    filter.sellerStatus = options.sellerStatus;
  }
  if (typeof options.isBanned === "boolean") {
    filter.isBanned = options.isBanned;
  }
  if (options.search && options.search.trim().length > 0) {
    const safePattern = new RegExp(escapeRegex(options.search.trim()), "i");
    filter.$or = [{ name: safePattern }, { email: safePattern }];
  }

  const sortOrder = options.sort === "oldest" ? 1 : -1;
  const skip = (options.page - 1) * options.limit;

  const [total, docs, roleGroups] = await Promise.all([
    UserProfile.countDocuments(filter),
    UserProfile.find(filter)
      .select("_id name email image phone city role sellerStatus isBanned createdAt updatedAt")
      .sort({ createdAt: sortOrder, _id: sortOrder })
      .skip(skip)
      .limit(options.limit)
      .lean<MarketplaceUser[]>(),
    UserProfile.aggregate<{ _id: UserRole; count: number }>([
      { $group: { _id: "$role", count: { $sum: 1 } } },
    ]),
  ]);

  let buyers = 0;
  let sellers = 0;
  let admins = 0;
  for (const g of roleGroups) {
    if (g._id === "user") buyers = g.count;
    else if (g._id === "seller") sellers = g.count;
    else if (g._id === "admin") admins = g.count;
  }
  const totalAll = buyers + sellers + admins;

  const totalPages = Math.ceil(total / options.limit);

  return {
    data: docs.map(toAdminUserDto),
    meta: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages,
      hasNext: options.page < totalPages,
      counts: {
        total: totalAll,
        buyers,
        sellers,
        admins,
      },
    },
  };
}

export async function getAdminUserById(userId: string): Promise<AdminUserDto> {
  const doc = await UserProfile.findById(userId)
    .select("_id name email image phone city role sellerStatus isBanned createdAt updatedAt")
    .lean<MarketplaceUser | null>();

  if (!doc) {
    throw new NotFoundError("User");
  }

  return toAdminUserDto(doc);
}

export async function setAdminUserBanStatus(options: {
  targetUserId: string;
  adminUserId: string;
  isBanned: boolean;
}): Promise<AdminUserDto> {
  if (options.targetUserId === options.adminUserId) {
    throw new ForbiddenError("You cannot change the ban status of your own account");
  }

  const target = await UserProfile.findById(options.targetUserId)
    .select("_id role isBanned")
    .lean<Pick<MarketplaceUser, "_id" | "role" | "isBanned"> | null>();

  if (!target) {
    throw new NotFoundError("User");
  }

  if (target.role === "admin") {
    throw new ForbiddenError("Administrator accounts cannot be banned");
  }

  const updated = await UserProfile.findOneAndUpdate(
    { _id: new Types.ObjectId(options.targetUserId), role: { $ne: "admin" } },
    { $set: { isBanned: options.isBanned } },
    {
      returnDocument: "after",
      select: "_id name email image phone city role sellerStatus isBanned createdAt updatedAt",
    },
  ).lean<MarketplaceUser | null>();

  if (!updated) {
    throw new NotFoundError("User");
  }

  return toAdminUserDto(updated);
}

export async function updateAdminUserRole(options: {
  targetUserId: string;
  adminUserId: string;
  role: UserRole;
  reason?: string;
}): Promise<AdminUserDto> {
  if (options.targetUserId === options.adminUserId) {
    throw new ForbiddenError("You cannot change your own role");
  }

  const trimmedReason = options.reason?.trim() ?? "";

  async function apply(session?: ClientSession): Promise<AdminUserDto> {
    const target = await UserProfile.findById(options.targetUserId)
      .select("_id role sellerStatus")
      .session(session ?? null)
      .lean<Pick<MarketplaceUser, "_id" | "role" | "sellerStatus"> | null>();

    if (!target) {
      throw new NotFoundError("User");
    }

    if (options.role === "seller" && target.role !== "seller" && trimmedReason.length < 3) {
      throw new ValidationError(
        "A reason of at least 3 characters is required for manual seller promotion",
      );
    }

    if (target.role === "admin" && options.role !== "admin") {
      // Lock another admin document inside the transaction to prevent
      // snapshot-isolation write-skew when two admins demote each other concurrently.
      const otherAdmin = await UserProfile.findOneAndUpdate(
        { _id: { $ne: target._id }, role: "admin" },
        { $currentDate: { updatedAt: true } },
        { sort: { _id: 1 }, session: session ?? null, returnDocument: "after" },
      )
        .select("_id")
        .lean<{ _id: Types.ObjectId } | null>();

      if (!otherAdmin) {
        throw new ForbiddenError("Cannot demote the last administrator");
      }
    }

    const updateFields: { role: UserRole; sellerStatus?: SellerStatus } = {
      role: options.role,
    };
    if (options.role === "seller") {
      updateFields.sellerStatus = "approved";
    } else if (target.sellerStatus === "approved") {
      updateFields.sellerStatus = "none";
    }

    const updated = await UserProfile.findOneAndUpdate(
      { _id: new Types.ObjectId(options.targetUserId) },
      { $set: updateFields },
      {
        returnDocument: "after",
        session: session ?? null,
        select: "_id name email image phone city role sellerStatus isBanned createdAt updatedAt",
      },
    ).lean<MarketplaceUser | null>();

    if (!updated) {
      throw new NotFoundError("User");
    }

    return toAdminUserDto(updated);
  }

  const session = await getMongooseConnection().startSession();
  try {
    let result: AdminUserDto | undefined;
    await session.withTransaction(async () => {
      result = await apply(session);
    });
    if (!result) {
      throw new Error("Role update transaction completed without a result");
    }
    return result;
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === 112
    ) {
      throw new ConflictError("Concurrent administrator role update conflict; please retry");
    }
    throw err;
  } finally {
    await session.endSession();
  }
}
