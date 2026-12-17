/**
 * Plan 17 S2 with the environment switch off (the default; this file runs in the main project):
 * the setting alone never turns Instagram, Facebook and Google ads on.
 */
import { randomUUID } from 'node:crypto';

import { Role } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env, parseEnv } from '@/config/env';
import { startSession } from '@/modules/auth/auth.service';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { moveCampaign } from '@/modules/campaigns/campaign.service';
import { SettingModel } from '@/modules/settings/setting.model';
import { clearSettingsCache } from '@/modules/settings/settings.service';
import { runSocialJob } from '@/modules/social/social.jobs';
import { socialReconcileChecks } from '@/modules/social/social.reconcile';

import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  // The setting is on: only the environment switch is off.
  await SettingModel.create({ _id: 'business', values: { socialAdsEnabled: true }, version: 1 });
  clearSettingsCache();
});

describe('plan 17 S2: SOCIAL_ADS_ENABLED off', () => {
  it('is off by default', () => {
    expect(env.SOCIAL_ADS_ENABLED).toBe(false);
    expect(env.SOCIAL_PROVIDER_MODE).toBe('fake');
  });

  it('hides the advertiser routes and the admin set-up, but shows admins why', async () => {
    const adv = await createUser({ email: `adv-${randomUUID()}@example.com` });
    const token = (await startSession(adv, ctx)).accessToken;
    expect(
      (await request(app).get('/api/v1/advertiser/social/status').set(bearer(token))).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/v1/advertiser/social/campaigns')
          .set(bearer(token))
          .send({ channel: 'meta' })
      ).status,
    ).toBe(404);

    const admin = await createUser({
      email: `admin-${randomUUID()}@example.com`,
      role: Role.Admin,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    });
    const adminToken = (await startSession(admin, ctx)).accessToken;
    const status = await request(app).get('/api/v1/admin/social/status').set(bearer(adminToken));
    expect(status.body.data).toMatchObject({
      envEnabled: false,
      settingEnabled: true,
      active: false,
    });
    for (const path of ['/connections', '/health', '/accounts'])
      expect(
        (await request(app).get(`/api/v1/admin/social${path}`).set(bearer(adminToken))).status,
      ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/v1/admin/social/connections/meta/start')
          .set(bearer(adminToken))
      ).status,
    ).toBe(404);
  });

  it('runs no job, adds no reconciliation check and pushes nothing', async () => {
    expect(await runSocialJob('sync')).toEqual({ skipped: true });
    expect(await runSocialJob('spend')).toEqual({ skipped: true });
    expect(await runSocialJob('tokens')).toEqual({ skipped: true });
    expect(await socialReconcileChecks('2026-12-15')).toEqual([]);
    const campaign = await CampaignModel.create({
      advertiserId: (await createUser())._id,
      name: 'Meta campaign',
      format: 'banner',
      pricingModel: 'cpm',
      channel: 'meta',
      social: {
        meta: {
          objective: 'traffic',
          placements: ['instagram_feed'],
          ageMin: 18,
          ageMax: 65,
          primaryText: 'Hi',
          headline: 'Hi',
          callToAction: 'learn_more',
        },
      },
      status: 'pending_review',
    });
    expect(await moveCampaign(campaign, 'active', ctx)).toBe(true);
    const after = await CampaignModel.findById(campaign._id).lean();
    // Nothing reaches the channel while the switch is off, but the change is remembered and sent
    // once it is on again (security fixes H1, H2).
    expect(after!.social!.externalIds).toBeUndefined();
    expect(after!.social!.pendingPush).toBe(true);
  });
});

describe('plan 17 env checks', () => {
  const valid = {
    API_PUBLIC_URL: 'https://api.example.com',
    WEB_APP_URL: 'https://app.example.com',
    CORS_ORIGINS: 'https://app.example.com',
    MONGODB_URI: 'mongodb://localhost:27017/x',
    REDIS_URL: 'redis://localhost:6379',
    S3_ENDPOINT: 'https://s3.example.com',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret', // gitleaks:allow (fake test value)
    S3_BUCKET_PUBLIC: 'pub',
    S3_BUCKET_PRIVATE: 'priv',
    PUBLIC_ASSETS_URL: 'https://cdn.example.com',
    EMAIL_FROM: 'Adspherio <no-reply@example.com>',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    SUPPORT_EMAIL: 'support@example.com',
    SUPPORT_PHONE: '+91 00000 00000',
    DATA_ENCRYPTION_KEY: 'a'.repeat(40), // gitleaks:allow (fake test value)
    JWT_ACCESS_SECRET: 'b'.repeat(40), // gitleaks:allow (fake test value)
    AD_TOKEN_SECRET: 'c'.repeat(40), // gitleaks:allow (fake test value)
    APP_ENV: 'test',
  };

  it('defaults the switch off and the provider to fake; credentials are optional', () => {
    const result = parseEnv(valid);
    expect(result.ok && result.env.SOCIAL_ADS_ENABLED).toBe(false);
    expect(result.ok && result.env.SOCIAL_PROVIDER_MODE).toBe('fake');
    expect(
      parseEnv({ ...valid, SOCIAL_ADS_ENABLED: 'true', SOCIAL_PROVIDER_MODE: 'live' }).ok,
    ).toBe(true);
    expect(parseEnv({ ...valid, SOCIAL_PROVIDER_MODE: 'other' }).ok).toBe(false);
    expect(parseEnv({ ...valid, GOOGLE_ADS_LOGIN_CUSTOMER_ID: '123-456-7890' }).ok).toBe(false);
    expect(parseEnv({ ...valid, GOOGLE_ADS_LOGIN_CUSTOMER_ID: '1234567890' }).ok).toBe(true);
  });

  it('never runs the fake channel in production', () => {
    const production = parseEnv({ ...valid, APP_ENV: 'production', SOCIAL_ADS_ENABLED: 'true' });
    expect(production.ok).toBe(false);
    if (!production.ok) expect(production.problems.join()).toContain('SOCIAL_PROVIDER_MODE');
  });
});
