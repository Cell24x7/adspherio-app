/**
 * Auto ads (plan 19): the default spaces (made once, on verification, approval or the
 * migration), the super admin's setup API (read by every admin and the owner, changed by the
 * super admin only, audited), the publisher's unit list without them, and `GET /ad/v1/auto`.
 */
import { randomUUID } from 'node:crypto';

import { AccountStatus, Role, autoAdsInfoSchema } from '@adspherio/shared';
import mongoose, { trusted } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { autoAds as autoAdsMigration } from '@/migrations/20261226-001-auto-ads';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { ensureDefaultAutoSlots } from '@/modules/autoAds/autoAds.service';
import { refreshSnapshot, resetSnapshotForTests } from '@/modules/serving/snapshot';
import { approveSite } from '@/modules/sites/adminSites.service';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';

import { createPublisherSite } from './helpers/serving';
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
  resetSnapshotForTests();
});

async function admin(superAdmin: boolean) {
  const user = await createUser({
    email: `admin-${randomUUID()}@example.com`,
    role: Role.Admin,
    status: AccountStatus.Active,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP', // gitleaks:allow
    isSuperAdmin: superAdmin,
  });
  return (await startSession(user, ctx)).accessToken;
}

async function world() {
  const [owner, staff] = await Promise.all([admin(true), admin(false)]);
  const { publisher, site, unit } = await createPublisherSite();
  const publisherToken = (await startSession(publisher, ctx)).accessToken;
  return { owner, staff, publisher, publisherToken, site, unit };
}

const autoUrl = (siteId: unknown) => `/api/v1/admin/sites/${String(siteId)}/auto-ads`;

describe('default auto spaces', () => {
  it('are made once for a website, with the site script, and never for an app', async () => {
    const { staff, site } = await world();
    const first = await request(app).get(autoUrl(site._id)).set(bearer(staff));
    expect(first.status).toBe(200);
    const info = autoAdsInfoSchema.parse(first.body.data);
    expect(info.enabled).toBe(true);
    expect(info.slots.map((slot) => slot.position)).toEqual([
      'in_content',
      'end_of_content',
      'anchor_bottom',
    ]);
    expect(info.slots[0]).toMatchObject({ paragraph: 2, sizes: ['300x250', '336x280'] });
    expect(info.siteScript).toContain(`data-site="${site.publicId}"`);
    await request(app).get(autoUrl(site._id)).set(bearer(staff));
    expect(await ensureDefaultAutoSlots(site._id)).toBe(0);
    expect(
      await AdUnitModel.countDocuments({ siteId: site._id, auto: trusted({ $exists: true }) }),
    ).toBe(3);

    const appSite = await SiteModel.create({
      publisherId: site.publisherId,
      kind: 'app',
      name: 'An app',
      primaryCategory: 'news',
      language: 'en',
      status: 'approved',
      publicId: 'appsite12345',
      app: {
        platform: 'android',
        storeId: 'com.example.app',
        storeUrl: 'https://play.google.com/store/apps/details?id=com.example.app',
      },
      verification: { token: randomUUID() },
    });
    expect(await ensureDefaultAutoSlots(appSite._id)).toBe(0);
  });

  it('are made when a website is approved', async () => {
    const { site } = await world();
    await SiteModel.updateOne(
      { _id: site._id },
      { $set: { status: 'pending_approval', 'verification.verifiedAt': new Date() } },
    );
    await approveSite(site._id.toString(), ctx);
    expect(
      await AdUnitModel.countDocuments({ siteId: site._id, auto: trusted({ $exists: true }) }),
    ).toBe(3);
  });

  it('are not made for a website that is not verified yet', async () => {
    const { site } = await world();
    await SiteModel.updateOne({ _id: site._id }, { $set: { status: 'pending_verification' } });
    expect(await ensureDefaultAutoSlots(site._id)).toBe(0);
  });

  it('are made by the migration for websites already verified', async () => {
    const { site } = await world();
    const db = mongoose.connection.db!;
    await autoAdsMigration.up({ db, client: mongoose.connection.getClient() } as never);
    await autoAdsMigration.up({ db, client: mongoose.connection.getClient() } as never);
    expect(
      await AdUnitModel.countDocuments({ siteId: site._id, auto: trusted({ $exists: true }) }),
    ).toBe(3);
  });
});

