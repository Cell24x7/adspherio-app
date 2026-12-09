import { createHmac } from 'node:crypto';

import { AccountStatus, Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { CounterModel } from '@/modules/billing/counter.model';
import { InvoiceModel } from '@/modules/billing/invoice.model';
import { createRazorpayGateway, setGatewayForTests } from '@/modules/payments/gateway';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { WebhookEventModel } from '@/modules/payments/webhookEvent.model';
import { SettingModel } from '@/modules/settings/setting.model';
import { clearSettingsCache } from '@/modules/settings/settings.service';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { ledgerSums } from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';
import { DEMO_COMPANY } from '@/seeds/demo';

import {
  createUser,
  loginAs,
  queuedBilling,
  resetTestDb,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const app = testApp();
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const KEYS = {
  keyId: 'rzp_test_abc123',
  keySecret: 'key-secret-0123456789', // gitleaks:allow (fake test value)
  webhookSecret: 'hook-secret-0123456789',
};

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await resetTestDb();
  await SettingModel.create({ _id: 'company', values: DEMO_COMPANY, version: 2 });
  clearSettingsCache();
});
afterEach(() => setGatewayForTests(undefined));

/** Active advertiser with a profile in `stateCode`, logged in. */
async function advertiser(stateCode = 'MH', gstin?: string) {
  const user = await createUser({
    email: `adv-${new mongoose.Types.ObjectId().toString()}@example.com`,
  });
  await AdvertiserProfileModel.create({
    userId: user._id,
    businessName: 'Shree Fashion House',
    contactPerson: 'Riya',
    phone: '+919876543210',
    address: {
      line1: '42 MG Road',
      city: stateCode === 'MH' ? 'Mumbai' : 'Bengaluru',
      stateCode,
      pincode: stateCode === 'MH' ? '400001' : '560001',
    },
    industry: 'fashion',
    ...(gstin ? { gstin } : {}),
  });
  const { accessToken } = await loginAs(app, user.email);
  return { user, token: accessToken };
}

describe('top-up quote and order (WAL-02)', () => {
  it('adds CGST+SGST in the same state and IGST in another, with min/max checks', async () => {
    const same = await advertiser('MH');
    const quote = await request(app)
      .post('/api/v1/advertiser/wallet/topups/quote')
      .set(bearer(same.token))
      .send({ creditPaise: 1_00_000 });
    expect(quote.body.data).toMatchObject({
      creditPaise: 1_00_000,
      cgstPaise: 9_000,
      sgstPaise: 9_000,
      igstPaise: 0,
      totalPaise: 1_18_000,
      type: 'intra',
    });
    const other = await advertiser('KA');
    const inter = await request(app)
      .post('/api/v1/advertiser/wallet/topups/quote')
      .set(bearer(other.token))
      .send({ creditPaise: 1_00_000 });
    expect(inter.body.data).toMatchObject({
      igstPaise: 18_000,
      cgstPaise: 0,
      totalPaise: 1_18_000,
      type: 'inter',
    });
    const low = await request(app)
      .post('/api/v1/advertiser/wallet/topups/quote')
      .set(bearer(same.token))
      .send({ creditPaise: 10_000 });
    expect(low.status).toBe(400);
    expect(low.body.error.message).toMatch(/minimum top-up is ₹500/);
  });

  it('refuses top-ups until the company invoice details are complete', async () => {
    await SettingModel.updateOne({ _id: 'company' }, { $set: { 'values.gstin': null } });
    clearSettingsCache();
    const { token } = await advertiser();
    const res = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 1_00_000 });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toMatch(/Payments are not open yet/);
  });

  it('only active advertisers can add funds', async () => {
    const pending = await createUser({
      email: 'pending@example.com',
      status: AccountStatus.PendingApproval,
    });
    const { accessToken } = await loginAs(app, pending.email);
    expect(
      (
        await request(app)
          .post('/api/v1/advertiser/wallet/topups')
          .set(bearer(accessToken))
          .send({ creditPaise: 1_00_000 })
      ).body.error.code,
    ).toBe('ACCOUNT_NOT_ACTIVE');
    const publisher = await createUser({ email: 'pub@example.com', role: Role.Publisher });
    const pubToken = (await loginAs(app, publisher.email)).accessToken;
    expect((await request(app).get('/api/v1/advertiser/wallet').set(bearer(pubToken))).status).toBe(
      403,
    );
  });
});

