/**
 * The two switches of plan 17 S2: `SOCIAL_ADS_ENABLED` in the environment AND the business
 * setting `socialAdsEnabled`. Both on: advertisers can use social campaigns and the jobs run.
 * Otherwise advertisers' social routes answer 404 and every social job does nothing.
 */
import type { RequestHandler } from 'express';

import { env } from '@/config/env';
import { notFound } from '@/lib/errors';
import { getSettings } from '@/modules/settings/settings.service';

/** The environment switch alone (cheap; checked before any database read). */
export const socialEnvEnabled = (): boolean => env.SOCIAL_ADS_ENABLED;

export async function socialActive(): Promise<boolean> {
  if (!env.SOCIAL_ADS_ENABLED) return false;
  return (await getSettings('business')).socialAdsEnabled;
}

/** Route guard: 404 unless both switches are on, so the feature is invisible while off. */
export const requireSocialActive: RequestHandler = (_req, _res, next) => {
  socialActive().then(
    (active) => next(active ? undefined : notFound()),
    (error: unknown) => next(error),
  );
};

/** Route guard for the admin set-up: only the environment switch (S2: admins set up first). */
export const requireSocialEnv: RequestHandler = (_req, _res, next) => {
  next(env.SOCIAL_ADS_ENABLED ? undefined : notFound());
};
