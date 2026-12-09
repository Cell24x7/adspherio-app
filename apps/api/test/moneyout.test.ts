/** Plan 10 batch 1: refunds, earnings stages, KYC, payouts, statements and the finance centre. */
import { EarningStage, KycStatus, LedgerEntryType, Role, istMonthKey } from '@adspherio/shared';
import mongoose from 'mongoose';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { closeRedis } from '@/lib/redis';
import { closeStorage, deleteObject, putObject } from '@/lib/storage';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { startSession } from '@/modules/auth/auth.service';
import { CreditNoteModel } from '@/modules/billing/creditNote.model';
import {
  publisherBalances,
  finaliseEarnings,
  applyEarningsHold,
} from '@/modules/earnings/earnings.service';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { lookupIfsc, maskUpi } from '@/modules/kyc/kyc.service';
import { KycModel } from '@/modules/kyc/kyc.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { setGatewayForTests, testGateway } from '@/modules/payments/gateway';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { completeTestPayment, createTopup } from '@/modules/payments/payments.service';
import { createMonthlyPayouts } from '@/modules/payouts/payout.service';
import { PayoutModel } from '@/modules/payouts/payout.model';
import { monthlyStatementPdf, payoutStatementPdf } from '@/modules/payouts/statements';
import { onGatewayRefund } from '@/modules/refunds/refund.service';
import { RefundModel } from '@/modules/refunds/refund.model';
import { SettingModel } from '@/modules/settings/setting.model';
import {
  clearSettingsCache,
  getSettingsGroup,
  updateSettings,
} from '@/modules/settings/settings.service';
import { rememberUploadOwner } from '@/modules/uploads/uploads.owners';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';
import { DEMO_COMPANY } from '@/seeds/demo';

import { isReachable, warnSkipped } from './helpers/services';
import { createUser, resetTestDb, startTestDb, stopTestDb, testApp } from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const redisUp = await isReachable(env.REDIS_URL, 6379);
const s3Up = await isReachable(env.S3_ENDPOINT, 9000);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);
if (!s3Up) warnSkipped('S3 storage', env.S3_ENDPOINT);

const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const stored: string[] = [];

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  if (s3Up)
    await Promise.all(stored.map((key) => deleteObject('private', key).catch(() => undefined)));
  closeStorage();
  if (redisUp) await closeRedis();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  await SettingModel.create({ _id: 'company', values: DEMO_COMPANY, version: 2 });
  clearSettingsCache();
  setGatewayForTests(undefined);
});

async function admin() {
  const user = await createUser({
    email: 'admin@example.com',
    role: Role.Admin,
    twoFactorSecret: 'JBSWY3DPEHPK3PXP',
  });
  return { user, token: (await startSession(user, ctx)).accessToken };
}

