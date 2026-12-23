/**
 * Admin category management (`/api/v1/admin/categories`).
 *
 * Full CRUD over the existing `categories` collection with:
 *   - server-side search, sorting and pagination
 *   - per-category listing counts computed by aggregation (never on the client)
 *   - slug generation/validation with unique name and slug enforcement
 *   - reference-safe deletion: a category that is referenced by listings or by
 *     child categories is never deleted and never silently reassigned
 */

import { Types } from "mongoose";
import { Category, type CategoryDocument } from "../models/category.ts";
import { Listing } from "../models/listing.ts";
import { ConflictError, NotFoundError, ValidationError } from "../shared/http/errors.ts";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type AdminCategorySort = "name_asc" | "name_desc" | "newest" | "oldest";

export interface AdminCategoryDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  image: string | null;
  isActive: boolean;
  /** Listings referencing this category (any status). */
  listingCount: number;
  /** Direct child categories referencing this category via `parentId`. */
  childCategoryCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminCategoryCounts {
  total: number;
  /** Categories that can be deleted right now. */
  deletable: number;
  /** Categories referenced by at least one listing or child category. */
  inUse: number;
  active: number;
  inactive: number;
}

export interface AdminCategoriesPage {
  data: AdminCategoryDto[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    counts: AdminCategoryCounts;
  };
}

export interface CreateAdminCategoryInput {
  name: string;
  description?: string;
  slug?: string;
  image?: string | null;
  isActive?: boolean;
}

export interface UpdateAdminCategoryInput {
  name?: string;
  description?: string;
  slug?: string;
  image?: string | null;
  isActive?: boolean;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

/**
 * Generates a URL-safe slug: lowercase, alphanumerics and single dashes.
 * Names that contain no Latin alphanumerics (e.g. Bengali-only names) produce
 * an empty slug, so callers must supply one explicitly in that case.
 */
export function slugifyCategoryName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Validates an explicit slug (or a generated one) and normalizes it. */
function normalizeSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    throw new ValidationError(
      "Slug may only contain lowercase letters, numbers and single dashes (e.g. home-living)",
    );
  }
  if (slug.length < 2 || slug.length > 80) {
    throw new ValidationError("Slug must be between 2 and 80 characters");
  }
  return slug;
}

function toDto(
  doc: CategoryDocument,
  listingCount: number,
  childCategoryCount: number,
): AdminCategoryDto {
  return {
    id: String(doc._id),
    name: doc.name,
    slug: doc.slug,
    description: doc.description ?? null,
    image: doc.image ?? null,
    // Legacy documents without the field are active.
    isActive: doc.isActive !== false,
    listingCount,
    childCategoryCount,
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

/**
 * Resolves duplicate-name/slug conflicts into a stable, user-facing error.
 * Checks are case-insensitive (the unique indexes are exact-match only, so a
 * "Electronics" vs "electronics" pair would otherwise slip through), and the
 * unique indexes still protect against exact concurrent races via E11000.
 */
async function assertNoDuplicate(
  input: { name?: string; slug?: string },
  excludeId?: string,
): Promise<void> {
  const conditions: Array<Record<string, unknown>> = [];
  if (input.name !== undefined) {
    conditions.push({ name: new RegExp(`^${escapeRegex(input.name.trim())}$`, "i") });
  }
  if (input.slug !== undefined) {
    conditions.push({ slug: input.slug.trim().toLowerCase() });
  }
  if (conditions.length === 0) return;

  const filter: Record<string, unknown> =
    conditions.length === 1
      ? (conditions[0] ?? {})
      : { $or: conditions };
  if (excludeId) filter._id = { $ne: new Types.ObjectId(excludeId) };

  const clash = await Category.findOne(filter).select("name slug").lean();
  if (!clash) return;

  if (input.slug !== undefined && clash.slug === input.slug.trim().toLowerCase()) {
    throw new ConflictError(`The slug "${clash.slug}" is already used by another category`);
  }
  throw new ConflictError(`A category named "${clash.name}" already exists`);
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

export async function listAdminCategories(options: {
  search?: string;
  sort?: AdminCategorySort;
  page: number;
  limit: number;
}): Promise<AdminCategoriesPage> {
  const filter: Record<string, unknown> = {};
  if (options.search && options.search.trim().length > 0) {
    const safePattern = new RegExp(escapeRegex(options.search.trim()), "i");
    filter.$or = [{ name: safePattern }, { slug: safePattern }];
  }

  const sort: Record<string, 1 | -1> =
    options.sort === "name_asc"
      ? { name: 1, _id: 1 }
      : options.sort === "name_desc"
        ? { name: -1, _id: -1 }
        : options.sort === "oldest"
          ? { createdAt: 1, _id: 1 }
          : { createdAt: -1, _id: -1 };

  const skip = (options.page - 1) * options.limit;

  const [docs, total, listingGroups, childGroups, allCategories] =
    await Promise.all([
      Category.find(filter).sort(sort).skip(skip).limit(options.limit).lean(),
      Category.countDocuments(filter),
      Listing.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $group: { _id: "$categoryId", count: { $sum: 1 } } },
      ]),
      Category.aggregate<{ _id: Types.ObjectId | null; count: number }>([
        { $match: { parentId: { $type: "objectId" } } },
        { $group: { _id: "$parentId", count: { $sum: 1 } } },
      ]),
      Category.find({}).select("_id isActive").lean<Array<{ _id: Types.ObjectId; isActive?: boolean }>>(),
    ]);

  const listingCountByCategory = new Map(
    listingGroups.map((row) => [String(row._id), row.count]),
  );
  const childCountByCategory = new Map(
    childGroups.filter((row) => row._id).map((row) => [String(row._id), row.count]),
  );

  const totalAll = allCategories.length;
  const activeCount = allCategories.filter((category) => category.isActive !== false).length;
  const inUseIds = new Set<string>();
  for (const category of allCategories) {
    const id = String(category._id);
    if ((listingCountByCategory.get(id) ?? 0) > 0) inUseIds.add(id);
    if ((childCountByCategory.get(id) ?? 0) > 0) inUseIds.add(id);
  }

  const data = docs.map((doc) =>
    toDto(
      doc,
      listingCountByCategory.get(String(doc._id)) ?? 0,
      childCountByCategory.get(String(doc._id)) ?? 0,
    ),
  );

  const totalPages = Math.ceil(total / options.limit);

  return {
    data,
    meta: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages,
      hasNext: options.page < totalPages,
      counts: {
        total: total,
        deletable: Math.max(0, totalAll - inUseIds.size),
        inUse: inUseIds.size,
        active: activeCount,
        inactive: Math.max(0, totalAll - activeCount),
      },
    },
  };
}

