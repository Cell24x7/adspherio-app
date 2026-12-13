import { Role } from '@adspherio/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { startSession } from '@/modules/auth/auth.service';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { getSettings, getSettingsGroup, updateSettings } from '@/modules/settings/settings.service';
import { SettingHistoryModel } from '@/modules/settings/settingHistory.model';

import {
  createUser,
  loginAs,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
let adminToken = '';

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  const admin = await createUser({
    email: 'admin@example.com',
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP',
  });
  adminToken = (await startSession(admin, ctx)).accessToken;
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('platform settings (ADM-05)', () => {
  it('returns every group with defaults, saves with a version check and keeps history', async () => {
    const all = await request(app).get('/api/v1/admin/settings').set(bearer(adminToken));
    expect(all.body.data.map((group: { key: string }) => group.key)).toEqual([
      'business',
      'company',
      'fraud',
    ]);
    const business = all.body.data[0];
    expect(business).toMatchObject({
      version: 1,
      values: { commissionBps: 3000, gstRateBps: 1800, minTopupPaise: 50_000, tdsBps: null },
    });

    const saved = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(adminToken))
      .send({
        version: 1,
        values: { ...business.values, commissionBps: 2500, tdsBps: 100 },
        note: 'New commission',
      });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      version: 2,
      values: { commissionBps: 2500, tdsBps: 100 },
      updatedBy: { id: expect.any(String) },
    });
    expect((await getSettings('business')).commissionBps).toBe(2500);

    const stale = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(adminToken))
      .send({ version: 1, values: business.values });
    expect(stale.status).toBe(409);

    const history = await request(app)
      .get('/api/v1/admin/settings/business/history')
      .set(bearer(adminToken));
    expect(history.body.data[0]).toMatchObject({
      version: 2,
      note: 'New commission',
      after: { commissionBps: 2500 },
      changedBy: { email: 'admin@example.com' },
    });
    expect(await SettingHistoryModel.countDocuments({ key: 'business' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'settings.update' })).toBe(1);
  });

  it('validates values: limits, GSTIN against the state, prefixes', async () => {
    const bad = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(adminToken))
      .send({ version: 1, values: { commissionBps: 12_000 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0].path).toBe('commissionBps');
    // The conversion value cap stays at most ₹1 crore (review L4).
    const cap = await request(app)
      .put('/api/v1/admin/settings/business')
      .set(bearer(adminToken))
      .send({ version: 1, values: { conversionMaxValuePaise: 1_00_00_000_01 } });
    expect(cap.status).toBe(400);
    expect(cap.body.error.details[0].path).toBe('conversionMaxValuePaise');
    const company = await request(app)
      .put('/api/v1/admin/settings/company')
      .set(bearer(adminToken))
      .send({
        version: 1,
        values: {
          stateCode: 'KA',
          gstin: '27AAACA1234A1ZK',
          address: { line1: '1 Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
        },
      });
    expect(company.status).toBe(400);
    expect(company.body.error.details[0].path).toBe('gstin');
    const prefix = await request(app)
      .put('/api/v1/admin/settings/company')
      .set(bearer(adminToken))
      .send({ version: 1, values: { invoicePrefix: 'ads/x' } });
    expect(prefix.status).toBe(400);
  });

  it('only admins can read or change settings; the public config shows the support contact', async () => {
    await createUser({ email: 'adv@example.com' });
    const { accessToken } = await loginAs(app, 'adv@example.com');
    expect((await request(app).get('/api/v1/admin/settings').set(bearer(accessToken))).status).toBe(
      403,
    );

    const before = await request(app).get('/api/v1/public/config');
    expect(before.body.data).toMatchObject({
      supportEmail: 'support@adspherio.com',
      termsVersion: '2026-12-01',
      minTopupPaise: 50_000,
      gstRateBps: 1800,
    });
    await request(app)
      .put('/api/v1/admin/settings/company')
      .set(bearer(adminToken))
      .send({
        version: 1,
        values: { supportEmail: 'help@adspherio.com', supportPhone: '+91 98765 43210' },
      });
    const after = await request(app).get('/api/v1/public/config');
    expect(after.body.data).toMatchObject({
      supportEmail: 'help@adspherio.com',
      supportPhone: '+91 98765 43210',
    });
    // The native and in-stream switches (plan 14 S7), for the publisher's unit dialog.
    expect(after.body.data).toMatchObject({ nativeAdsEnabled: true, instreamVideoEnabled: true });
    const business = await getSettingsGroup('business');
    await updateSettings(
      'business',
      {
        version: business.version,
        values: { ...business.values, nativeAdsEnabled: false, instreamVideoEnabled: false },
      },
      ctx,
    );
    const off = await request(app).get('/api/v1/public/config');
    expect(off.body.data).toMatchObject({ nativeAdsEnabled: false, instreamVideoEnabled: false });
  });
});
