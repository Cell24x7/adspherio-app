/**
 * Platform settings (ADM-05, plan 04 M9/M10). Reads go through a short cache; a save checks the
 * version the editor started from, writes the new values and a history row in one transaction,
 * and clears the cache.
 */
import {
  PRIVACY_VERSION,
  SETTINGS_SCHEMAS,
  TERMS_VERSION,
  type PublicConfig,
  type SettingKey,
  type SettingsGroup,
} from '@adspherio/shared';
import mongoose from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';

import { SettingModel } from './setting.model';
import { SettingHistoryModel } from './settingHistory.model';

export type SettingValues<K extends SettingKey> = z.output<(typeof SETTINGS_SCHEMAS)[K]>;

const CACHE_MS = 30_000;
const cache = new Map<SettingKey, { at: number; values: unknown }>();

/** Clears the in-process cache (after a save; tests). */
export function clearSettingsCache(): void {
  cache.clear();
}

/**
 * The current values of a group, validated and with defaults for fields added later. A group
 * that was never saved returns the defaults.
 */
export async function getSettings<K extends SettingKey>(key: K): Promise<SettingValues<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.values as SettingValues<K>;
  const row = await SettingModel.findById(key).lean();
  const values = SETTINGS_SCHEMAS[key].parse(row?.values ?? {}) as SettingValues<K>;
  cache.set(key, { at: Date.now(), values });
  return values;
}

export async function getSettingsGroup<K extends SettingKey>(key: K): Promise<SettingsGroup<K>> {
  const row = await SettingModel.findById(key)
    .populate<{ updatedBy: { _id: mongoose.Types.ObjectId; name: string } | null }>(
      'updatedBy',
      'name',
    )
    .lean();
  return {
    key,
    values: SETTINGS_SCHEMAS[key].parse(row?.values ?? {}) as SettingValues<K>,
    version: row?.version ?? 1,
    updatedAt: (row as { updatedAt?: Date } | null)?.updatedAt?.toISOString() ?? null,
    updatedBy: row?.updatedBy
      ? { id: row.updatedBy._id.toString(), name: row.updatedBy.name }
      : null,
  };
}

/**
 * AI spend limits only the super admin may raise (plan 16 security fixes L7): the monthly budget
 * and one account's share of it. Lowering them, and system jobs and scripts, are not limited.
 */
const SUPER_ADMIN_RAISES = ['aiMonthlyBudgetUsdCents', 'aiAccountMonthlyShareBps'] as const;

function assertMayRaise(
  before: unknown,
  after: unknown,
  ctx: RequestContext,
  note: string | undefined,
): void {
  if (ctx.actorRole === 'system') return;
  const old = SETTINGS_SCHEMAS.business.parse(before ?? {});
  const next = after as SettingValues<'business'>;
  const socialSwitched = old.socialAdsEnabled !== next.socialAdsEnabled;
  // Plan 17 security fixes L1: switching social ads needs a reason, kept in the audit log.
  if (socialSwitched && !note?.trim())
    throw badRequest('Write why you are switching Instagram, Facebook and Google ads', [
      { path: 'note', message: 'Write a reason for switching social ads on or off' },
    ]);
  if (ctx.isSuperAdmin) return;
  // Plan 17 security fixes L1: Instagram, Facebook and Google ads are switched by the super admin.
  if (socialSwitched)
    throw forbidden(
      'Only the super admin can switch Instagram, Facebook and Google ads on or off.',
    );
  if (SUPER_ADMIN_RAISES.some((field) => next[field] > old[field]))
    throw forbidden(
      'Only the super admin can raise the AI monthly budget or the share one account may use.',
    );
}

/** Saves a whole group. 409 when someone saved a newer version meanwhile. */
export async function updateSettings<K extends SettingKey>(
  key: K,
  input: { version: number; values: unknown; note?: string | undefined },
  ctx: RequestContext,
): Promise<SettingsGroup<K>> {
  const values = SETTINGS_SCHEMAS[key].parse(input.values);
  let before: unknown;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const current = await SettingModel.findById(key).session(session).lean();
      const currentVersion = current?.version ?? 1;
      if (currentVersion !== input.version) {
        throw conflict(
          'Someone else changed these settings. Reload the page to see their changes.',
        );
      }
      before = current?.values ?? null;
      if (key === 'business') assertMayRaise(before, values, ctx, input.note);
      const next = currentVersion + 1;
      await SettingModel.updateOne(
        { _id: key },
        { $set: { values, version: next, ...(ctx.actorId ? { updatedBy: ctx.actorId } : {}) } },
        { upsert: true, session },
      );
      await SettingHistoryModel.create(
        [
          {
            key,
            version: next,
            before,
            after: values,
            ...(ctx.actorId ? { changedBy: ctx.actorId } : {}),
            ...(input.note ? { note: input.note } : {}),
          },
        ],
        { session },
      );
    });
  } finally {
    await session.endSession();
  }
  clearSettingsCache();
  await audit(ctx, {
    action: 'settings.update',
    targetType: 'settings',
    before: { [key]: before },
    after: { [key]: values },
    ...(input.note ? { note: input.note } : {}),
  });
  if (key === 'business') {
    // Plan 17 security fixes H2: switched off → every running social campaign is paused first.
    const wasOn = SETTINGS_SCHEMAS.business.parse(before ?? {}).socialAdsEnabled;
    const isOn = (values as SettingValues<'business'>).socialAdsEnabled;
    if (wasOn && !isOn) {
      const { onSocialSettingChanged } = await import('@/modules/social/social.switchoff');
      await onSocialSettingChanged(wasOn, isOn, ctx);
    }
  }
  return getSettingsGroup(key);
}

export async function settingsHistory(key: SettingKey, limit = 50) {
  const rows = await SettingHistoryModel.find({ key })
    .sort({ version: -1 })
    .limit(limit)
    .populate<{ changedBy: { name: string; email: string } | null }>('changedBy', 'name email')
    .lean();
  return rows.map((row) => ({
    version: row.version,
    before: (row.before as unknown) ?? null,
    after: row.after as unknown,
    note: row.note ?? null,
    changedBy: row.changedBy ? { name: row.changedBy.name, email: row.changedBy.email } : null,
    createdAt: (row as unknown as { createdAt: Date }).createdAt.toISOString(),
  }));
}

/** Support contact: settings first, then the server env (plan 04, M10). */
export async function supportContact(): Promise<{ email: string; phone: string }> {
  const company = await getSettings('company');
  return {
    email: company.supportEmail ?? env.SUPPORT_EMAIL,
    phone: company.supportPhone ?? env.SUPPORT_PHONE,
  };
}

export async function publicConfig(): Promise<PublicConfig> {
  const [support, business] = await Promise.all([supportContact(), getSettings('business')]);
  return {
    supportEmail: support.email,
    supportPhone: support.phone,
    termsVersion: TERMS_VERSION,
    privacyVersion: PRIVACY_VERSION,
    minTopupPaise: business.minTopupPaise,
    gstRateBps: business.gstRateBps,
    nativeAdsEnabled: business.nativeAdsEnabled,
    instreamVideoEnabled: business.instreamVideoEnabled,
    appsEnabled: business.appsEnabled,
  };
}

export function assertSettingKey(key: string): asserts key is SettingKey {
  if (!Object.hasOwn(SETTINGS_SCHEMAS, key)) throw notFound('Unknown settings group');
}