/* ------------------------------------------------------------------ */
/* Mutations                                                           */
/* ------------------------------------------------------------------ */

export async function createAdminCategory(
  input: CreateAdminCategoryInput,
): Promise<AdminCategoryDto> {
  const name = input.name.trim();
  const slug = input.slug !== undefined ? normalizeSlug(input.slug) : slugifyCategoryName(name);

  if (!slug) {
    throw new ValidationError(
      "Could not generate a slug from this name. Provide a slug explicitly.",
    );
  }

  await assertNoDuplicate({ name, slug });

  try {
    const created = await Category.create({
      name,
      slug,
      ...(input.description !== undefined ? { description: input.description.trim() } : {}),
      ...(input.image !== undefined ? { image: input.image } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    });
    return toDto(created, 0, 0);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000
    ) {
      throw new ConflictError("A category with this name or slug already exists");
    }
    throw error;
  }
}

export async function updateAdminCategory(
  categoryId: string,
  input: UpdateAdminCategoryInput,
): Promise<AdminCategoryDto> {
  const existing = await Category.findById(categoryId);
  if (!existing) throw new NotFoundError("Category");

  const name = input.name?.trim();
  const slug = input.slug !== undefined ? normalizeSlug(input.slug) : undefined;

  if (name !== undefined || slug !== undefined) {
    await assertNoDuplicate(
      { ...(name !== undefined ? { name } : {}), ...(slug !== undefined ? { slug } : {}) },
      categoryId,
    );
  }

  if (name !== undefined) existing.name = name;
  if (slug !== undefined) existing.slug = slug;
  if (input.description !== undefined) existing.description = input.description.trim();
  if (input.image !== undefined) existing.image = input.image;
  if (input.isActive !== undefined) existing.isActive = input.isActive;

  try {
    const updated = await existing.save();
    const [listingCount, childCount] = await Promise.all([
      Listing.countDocuments({ categoryId: updated._id }),
      Category.countDocuments({ parentId: updated._id }),
    ]);
    return toDto(updated, listingCount, childCount);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === 11000
    ) {
      throw new ConflictError("A category with this name or slug already exists");
    }
    throw error;
  }
}

/**
 * Deletes a category only when it is completely unreferenced. Listings and
 * child categories are never reassigned or cascade-deleted - the caller gets a
 * 409 with the exact reference counts instead.
 */
export async function deleteAdminCategory(categoryId: string): Promise<{ id: string }> {
  const existing = await Category.findById(categoryId).select("_id name").lean();
  if (!existing) throw new NotFoundError("Category");

  const [listingCount, childCount] = await Promise.all([
    Listing.countDocuments({ categoryId: existing._id }),
    Category.countDocuments({ parentId: existing._id }),
  ]);

  if (listingCount > 0 || childCount > 0) {
    const reasons: string[] = [];
    if (listingCount > 0) {
      reasons.push(
        `${listingCount} ${listingCount === 1 ? "listing references" : "listings reference"} it`,
      );
    }
    if (childCount > 0) {
      reasons.push(
        `${childCount} child ${childCount === 1 ? "category references" : "categories reference"} it`,
      );
    }
    throw new ConflictError(
      `"${existing.name}" cannot be deleted because ${reasons.join(" and ")}.`,
    );
  }

  await Category.deleteOne({ _id: existing._id });
  return { id: String(existing._id) };
}