describe('the super admin sets the spaces', () => {
  it('updates, adds and removes spaces and turns auto ads off, audited', async () => {
    const { owner, site } = await world();
    const info = autoAdsInfoSchema.parse(
      (await request(app).get(autoUrl(site._id)).set(bearer(owner))).body.data,
    );
    const [inContent, endOfContent] = info.slots;
    const saved = await request(app)
      .put(autoUrl(site._id))
      .set(bearer(owner))
      .send({
        enabled: true,
        slots: [
          {
            id: inContent!.id,
            name: 'Inside',
            position: 'in_content',
            paragraph: 4,
            sizes: ['300x250'],
          },
          {
            id: endOfContent!.id,
            name: 'End',
            position: 'end_of_content',
            sizes: ['728x90'],
            active: false,
          },
          {
            name: 'Before comments',
            position: 'before_selector',
            selector: '#comments',
            sizes: ['300x250'],
          },
        ],
      });
    expect(saved.status).toBe(200);
    const after = autoAdsInfoSchema.parse(saved.body.data);
    expect(after.slots).toHaveLength(3);
    expect(after.slots[0]).toMatchObject({ id: inContent!.id, paragraph: 4, sizes: ['300x250'] });
    expect(after.slots[1]).toMatchObject({ active: false });
    expect(after.slots[2]).toMatchObject({ position: 'before_selector', selector: '#comments' });
    const anchor = info.slots[2]!;
    expect((await AdUnitModel.findById(anchor.id).lean())?.status).toBe('archived');
    expect(await AuditLogModel.countDocuments({ action: 'site.auto_ads' })).toBe(1);

    const off = await request(app)
      .put(autoUrl(site._id))
      .set(bearer(owner))
      .send({ enabled: false, slots: after.slots.map(({ publicId: _p, ...slot }) => slot) });
    expect(off.status).toBe(200);
    expect(off.body.data.enabled).toBe(false);
  });

  it('refuses wrong setups', async () => {
    const { owner, site, unit } = await world();
    const put = (slots: unknown[]) =>
      request(app).put(autoUrl(site._id)).set(bearer(owner)).send({ enabled: true, slots });
    expect((await put([{ name: 'X', position: 'in_content', sizes: ['300x250'] }])).status).toBe(
      400,
    );
    expect(
      (
        await put([
          { name: 'A', position: 'anchor_bottom', sizes: ['320x50'] },
          { name: 'B', position: 'anchor_bottom', sizes: ['320x50'] },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await put([
          { name: 'X', position: 'after_selector', selector: '<script>', sizes: ['300x250'] },
        ])
      ).status,
    ).toBe(400);
    // A unit the publisher placed by hand is not an auto space.
    expect(
      (
        await put([
          { id: unit._id.toString(), name: 'X', position: 'end_of_content', sizes: ['300x250'] },
        ])
      ).status,
    ).toBe(400);
  });

  it('only the super admin can change them', async () => {
    const { staff, publisherToken, site } = await world();
    const body = { enabled: false, slots: [] };
    expect((await request(app).put(autoUrl(site._id)).set(bearer(staff)).send(body)).status).toBe(
      403,
    );
    expect(
      (await request(app).put(autoUrl(site._id)).set(bearer(publisherToken)).send(body)).status,
    ).toBe(403);
    expect((await request(app).get(autoUrl(site._id)).set(bearer(publisherToken))).status).toBe(
      403,
    );
  });
});

describe('the publisher', () => {
  it('reads the spaces of their own website only, and their unit list leaves them out', async () => {
    const { publisherToken, site, unit } = await world();
    const own = await request(app)
      .get(`/api/v1/publisher/sites/${site._id.toString()}/auto-ads`)
      .set(bearer(publisherToken));
    expect(own.status).toBe(200);
    expect(own.body.data.slots).toHaveLength(3);
    const units = await request(app)
      .get(`/api/v1/publisher/sites/${site._id.toString()}/units`)
      .set(bearer(publisherToken));
    expect(units.body.data.map((item: { id: string }) => item.id)).toEqual([unit._id.toString()]);
    const autoUnit = await AdUnitModel.findOne({
      siteId: site._id,
      auto: trusted({ $exists: true }),
    });
    expect(
      (
        await request(app)
          .patch(`/api/v1/publisher/units/${autoUnit!._id.toString()}/status`)
          .set(bearer(publisherToken))
          .send({ status: 'archived' })
      ).status,
    ).toBe(404);

    const other = await createPublisherSite();
    expect(
      (
        await request(app)
          .get(`/api/v1/publisher/sites/${other.site._id.toString()}/auto-ads`)
          .set(bearer(publisherToken))
      ).status,
    ).toBe(404);
  });
});

describe('GET /ad/v1/auto', () => {
  it('sends the active spaces of the website, nothing when off or unknown', async () => {
    const { owner, site } = await world();
    await request(app).get(autoUrl(site._id)).set(bearer(owner));
    await refreshSnapshot();
    const answer = await request(app).get(`/ad/v1/auto?s=${site.publicId}`);
    expect(answer.status).toBe(200);
    expect(answer.headers['cache-control']).toBe('public, max-age=60');
    expect(answer.body.slots).toHaveLength(3);
    expect(answer.body.slots[0]).toMatchObject({ p: 'in_content', n: 2 });
    expect(answer.body.slots[2]).toEqual({ u: expect.any(String), p: 'anchor_bottom' });

    expect((await request(app).get('/ad/v1/auto?s=unknown12345')).body).toEqual({ slots: [] });
    expect((await request(app).get('/ad/v1/auto?s=<x>')).status).toBe(400);

    await SiteModel.updateOne({ _id: site._id }, { $set: { 'autoAds.disabled': true } });
    await refreshSnapshot();
    expect((await request(app).get(`/ad/v1/auto?s=${site.publicId}`)).body).toEqual({
      slots: [],
    });
  });
});
