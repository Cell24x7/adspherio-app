/** Ad and site categories (ADM-06, plan 05 P11). */
import type { CategoryInfo } from '@adspherio/shared';
import { Types } from 'mongoose';

import { conflict, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { audit } from '@/modules/audit/audit.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { SiteModel } from '@/modules/sites/site.model';

import { CategoryModel, type Category } from './category.model';

const toInfo = (row: Category): CategoryInfo => ({
  id: row._id.toString(),
  slug: row.slug,
  name: row.name,
  sensitive: row.sensitive,
  active: row.active,
  sortOrder: row.sortOrder,
});

/** "Real Estate & Homes" → "real-estate-homes". */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export async function listCategories(
  options: { includeInactive?: boolean } = {},
): Promise<CategoryInfo[]> {
  const rows = await CategoryModel.find(options.includeInactive ? {} : { active: true })
    .sort({ sortOrder: 1, name: 1 })
    .lean<Category[]>();
  return rows.map(toInfo);
}

export async function createCategory(
  input: { name: string; sensitive: boolean; sortOrder?: number | undefined },
  ctx: RequestContext,
): Promise<CategoryInfo> {
  const slug = slugify(input.name);
  if (slug.length < 2) throw conflict('Choose a longer name');
  if (await CategoryModel.exists({ slug }))
    throw conflict('A category with this name already exists');
  const last = await CategoryModel.findOne().sort({ sortOrder: -1 }).select('sortOrder').lean();
  const row = await CategoryModel.create({
    slug,
    name: input.name,
    sensitive: input.sensitive,
    active: true,
    sortOrder: input.sortOrder ?? (last?.sortOrder ?? 0) + 10,
  });
  await audit(ctx, {
    action: 'category.create',
    targetType: 'category',
    targetId: row._id,
    after: { slug, name: row.name, sensitive: row.sensitive },
  });
  return toInfo(row.toObject());
}

async function load(id: string): Promise<Category> {
  if (!Types.ObjectId.isValid(id)) throw notFound('Category not found');
  const row = await CategoryModel.findById(id).lean<Category>();
  if (!row) throw notFound('Category not found');
  return row;
}

/** Name, sensitive flag, order and on/off. The slug never changes (sites and ads store it). */
export async function updateCategory(
  id: string,
  input: Partial<{ name: string; sensitive: boolean; active: boolean; sortOrder: number }>,
  ctx: RequestContext,
): Promise<CategoryInfo> {
  const before = await load(id);
  await CategoryModel.updateOne({ _id: before._id }, { $set: input });
  const after = await load(id);
  await audit(ctx, {
    action: 'category.update',
    targetType: 'category',
    targetId: before._id,
    before: toInfo(before),
    after: toInfo(after),
  });
  return toInfo(after);
}

/** Where a category is used (a used category can only be turned off). */
export async function categoryUsage(slug: string): Promise<number> {
  const counts = await Promise.all([
    SiteModel.countDocuments({
      $or: [
        { primaryCategory: slug },
        { secondaryCategory: slug },
        { 'categoryRules.blocked': slug },
        { 'categoryRules.allowedSensitive': slug },
      ],
    }),
    AdModel.countDocuments({ categorySlug: slug }),
    CampaignModel.countDocuments({ 'placement.categorySlugs': slug }),
    AdvertiserProfileModel.countDocuments({ industry: slug }),
  ]);
  return counts.reduce((sum, count) => sum + count, 0);
}

export async function deleteCategory(id: string, ctx: RequestContext): Promise<void> {
  const row = await load(id);
  const used = await categoryUsage(row.slug);
  if (used > 0)
    throw conflict(
      `This category is used in ${used} place${used === 1 ? '' : 's'}. Turn it off instead.`,
    );
  await CategoryModel.deleteOne({ _id: row._id });
  await audit(ctx, {
    action: 'category.delete',
    targetType: 'category',
    targetId: row._id,
    before: toInfo(row),
  });
}
