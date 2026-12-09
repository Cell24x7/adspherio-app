import { Role } from '@adspherio/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/config/env';
import { closeRedis } from '@/lib/redis';
import { closeStorage, deleteObject } from '@/lib/storage';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { startSession } from '@/modules/auth/auth.service';
import { deliverDocument, downloadUrl } from '@/modules/billing/billing.service';
import { CreditNoteModel } from '@/modules/billing/creditNote.model';
import { InvoiceModel } from '@/modules/billing/invoice.model';
import { issueCreditNote } from '@/modules/billing/invoice.service';
import { billingFileName, renderBillingPdf } from '@/modules/billing/pdf';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { completeTestPayment, createTopup } from '@/modules/payments/payments.service';
import { SettingModel } from '@/modules/settings/setting.model';
import { clearSettingsCache } from '@/modules/settings/settings.service';
import { DEMO_COMPANY } from '@/seeds/demo';

import { isReachable, warnSkipped } from './helpers/services';
import {
  createUser,
  resetTestDb,
  sentEmails,
  startTestDb,
  stopTestDb,
  testApp,
} from './helpers/testApp';

vi.mock('@/jobs/queues', async (importOriginal) =>
  (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
);

const s3Up = await isReachable(env.S3_ENDPOINT, 9000);
if (!s3Up) warnSkipped('S3 storage', env.S3_ENDPOINT);
const app = testApp();
const ctx = { actorRole: 'system' as const, ip: '127.0.0.1', ipHash: 'x', userAgent: 'test' };
const stored: string[] = [];

beforeAll(startTestDb, 120_000);
afterAll(async () => {
  if (s3Up) await Promise.all(stored.map((key) => deleteObject('private', key)));
  closeStorage();
  await closeRedis();
  await stopTestDb();
});
beforeEach(async () => {
  await resetTestDb();
  await SettingModel.create({ _id: 'company', values: DEMO_COMPANY, version: 2 });
  clearSettingsCache();
});

async function paidInvoice(stateCode = 'KA') {
  const user = await createUser({
    email: `adv-${new mongoose.Types.ObjectId().toString()}@example.com`,
  });
  await AdvertiserProfileModel.create({
    userId: user._id,
    businessName: 'Bengaluru Bakes',
    contactPerson: 'Asha',
    phone: '+919876543210',
    address: { line1: '12 Brigade Road', city: 'Bengaluru', stateCode, pincode: '560001' },
    industry: 'food',
  });
  const checkout = await createTopup(user._id.toString(), 2_50_000, ctx);
  await completeTestPayment(user._id.toString(), checkout.orderId, 'success', ctx);
  const invoice = await InvoiceModel.findOne({ advertiserId: user._id }).lean();
  return { user, invoice: invoice! };
}

describe('invoice PDF (WAL-04)', () => {
  it('renders a real PDF with the Inter font (₹) and the logo', async () => {
    const { invoice } = await paidInvoice();
    expect(invoice).toMatchObject({
      igstPaise: 45_000,
      cgstPaise: 0,
      totalPaise: 2_95_000,
      placeOfSupply: '29',
    });
    const bytes = await renderBillingPdf(
      { ...invoice, kind: 'invoice' },
      {
        supportEmail: 'support@adspherio.com',
        supportPhone: '+91 00000 00000',
        companyPan: DEMO_COMPANY.pan,
      },
    );
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(20_000);
    expect(bytes.toString('latin1')).toMatch(/Inter/);
    // One A4 page: the footer must not spill over.
    expect(bytes.toString('latin1').match(/\/Type \/Page[^s]/g)).toHaveLength(1);
    expect(billingFileName('invoice', invoice.number)).toMatch(
      /^Invoice-ADS-\d{4}-\d{2}-000001\.pdf$/,
    );
  });

  it.skipIf(!s3Up)(
    'stores the PDF, emails the receipt with the PDF attached, and gives a download link',
    async () => {
      const { user, invoice } = await paidInvoice();
      await deliverDocument('invoice', invoice._id.toString());
      const saved = await InvoiceModel.findById(invoice._id).lean();
      expect(saved?.pdf).toMatchObject({ bucket: 'private', mime: 'application/pdf' });
      stored.push(saved!.pdf!.key);
      const log = await EmailLogModel.findOne({
        to: user.email,
        template: 'payment_receipt',
      }).lean();
      expect(log?.subject).toBe('Payment received: ₹2,500.00 added to your Adspherio wallet');
      const job = sentEmails.find((item) => item.emailLogId === log!._id.toString());
      expect(job?.attachments).toEqual([
        {
          filename: expect.stringMatching(/^Invoice-.*\.pdf$/),
          bucket: 'private',
          key: saved!.pdf!.key,
          contentType: 'application/pdf',
        },
      ]);
      expect(job?.props).toMatchObject({
        credit: '₹2,500.00',
        gst: '₹450.00',
        total: '₹2,950.00',
        invoiceNumber: invoice.number,
      });

      const link = await downloadUrl('invoice', invoice._id.toString(), user._id.toString());
      const file = await fetch(link.url);
      expect(file.status).toBe(200);
      expect(file.headers.get('content-disposition')).toContain('attachment');
      expect(
        Buffer.from(await file.arrayBuffer())
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-');
      await expect(
        downloadUrl('invoice', invoice._id.toString(), new mongoose.Types.ObjectId().toString()),
      ).rejects.toThrow('Document not found');
    },
  );

  it.skipIf(!s3Up)('download endpoints: own invoices for advertisers, all for admins', async () => {
    const { user, invoice } = await paidInvoice();
    const other = await createUser({ email: 'other@example.com' });
    const token = (await startSession(user, ctx)).accessToken;
    const otherToken = (await startSession(other, ctx)).accessToken;
    const mine = await request(app)
      .get(`/api/v1/advertiser/wallet/invoices/${invoice._id.toString()}/download`)
      .set('Authorization', `Bearer ${token}`);
    expect(mine.body.data.url).toMatch(/^http/);
    stored.push((await InvoiceModel.findById(invoice._id).lean())!.pdf!.key);
    expect(
      (
        await request(app)
          .get(`/api/v1/advertiser/wallet/invoices/${invoice._id.toString()}/download`)
          .set('Authorization', `Bearer ${otherToken}`)
      ).status,
    ).toBe(404);
    const admin = await createUser({
      email: 'admin@example.com',
      role: Role.Admin,
      twoFactorSecret: 'JBSWY3DPEHPK3PXP',
    });
    const adminToken = (await startSession(admin, ctx)).accessToken;
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/invoices/${invoice._id.toString()}/download`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).status,
    ).toBe(200);
  });
});

describe('credit notes (WAL-04, for WAL-06)', () => {
  it('uses its own gap-free series and reverses GST at the invoice rate and type', async () => {
    const { invoice } = await paidInvoice('MH');
    const session = await mongoose.startSession();
    let numbers: string[] = [];
    try {
      await session.withTransaction(async () => {
        const first = await issueCreditNote(
          {
            invoiceId: invoice._id,
            refundId: new mongoose.Types.ObjectId(),
            taxablePaise: 1_00_000,
            reason: 'Unused credit refunded',
          },
          new Date(),
          session,
        );
        const second = await issueCreditNote(
          {
            invoiceId: invoice._id,
            refundId: new mongoose.Types.ObjectId(),
            taxablePaise: 50_000,
            reason: 'Second refund',
          },
          new Date(),
          session,
        );
        numbers = [first.number, second.number];
      });
    } finally {
      await session.endSession();
    }
    expect(numbers[0]).toMatch(/^ADS-CN\/\d{4}-\d{2}\/000001$/);
    expect(numbers[1]).toMatch(/\/000002$/);
    const note = await CreditNoteModel.findOne({ number: numbers[0] }).lean();
    expect(note).toMatchObject({
      taxablePaise: 1_00_000,
      cgstPaise: 9_000,
      sgstPaise: 9_000,
      igstPaise: 0,
      totalPaise: 1_18_000,
    });
    const bytes = await renderBillingPdf(
      { ...note!, kind: 'credit_note', invoiceNumber: invoice.number },
      { supportEmail: 's@example.com', supportPhone: '+91 1' },
    );
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