/** An advertiser who topped up ₹2,500 through the test gateway (invoice included). */
async function toppedUp(amountPaise = 2_50_000) {
  const user = await createUser({
    email: `adv-${new mongoose.Types.ObjectId().toString()}@example.com`,
  });
  await AdvertiserProfileModel.create({
    userId: user._id,
    businessName: 'Bengaluru Bakes',
    contactPerson: 'Asha',
    phone: '+919876543210',
    address: { line1: '12 Brigade Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
    industry: 'food',
  });
  const checkout = await createTopup(user._id.toString(), amountPaise, ctx);
  await completeTestPayment(user._id.toString(), checkout.orderId, 'success', ctx);
  return { user, token: (await startSession(user, ctx)).accessToken };
}

describe.skipIf(!redisUp)('refunds (WAL-06)', () => {
  it('holds the amount, refuses a second request and more than the refundable balance', async () => {
    const { user, token } = await toppedUp();
    const tooMuch = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 3_00_000, reason: 'Closing our account for now' });
    expect(tooMuch.status).toBe(400);
    const res = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 1_00_000, reason: 'Closing our account for now' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'requested', amountPaise: 1_00_000 });
    expect(await WalletModel.findOne({ advertiserId: user._id }).lean()).toMatchObject({
      paidPaise: 2_50_000,
      heldPaise: 1_00_000,
    });
    const again = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 10_000, reason: 'Another one please' });
    expect(again.status).toBe(409);
  });

  it('a rejected refund releases the hold', async () => {
    const { user, token } = await toppedUp();
    const { token: adminToken } = await admin();
    const created = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 50_000, reason: 'Not needed any more' });
    const res = await request(app)
      .post(`/api/v1/admin/refunds/${created.body.data.id as string}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'Credit was used for a running campaign' });
    expect(res.body.data).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Credit was used for a running campaign',
    });
    expect((await WalletModel.findOne({ advertiserId: user._id }).lean())?.heldPaise).toBe(0);
    expect(await NotificationModel.countDocuments({ type: 'money.refund_rejected' })).toBe(1);
  });

  it('a Razorpay refund (test gateway) completes with ledger entries and a credit note', async () => {
    const { user, token } = await toppedUp();
    const { token: adminToken } = await admin();
    const refundCalls: number[] = [];
    setGatewayForTests({
      ...testGateway,
      refund: (paymentId, amountPaise) => {
        refundCalls.push(amountPaise);
        return testGateway.refund(paymentId, amountPaise, {});
      },
    });
    const created = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 1_00_000, reason: 'Closing our account for now' });
    const res = await request(app)
      .post(`/api/v1/admin/refunds/${created.body.data.id as string}/approve`)
      .set(bearer(adminToken))
      .send({ method: 'razorpay' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'completed', method: 'razorpay' });
    expect(res.body.data.creditNotes).toHaveLength(1);
    // Credit ₹1,000 + 18% IGST (Karnataka buyer, other-state seller) = ₹1,180 back to the payer.
    expect(refundCalls).toEqual([1_18_000]);
    expect(await WalletModel.findOne({ advertiserId: user._id }).lean()).toMatchObject({
      paidPaise: 1_50_000,
      heldPaise: 0,
    });
    const types = (await LedgerEntryModel.find({ advertiserId: user._id }).lean())
      .map((row) => row.type)
      .sort();
    expect(types).toEqual(
      [
        LedgerEntryType.RefundDebit,
        LedgerEntryType.RefundHold,
        LedgerEntryType.RefundHoldRelease,
        LedgerEntryType.TopupCredit,
      ].sort(),
    );
    expect(await CreditNoteModel.findOne({ advertiserId: user._id }).lean()).toMatchObject({
      taxablePaise: 1_00_000,
    });
    expect(await PaymentOrderModel.findOne({ advertiserId: user._id }).lean()).toMatchObject({
      refundedPaise: 1_00_000,
      status: 'partially_refunded',
    });
  });

  it('a pending Razorpay refund completes on the webhook; a manual one with a UTR', async () => {
    const { user, token } = await toppedUp();
    const { token: adminToken } = await admin();
    setGatewayForTests({
      ...testGateway,
      refund: (paymentId, amountPaise) =>
        Promise.resolve({ id: 'rfnd_pending1', paymentId, amountPaise, status: 'pending' }),
    });
    const created = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 20_000, reason: 'Small refund please' });
    const approved = await request(app)
      .post(`/api/v1/admin/refunds/${created.body.data.id as string}/approve`)
      .set(bearer(adminToken))
      .send({ method: 'razorpay' });
    expect(approved.body.data.status).toBe('processing');
    await onGatewayRefund('rfnd_pending1', 'processed', ctx);
    expect((await RefundModel.findById(created.body.data.id).lean())?.status).toBe('completed');

    setGatewayForTests(undefined);
    const manual = await request(app)
      .post('/api/v1/advertiser/refunds')
      .set(bearer(token))
      .send({ amountPaise: 30_000, reason: 'Bank refund please' });
    const id = manual.body.data.id as string;
    await request(app)
      .post(`/api/v1/admin/refunds/${id}/approve`)
      .set(bearer(adminToken))
      .send({ method: 'manual_bank' });
    const done = await request(app)
      .post(`/api/v1/admin/refunds/${id}/complete`)
      .set(bearer(adminToken))
      .send({ reference: 'UTR123456789' });
    expect(done.body.data).toMatchObject({ status: 'completed', manualReference: 'UTR123456789' });
    expect((await WalletModel.findOne({ advertiserId: user._id }).lean())?.paidPaise).toBe(
      2_50_000 - 50_000,
    );
    expect(await AuditLogModel.countDocuments({ action: /^refund\./ })).toBeGreaterThanOrEqual(6);
  });
});

// --- Publisher side ---

async function publisher(email = 'pub@example.com') {
  const user = await createUser({ email, role: Role.Publisher });
  await PublisherProfileModel.create({
    userId: user._id,
    publisherType: 'business',
    displayName: 'News Example',
    phone: '+919876543211',
    address: { line1: '1 MG Road', city: 'Bengaluru', stateCode: 'KA', pincode: '560001' },
  });
  return { user, token: (await startSession(user, ctx)).accessToken };
}

async function earnings(
  publisherId: mongoose.Types.ObjectId,
  month: string,
  perDayMicros: number,
  days = 3,
) {
  const siteId = new mongoose.Types.ObjectId();
  await PublisherEarningModel.insertMany(
    Array.from({ length: days }, (_, index) => ({
      publisherId,
      siteId,
      date: `${month}-${String(index + 1).padStart(2, '0')}`,
      month,
      grossRevenueMicros: perDayMicros * 2,
      commissionBps: 3_000,
      estimatedEarningMicros: perDayMicros,
      invalidDeductionMicros: index === 0 ? 5_000 : 0,
    })),
  );
}

async function approvedKyc(userId: mongoose.Types.ObjectId) {
  const { encryptField } = await import('@/lib/crypto');
  await KycModel.create({
    userId,
    status: KycStatus.Approved,
    pan: {
      numberEnc: encryptField('ABCDE1234F'),
      last4: '234F',
      hash: `h-${userId.toString()}`,
      name: 'Ravi Kumar',
    },
    bank: {
      accountNumberEnc: encryptField('123456789012'),
      accountLast4: '9012',
      ifsc: 'HDFC0001234',
      holderName: 'Ravi Kumar',
      bankName: 'HDFC Bank',
    },
    preferredMethod: 'bank_transfer',
  });
}

describe('earnings stages (PAY-01)', () => {
  it('finalises a month after the hold period, holds held publishers, and releases them', async () => {
    const a = await publisher('a@example.com');
    const b = await publisher('b@example.com');
    await PublisherProfileModel.updateOne(
      { userId: b.user._id },
      { $set: { earningsHold: { reason: 'Review', at: new Date(), by: b.user._id } } },
    );
    await earnings(a.user._id, '2026-10', 1_234_567);
    await earnings(b.user._id, '2026-10', 1_000_000);
    await earnings(a.user._id, '2026-11', 1_000_000);
    // 3 Nov: October has ended but its 7 hold days have not passed (default earningsHoldDays).
    expect(await finaliseEarnings(new Date('2026-11-03T12:00:00+05:30'))).toBe(0);
    expect(await finaliseEarnings(new Date('2026-11-20T12:00:00+05:30'))).toBe(6);
    const rows = await PublisherEarningModel.find({ month: '2026-10' }).sort({ date: 1 }).lean();
    const ofA = rows.filter((row) => row.publisherId.equals(a.user._id));
    expect(ofA.map((row) => row.stage)).toEqual(['available', 'available', 'available']);
    expect(ofA.map((row) => row.finalEarningPaise)).toEqual([122, 123, 123]);
    expect(
      rows
        .filter((row) => row.publisherId.equals(b.user._id))
        .every((row) => row.stage === EarningStage.OnHold),
    ).toBe(true);
    expect((await PublisherEarningModel.findOne({ month: '2026-11' }).lean())?.stage).toBe(
      'estimated',
    );

    const balances = await publisherBalances(a.user._id.toString());
    expect(balances).toMatchObject({ availablePaise: 368, pendingPaise: 299, onHoldPaise: 0 });
    expect(await applyEarningsHold(b.user._id, false)).toBe(3);
    expect((await publisherBalances(b.user._id.toString())).availablePaise).toBe(299);
  });
});

describe.skipIf(!redisUp || !s3Up)('KYC (PAY-02, PAY-03)', () => {
  async function uploaded(userId: string, name: string) {
    const key = `kyc/2026/12/${new mongoose.Types.ObjectId().toString()}-${name}.png`;
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#2251cc' },
    })
      .png()
      .toBuffer();
    await putObject('private', key, png, 'image/png');
    await rememberUploadOwner(key, userId, true);
    stored.push(key);
    return key;
  }

  it('submits KYC, masks numbers, reviews it and sends changed bank details back to review', async () => {
    const { user, token } = await publisher();
    const { token: adminToken } = await admin();
    const id = user._id.toString();
    const body = {
      panNumber: 'abcde1234f',
      panName: 'Ravi Kumar',
      bank: {
        holderName: 'Ravi Kumar',
        accountNumber: '123456789012',
        accountNumberAgain: '123456789012',
        ifsc: 'hdfc0001234',
      },
      upiId: 'ravi.k@okicici',
      preferredMethod: 'bank_transfer',
      documents: [
        { type: 'pan_card', fileKey: await uploaded(id, 'pan') },
        { type: 'cancelled_cheque', fileKey: await uploaded(id, 'cheque') },
      ],
    };
    const mismatch = await request(app)
      .put('/api/v1/publisher/kyc')
      .set(bearer(token))
      .send({ ...body, bank: { ...body.bank, accountNumberAgain: '1' } });
    expect(mismatch.status).toBe(400);
    const foreign = await request(app)
      .put('/api/v1/publisher/kyc')
      .set(bearer(token))
      .send({ ...body, documents: [{ type: 'pan_card', fileKey: 'kyc/2026/12/not-mine.png' }] });
    expect(foreign.status).toBe(400);

    const res = await request(app).put('/api/v1/publisher/kyc').set(bearer(token)).send(body);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'pending_review',
      pan: { last4: '234F', name: 'Ravi Kumar' },
      bank: { accountLast4: '9012', ifsc: 'HDFC0001234' },
      upi: { masked: 'ra****@okicici' },
    });
    const raw = await KycModel.findOne({ userId: user._id }).lean();
    expect(JSON.stringify(raw)).not.toContain('123456789012');
    expect(JSON.stringify(raw)).not.toContain('ABCDE1234F');

    const doc = await request(app)
      .get(`/api/v1/admin/kyc/${id}/documents/pan_card`)
      .set(bearer(adminToken));
    expect(doc.body.data.url).toContain('kyc/');
    const approved = await request(app)
      .post(`/api/v1/admin/kyc/${id}/approve`)
      .set(bearer(adminToken));
    expect(approved.body.data.status).toBe('approved');
    expect(
      (await AuditLogModel.find({ action: /^kyc\./ }).lean()).map((row) => row.action).sort(),
    ).toEqual(['kyc.approve', 'kyc.submit', 'kyc.view_document']);

    const method = await request(app)
      .patch('/api/v1/publisher/kyc/method')
      .set(bearer(token))
      .send({ preferredMethod: 'upi' });
    expect(method.body.data.preferredMethod).toBe('upi');
    const changed = await request(app)
      .put('/api/v1/publisher/kyc')
      .set(bearer(token))
      .send({
        ...body,
        bank: { ...body.bank, accountNumber: '999988887777', accountNumberAgain: '999988887777' },
        documents: [],
      });
    expect(changed.body.data).toMatchObject({
      status: 'pending_review',
      bank: { accountLast4: '7777' },
    });
  });

  it('masks UPI IDs', () => {
    expect(maskUpi('ravi.k@okicici')).toBe('ra****@okicici');
    expect(maskUpi('ab@ybl')).toBe('ab**@ybl');
  });

  it('looks up an IFSC', async () => {
    const fake = vi.fn(() =>
      Promise.resolve(Response.json({ BANK: 'HDFC Bank', BRANCH: 'MG Road', CITY: 'Bengaluru' })),
    );
    expect(await lookupIfsc('HDFC0009999', fake as unknown as typeof fetch)).toEqual({
      ifsc: 'HDFC0009999',
      bank: 'HDFC Bank',
      branch: 'MG Road',
      city: 'Bengaluru',
    });
    const missing = vi.fn(() => Promise.resolve(new Response('Not Found', { status: 404 })));
    await expect(lookupIfsc('XXXX0000000', missing as unknown as typeof fetch)).rejects.toThrow(
      /No bank branch/,
    );
  });
});

describe('payouts (PAY-04, PAY-05)', () => {
  async function ready() {
    const pub = await publisher();
    await approvedKyc(pub.user._id);
    await earnings(pub.user._id, '2026-10', 400_000_000); // ₹400 a day
    await finaliseEarnings(new Date('2026-11-20T12:00:00+05:30'));
    const group = await getSettingsGroup('business');
    await updateSettings(
      'business',
      { version: group.version, values: { ...group.values, tdsBps: 100 } },
      ctx,
    );
    return pub;
  }

  it('creates payouts over the threshold with TDS, and carries smaller balances forward', async () => {
    const pub = await ready();
    const small = await publisher('small@example.com');
    await approvedKyc(small.user._id);
    await earnings(small.user._id, '2026-10', 10_000_000, 1); // ₹10, below ₹1,000
    const noKyc = await publisher('nokyc@example.com');
    await earnings(noKyc.user._id, '2026-10', 500_000_000);
    await finaliseEarnings(new Date('2026-11-20T12:00:00+05:30'));

    const batch = await createMonthlyPayouts('2026-12');
    expect(batch).toMatchObject({ month: '2026-12', payoutCount: 1, tdsNotSet: false });
    const payout = await PayoutModel.findOne({ publisherId: pub.user._id }).lean();
    // ₹400 − 5 micros-paise rounding… 3 days: 39,999 + 40,000 + 40,000 paise.
    expect(payout).toMatchObject({
      grossPaise: 1_19_999,
      tdsPaise: 1_199,
      netPaise: 1_18_800,
      method: 'bank_transfer',
      destination: { masked: 'HDFC Bank ••••9012' },
    });
    expect(await PayoutModel.countDocuments()).toBe(1);
    expect(await PublisherEarningModel.countDocuments({ payoutId: payout!._id })).toBe(3);
    // Running it again changes nothing.
    expect((await createMonthlyPayouts('2026-12')).payoutCount).toBe(1);
  });

  it('approves, exports the bank file, marks paid; a failed payout returns the money', async () => {
    const pub = await ready();
    const { token: adminToken } = await admin();
    await createMonthlyPayouts('2026-12');
    const list = await request(app)
      .get('/api/v1/admin/payouts?month=2026-12')
      .set(bearer(adminToken));
    const id = list.body.data[0].id as string;
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/payouts/${id}/paid`)
          .set(bearer(adminToken))
          .send({ utr: 'UTR00001' })
      ).status,
    ).toBe(409);
    await request(app).post(`/api/v1/admin/payouts/${id}/approve`).set(bearer(adminToken));
    const file = await request(app)
      .post('/api/v1/admin/payouts/batches/2026-12/bank-file')
      .set(bearer(adminToken));
    expect(file.status).toBe(200);
    expect(file.text).toContain('123456789012');
    expect(file.text).toContain('HDFC0001234');
    expect((await PayoutModel.findById(id).lean())?.status).toBe('processing');

    const paid = await request(app)
      .post(`/api/v1/admin/payouts/${id}/paid`)
      .set(bearer(adminToken))
      .send({ utr: 'HDFCN52026120001' });
    expect(paid.body.data).toMatchObject({
      status: 'paid',
      utr: 'HDFCN52026120001',
      periods: ['2026-10'],
    });
    expect(await PublisherEarningModel.countDocuments({ stage: 'paid' })).toBe(3);
    expect(await NotificationModel.countDocuments({ type: 'payouts.paid' })).toBe(1);
    expect((await publisherBalances(pub.user._id.toString())).paidPaise).toBe(1_19_999);

    const pdf = await payoutStatementPdf(id, pub.user._id.toString());
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    const monthly = await monthlyStatementPdf(pub.user._id.toString(), '2026-10');
    expect(monthly.body.subarray(0, 5).toString()).toBe('%PDF-');
    const tds = await request(app)
      .get('/api/v1/publisher/payouts/tds/2026-27')
      .set(bearer(pub.token));
    expect(tds.text).toContain('Total,FY 2026-27,1199.99,11.99,1188.00');

    // A second payout that fails: its earnings are available again.
    await earnings(pub.user._id, '2026-11', 400_000_000);
    await finaliseEarnings(new Date('2026-12-20T12:00:00+05:30'));
    await createMonthlyPayouts('2027-01');
    const next = await PayoutModel.findOne({ month: '2027-01' }).lean();
    await request(app)
      .post(`/api/v1/admin/payouts/${next!._id.toString()}/approve`)
      .set(bearer(adminToken));
    const failed = await request(app)
      .post(`/api/v1/admin/payouts/${next!._id.toString()}/failed`)
      .set(bearer(adminToken))
      .send({ reason: 'Account closed at the bank' });
    expect(failed.body.data.status).toBe('failed');
    expect((await publisherBalances(pub.user._id.toString())).availablePaise).toBe(1_19_999);
    expect(await NotificationModel.countDocuments({ type: 'payouts.failed' })).toBe(1);
  });

  it('publishers see only their own payouts and statements', async () => {
    const pub = await ready();
    await createMonthlyPayouts('2026-12');
    const other = await publisher('other@example.com');
    const mine = await request(app).get('/api/v1/publisher/payouts').set(bearer(pub.token));
    expect(mine.body.data).toHaveLength(1);
    const theirs = await request(app).get('/api/v1/publisher/payouts').set(bearer(other.token));
    expect(theirs.body.data).toHaveLength(0);
    const stolen = await request(app)
      .get(`/api/v1/publisher/payouts/${mine.body.data[0].id as string}/statement`)
      .set(bearer(other.token));
    expect(stolen.status).toBe(404);
    const balances = await request(app)
      .get('/api/v1/publisher/payouts/balances')
      .set(bearer(pub.token));
    expect(balances.body.data).toMatchObject({
      inPayoutPaise: 1_19_999,
      kycStatus: 'approved',
      thresholdPaise: 1_00_000,
    });
    expect(istMonthKey(new Date())).toMatch(/^\d{4}-\d{2}$/);
  });
});