describe('test gateway: pay once, invoice, receipt (WAL-02, WAL-04)', () => {
  it('credits the wallet once, makes a gap-free invoice and queues its delivery', async () => {
    const { user, token } = await advertiser('MH', '27AAPFU0939F1ZV');
    const checkout = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 1_00_000 });
    expect(checkout.status).toBe(201);
    expect(checkout.body.data).toMatchObject({
      provider: 'test',
      keyId: null,
      amountPaise: 1_18_000,
      currency: 'INR',
    });
    const orderId = checkout.body.data.orderId as string;
    expect(orderId).toMatch(/^order_test_/);

    const paid = await request(app)
      .post(`/api/v1/advertiser/wallet/topups/${orderId}/test-complete`)
      .set(bearer(token))
      .send({ outcome: 'success' });
    expect(paid.body.data).toMatchObject({
      status: 'captured',
      creditPaise: 1_00_000,
      totalPaise: 1_18_000,
      invoiceNumber: expect.stringMatching(/^ADS\/\d{4}-\d{2}\/000001$/),
    });
    // A second "payment" for the same order changes nothing.
    await request(app)
      .post(`/api/v1/advertiser/wallet/topups/${orderId}/test-complete`)
      .set(bearer(token))
      .send({ outcome: 'success' });
    expect(await LedgerEntryModel.countDocuments({ advertiserId: user._id })).toBe(1);
    const wallet = await request(app).get('/api/v1/advertiser/wallet').set(bearer(token));
    expect(wallet.body.data).toMatchObject({
      availablePaise: 1_00_000,
      paidPaise: 1_00_000,
      refundablePaise: 1_00_000,
    });
    expect(await ledgerSums(user._id)).toMatchObject({ paidPaise: 1_00_000 });

    const invoice = await InvoiceModel.findOne({ advertiserId: user._id }).lean();
    expect(invoice).toMatchObject({
      taxablePaise: 1_00_000,
      cgstPaise: 9_000,
      sgstPaise: 9_000,
      igstPaise: 0,
      totalPaise: 1_18_000,
      placeOfSupply: '27',
      amountInWords: 'Rupees One Thousand One Hundred Eighty Only',
      seller: { name: DEMO_COMPANY.legalName, gstin: DEMO_COMPANY.gstin, gstStateCode: '27' },
      buyer: { name: 'Shree Fashion House', gstin: '27AAPFU0939F1ZV' },
    });
    expect(invoice!.lines[0]!.sacCode).toBe('998365');
    expect(queuedBilling).toEqual([{ documentId: invoice!._id.toString(), kind: 'invoice' }]);
    expect(await AuditLogModel.countDocuments({ action: 'wallet.topup' })).toBe(1);

    // Next top-up gets the next number.
    const second = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 50_000 });
    const secondPaid = await request(app)
      .post(`/api/v1/advertiser/wallet/topups/${second.body.data.orderId as string}/test-complete`)
      .set(bearer(token))
      .send({ outcome: 'success' });
    expect(secondPaid.body.data.invoiceNumber).toMatch(/\/000002$/);
    // A failed payment does not use a number.
    const third = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 50_000 });
    const failed = await request(app)
      .post(`/api/v1/advertiser/wallet/topups/${third.body.data.orderId as string}/test-complete`)
      .set(bearer(token))
      .send({ outcome: 'fail' });
    expect(failed.body.data).toMatchObject({ status: 'failed', invoiceNumber: null });
    expect((await CounterModel.findOne().lean())?.seq).toBe(2);
  });

  it('another advertiser cannot see or pay my order', async () => {
    const owner = await advertiser();
    const stranger = await advertiser();
    const checkout = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(owner.token))
      .send({ creditPaise: 1_00_000 });
    const orderId = checkout.body.data.orderId as string;
    expect(
      (
        await request(app)
          .get(`/api/v1/advertiser/wallet/topups/${orderId}`)
          .set(bearer(stranger.token))
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/v1/advertiser/wallet/topups/${orderId}/test-complete`)
          .set(bearer(stranger.token))
          .send({ outcome: 'success' })
      ).status,
    ).toBe(404);
  });
});

describe('Razorpay: checkout return and webhooks (WAL-02)', () => {
  function razorpayWithFakeApi(payment: { status: string; amount?: number }) {
    const calls: string[] = [];
    const fakeFetch = vi.fn((url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      if (url.endsWith('/orders')) {
        const body = JSON.parse(init.body as string) as { amount: number };
        return Promise.resolve(Response.json({ id: 'order_RZP123456', amount: body.amount }));
      }
      return Promise.resolve(
        Response.json({
          id: 'pay_RZP123456',
          order_id: 'order_RZP123456',
          status:
            payment.status === 'authorized' && url.endsWith('/capture')
              ? 'captured'
              : payment.status,
          amount: payment.amount ?? 1_18_000,
          method: 'upi',
        }),
      );
    });
    setGatewayForTests(
      createRazorpayGateway(KEYS, fakeFetch as unknown as typeof fetch, 'https://razorpay.test/v1'),
    );
    return calls;
  }
  const checkoutSignature = (orderId: string, paymentId: string) =>
    createHmac('sha256', KEYS.keySecret).update(`${orderId}|${paymentId}`).digest('hex');

  it('checks the signature, fetches the payment, captures an authorized one, credits once', async () => {
    const { user, token } = await advertiser();
    const calls = razorpayWithFakeApi({ status: 'authorized' });
    const checkout = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 1_00_000 });
    expect(checkout.body.data).toMatchObject({
      provider: 'razorpay',
      keyId: KEYS.keyId,
      orderId: 'order_RZP123456',
    });
    const bad = await request(app)
      .post('/api/v1/advertiser/wallet/topups/verify')
      .set(bearer(token))
      .send({
        razorpay_order_id: 'order_RZP123456',
        razorpay_payment_id: 'pay_RZP123456',
        razorpay_signature: 'a'.repeat(64),
      });
    expect(bad.status).toBe(400);
    const body = {
      razorpay_order_id: 'order_RZP123456',
      razorpay_payment_id: 'pay_RZP123456',
      razorpay_signature: checkoutSignature('order_RZP123456', 'pay_RZP123456'),
    };
    const ok = await request(app)
      .post('/api/v1/advertiser/wallet/topups/verify')
      .set(bearer(token))
      .send(body);
    expect(ok.body.data.status).toBe('captured');
    expect(calls).toEqual(
      expect.arrayContaining([
        'POST https://razorpay.test/v1/orders',
        'GET https://razorpay.test/v1/payments/pay_RZP123456',
        'POST https://razorpay.test/v1/payments/pay_RZP123456/capture',
      ]),
    );

    // The webhook for the same payment arrives too (twice): still one credit.
    const event = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_RZP123456',
            order_id: 'order_RZP123456',
            amount: 1_18_000,
            status: 'captured',
            method: 'upi',
          },
        },
      },
    });
    const signature = createHmac('sha256', KEYS.webhookSecret).update(event).digest('hex');
    for (let i = 0; i < 2; i++) {
      const hook = await request(app)
        .post('/api/v1/payments/webhooks/razorpay')
        .set({
          'Content-Type': 'application/json',
          'x-razorpay-signature': signature,
          'x-razorpay-event-id': 'evt_1',
        })
        .send(event);
      expect(hook.status).toBe(200);
    }
    expect(await WebhookEventModel.countDocuments()).toBe(1);
    expect(await LedgerEntryModel.countDocuments({ advertiserId: user._id })).toBe(1);
    expect((await WalletModel.findOne({ advertiserId: user._id }).lean())?.paidPaise).toBe(
      1_00_000,
    );
  });

  it('a webhook alone credits the wallet; a bad signature is refused', async () => {
    const { user, token } = await advertiser();
    razorpayWithFakeApi({ status: 'captured' });
    await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 1_00_000 });
    const event = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_RZP999',
            order_id: 'order_RZP123456',
            amount: 1_18_000,
            status: 'captured',
            method: 'card',
          },
        },
      },
    });
    const forged = await request(app)
      .post('/api/v1/payments/webhooks/razorpay')
      .set({ 'Content-Type': 'application/json', 'x-razorpay-signature': 'f'.repeat(64) })
      .send(event);
    expect(forged.status).toBe(401);
    const signature = createHmac('sha256', KEYS.webhookSecret).update(event).digest('hex');
    const hook = await request(app)
      .post('/api/v1/payments/webhooks/razorpay')
      .set({ 'Content-Type': 'application/json', 'x-razorpay-signature': signature })
      .send(event);
    expect(hook.status).toBe(200);
    expect((await WalletModel.findOne({ advertiserId: user._id }).lean())?.paidPaise).toBe(
      1_00_000,
    );
  });

  it('never credits a payment whose amount does not match the order', async () => {
    const { user, token } = await advertiser();
    razorpayWithFakeApi({ status: 'captured', amount: 100 });
    await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 1_00_000 });
    const res = await request(app)
      .post('/api/v1/advertiser/wallet/topups/verify')
      .set(bearer(token))
      .send({
        razorpay_order_id: 'order_RZP123456',
        razorpay_payment_id: 'pay_RZP123456',
        razorpay_signature: checkoutSignature('order_RZP123456', 'pay_RZP123456'),
      });
    expect(res.body.data.status).toBe('failed');
    expect(res.body.data.failureReason).toMatch(/Amount mismatch/);
    expect(await LedgerEntryModel.countDocuments({ advertiserId: user._id })).toBe(0);
    expect(await PaymentOrderModel.countDocuments({ status: 'captured' })).toBe(0);
  });
});

describe('wallet screens and admin adjustments (WAL-03, WAL-07)', () => {
  it('lists and exports transactions, sets the alert, and admins adjust with a reason', async () => {
    const { user, token } = await advertiser();
    const checkout = await request(app)
      .post('/api/v1/advertiser/wallet/topups')
      .set(bearer(token))
      .send({ creditPaise: 1_00_000 });
    await request(app)
      .post(
        `/api/v1/advertiser/wallet/topups/${checkout.body.data.orderId as string}/test-complete`,
      )
      .set(bearer(token))
      .send({ outcome: 'success' });

    await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP',
    });
    const { startSession } = await import('@/modules/auth/auth.service');
    const admin = await (
      await import('@/modules/users/user.model')
    ).UserModel.findOne({ email: 'admin@example.com' });
    const adminToken = (
      await startSession(admin!, {
        actorRole: 'system',
        ip: '127.0.0.1',
        ipHash: 'x',
        userAgent: 'test',
      })
    ).accessToken;
    const adjustUrl = `/api/v1/admin/users/${user._id.toString()}/wallet/adjust`;
    expect(
      (
        await request(app)
          .post(adjustUrl)
          .set(bearer(adminToken))
          .send({ kind: 'promotional', direction: 'credit', amountPaise: 50_000, reason: 'ok' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post(adjustUrl).set(bearer(adminToken)).send({
          kind: 'goodwill',
          direction: 'debit',
          amountPaise: 100,
          reason: 'Not allowed here',
        })
      ).status,
    ).toBe(400);
    const promo = await request(app)
      .post(adjustUrl)
      .set(bearer(adminToken))
      .set('Idempotency-Key', 'adjust-key-0001')
      .send({
        kind: 'promotional',
        direction: 'credit',
        amountPaise: 50_000,
        reason: 'Diwali welcome offer',
      });
    expect(promo.body.data).toMatchObject({
      promoPaise: 50_000,
      availablePaise: 1_50_000,
      refundablePaise: 1_00_000,
    });
    // Same Idempotency-Key: not applied twice.
    await request(app)
      .post(adjustUrl)
      .set(bearer(adminToken))
      .set('Idempotency-Key', 'adjust-key-0001')
      .send({
        kind: 'promotional',
        direction: 'credit',
        amountPaise: 50_000,
        reason: 'Diwali welcome offer',
      });
    const correction = await request(app).post(adjustUrl).set(bearer(adminToken)).send({
      kind: 'correction',
      direction: 'debit',
      bucket: 'paid',
      amountPaise: 10_000,
      reason: 'Duplicate credit fixed',
    });
    expect(correction.body.data.paidPaise).toBe(90_000);
    const tooMuch = await request(app).post(adjustUrl).set(bearer(adminToken)).send({
      kind: 'correction',
      direction: 'debit',
      bucket: 'paid',
      amountPaise: 99_99_999,
      reason: 'Too much on purpose',
    });
    expect(tooMuch.status).toBe(409);
    expect(await AuditLogModel.countDocuments({ action: 'wallet.adjust' })).toBe(2);
    expect(
      (
        await request(app).post(adjustUrl).set(bearer(token)).send({
          kind: 'promotional',
          direction: 'credit',
          amountPaise: 1,
          reason: 'Self credit!',
        })
      ).status,
    ).toBe(403);

    const list = await request(app)
      .get('/api/v1/advertiser/wallet/transactions?limit=2')
      .set(bearer(token));
    expect(list.body.meta.total).toBe(3);
    expect(list.body.data[0]).toMatchObject({
      type: 'adjustment_debit',
      amountPaise: -10_000,
      balanceAfterPaise: 1_40_000,
    });
    const onlyTopups = await request(app)
      .get('/api/v1/advertiser/wallet/transactions?type=topup_credit')
      .set(bearer(token));
    expect(onlyTopups.body.data).toHaveLength(1);
    const csv = await request(app)
      .get('/api/v1/advertiser/wallet/transactions/export')
      .set(bearer(token));
    expect(csv.text).toContain('Wallet top-up');
    expect(csv.text).toContain('"1000.00"');

    const alert = await request(app)
      .put('/api/v1/advertiser/wallet/alert')
      .set(bearer(token))
      .send({ lowBalanceAlertPaise: 20_000 });
    expect(alert.body.data.lowBalanceAlertPaise).toBe(20_000);
    expect(
      (
        await request(app)
          .put('/api/v1/advertiser/wallet/alert')
          .set(bearer(token))
          .send({ lowBalanceAlertPaise: null })
      ).body.data.lowBalanceAlertPaise,
    ).toBeNull();

    const invoices = await request(app)
      .get('/api/v1/advertiser/wallet/invoices')
      .set(bearer(token));
    expect(invoices.body.data).toHaveLength(1);
    const adminInvoices = await request(app)
      .get('/api/v1/admin/invoices?q=Shree')
      .set(bearer(adminToken));
    expect(adminInvoices.body.data).toHaveLength(1);
  });
});