describe.skipIf(!redisUp)('finance centre (ADM-07)', () => {
  it('lists payments and the ledger, exports CSV, and is for admins only', async () => {
    const { token } = await toppedUp();
    const { token: adminToken } = await admin();
    const payments = await request(app)
      .get('/api/v1/admin/finance/payments')
      .set(bearer(adminToken));
    expect(payments.body.data[0]).toMatchObject({
      status: 'captured',
      creditPaise: 2_50_000,
      advertiser: { businessName: 'Bengaluru Bakes' },
    });
    const csv = await request(app)
      .get('/api/v1/admin/finance/payments?format=csv')
      .set(bearer(adminToken));
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Bengaluru Bakes');
    const ledger = await request(app)
      .get('/api/v1/admin/finance/ledger?type=topup_credit')
      .set(bearer(adminToken));
    expect(ledger.body.data[0]).toMatchObject({ type: 'topup_credit', amountPaise: 2_50_000 });
    expect(
      (await request(app).get('/api/v1/admin/finance/reconciliations').set(bearer(adminToken)))
        .status,
    ).toBe(200);
    expect(await AuditLogModel.countDocuments({ action: 'finance.export' })).toBe(1);
    expect(
      (await request(app).get('/api/v1/admin/finance/payments').set(bearer(token))).status,
    ).toBe(403);
  });
});
