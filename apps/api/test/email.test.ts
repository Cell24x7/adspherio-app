import type { Job } from 'bullmq';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { env } from '@/config/env';
import { EMAIL_LOGO_KEY, SAMPLE_BRAND } from '@/emails/brand';
import { TEMPLATE_NAMES, isTemplateName } from '@/emails/registry';
import { renderEmail } from '@/emails/render';
import { createEmailProcessor, safeErrorMessage } from '@/jobs/processors/email.processor';
import { connectDb, disconnectDb } from '@/lib/db';
import { brandFromEnv, type EmailMessage, type EmailProvider } from '@/lib/email';
import { createSmtpProvider } from '@/lib/email/smtp';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { sendEmail } from '@/modules/email/email.service';

import { isReachable, warnSkipped } from './helpers/services';

let mongo: MongoMemoryReplSet;

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDb(mongo.getUri(), 1);
}, 60_000);

afterAll(async () => {
  await disconnectDb();
  await mongo.stop();
});

beforeEach(async () => {
  await EmailLogModel.deleteMany({});
});

describe('TestEmail template', () => {
  it('renders HTML and text with the subject, logo, colours and footer', async () => {
    const email = await renderEmail('test', { name: 'Asha' }, SAMPLE_BRAND);
    expect(email.subject).toBe('Adspherio test email for Asha');
    expect(email.html).toContain(`src="${SAMPLE_BRAND.logoUrl}"`);
    expect(email.html).not.toMatch(/\.svg/);
    expect(email.html).toContain('#2563EB');
    expect(email.html).toContain('#0B1F3A');
    expect(email.html).toContain('Plus Jakarta Sans');
    expect(email.html).toContain('max-width:600px');
    expect(email.html).toContain(SAMPLE_BRAND.supportEmail);
    expect(email.html).toContain('You received this because you have an Adspherio account');
    expect(email.html).toContain('₹1,180.00');
    expect(email.text.trim().length).toBeGreaterThan(50);
    expect(email.text).not.toContain('<');
    expect(email.text).toMatch(/hello asha/i);
  });

  it('uses the PNG logo from PUBLIC_ASSETS_URL', () => {
    expect(brandFromEnv().logoUrl).toBe(`${env.PUBLIC_ASSETS_URL}/${EMAIL_LOGO_KEY}`);
    expect(EMAIL_LOGO_KEY).toMatch(/\.png$/);
  });

  it('is in the registry', () => {
    expect(TEMPLATE_NAMES).toContain('test');
    expect(isTemplateName('test')).toBe(true);
    expect(isTemplateName('toString')).toBe(false);
  });
});

describe('sendEmail', () => {
  it('rejects bad props and bad addresses before writing anything', async () => {
    const enqueue = () => Promise.resolve('never');
    await expect(
      sendEmail({ template: 'test', to: 'a@example.com', props: { name: '' } }, enqueue),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      sendEmail(
        { template: 'test', to: 'a@example.com', props: { name: 'A', x: 1 } as never },
        enqueue,
      ),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      sendEmail({ template: 'test', to: 'not-an-email', props: { name: 'Asha' } }, enqueue),
    ).rejects.toBeInstanceOf(ZodError);
    expect(await EmailLogModel.countDocuments()).toBe(0);
  });

  it('writes a queued log (no body) and enqueues the log id with the props', async () => {
    const calls: unknown[][] = [];
    const result = await sendEmail(
      { template: 'test', to: 'Asha@Example.com', props: { name: 'Asha' } },
      (...args) => {
        calls.push(args);
        return Promise.resolve('job-1');
      },
    );
    const log = await EmailLogModel.findById(result.emailLogId).lean();
    expect(log).toMatchObject({
      template: 'test',
      to: 'asha@example.com',
      subject: 'Adspherio test email for Asha',
      status: 'queued',
      attempts: 0,
    });
    expect(log).not.toHaveProperty('html');
    expect(log).not.toHaveProperty('text');
    expect(calls[0]).toEqual([
      { emailLogId: result.emailLogId, props: { name: 'Asha' } },
      { jobId: `email-${result.emailLogId}` },
    ]);
  });

  it('marks the log failed when the job cannot be queued', async () => {
    await expect(
      sendEmail({ template: 'test', to: 'a@example.com', props: { name: 'Asha' } }, () =>
        Promise.reject(new Error('redis down')),
      ),
    ).rejects.toThrow('redis down');
    const log = await EmailLogModel.findOne().lean();
    expect(log?.status).toBe('failed');
  });
});

describe('email processor', () => {
  const sent: EmailMessage[] = [];
  const okProvider: EmailProvider = {
    name: 'fake',
    send: (message) => {
      sent.push(message);
      return Promise.resolve({ providerMessageId: '<fake-1@test>' });
    },
  };
  const failingProvider: EmailProvider = {
    name: 'fake',
    send: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:1026')),
  };
  const fakeJob = (data: unknown, attemptsMade: number) =>
    ({ data, attemptsMade, opts: { attempts: 5 } }) as unknown as Job;

  async function queuedLog() {
    const { emailLogId } = await sendEmail(
      { template: 'test', to: 'asha@example.com', props: { name: 'Asha' } },
      () => Promise.resolve('job'),
    );
    return emailLogId;
  }

  it('sends and marks the log sent', async () => {
    const id = await queuedLog();
    const process = createEmailProcessor({ provider: () => okProvider, brand: () => SAMPLE_BRAND });
    await expect(process(fakeJob({ emailLogId: id, props: { name: 'Asha' } }, 0))).resolves.toEqual(
      {
        providerMessageId: '<fake-1@test>',
      },
    );
    const log = await EmailLogModel.findById(id).lean();
    expect(log).toMatchObject({ status: 'sent', providerMessageId: '<fake-1@test>', attempts: 1 });
    expect(log?.sentAt).toBeInstanceOf(Date);
    expect(sent.at(-1)).toMatchObject({ to: 'asha@example.com', tags: { template: 'test' } });
    expect(sent.at(-1)?.text.length).toBeGreaterThan(0);

    // Running the same job again does not send twice.
    await expect(process(fakeJob({ emailLogId: id, props: { name: 'Asha' } }, 1))).resolves.toEqual(
      {
        skipped: true,
      },
    );
  });

  it('counts failed attempts and marks the log failed after the last one', async () => {
    const id = await queuedLog();
    const process = createEmailProcessor({
      provider: () => failingProvider,
      brand: () => SAMPLE_BRAND,
    });
    for (let attemptsMade = 0; attemptsMade < 4; attemptsMade++) {
      await expect(
        process(fakeJob({ emailLogId: id, props: { name: 'Asha' } }, attemptsMade)),
      ).rejects.toThrow('ECONNREFUSED');
      const log = await EmailLogModel.findById(id).lean();
      expect(log).toMatchObject({ status: 'queued', attempts: attemptsMade + 1 });
    }
    await expect(
      process(fakeJob({ emailLogId: id, props: { name: 'Asha' } }, 4)),
    ).rejects.toThrow();
    const log = await EmailLogModel.findById(id).lean();
    expect(log).toMatchObject({ status: 'failed', attempts: 5 });
    expect(log?.error).toContain('ECONNREFUSED');
  });

  it('fails at once (no retry) for invalid props or a missing log', async () => {
    const id = await queuedLog();
    const process = createEmailProcessor({ provider: () => okProvider, brand: () => SAMPLE_BRAND });
    await expect(
      process(fakeJob({ emailLogId: id, props: { name: '' } }, 0)),
    ).rejects.toMatchObject({
      name: 'UnrecoverableError',
    });
    expect((await EmailLogModel.findById(id).lean())?.status).toBe('failed');
    await expect(
      process(fakeJob({ emailLogId: '0123456789abcdef01234567', props: {} }, 0)),
    ).rejects.toMatchObject({ name: 'UnrecoverableError' });
  });

  it('stores short, single-line error messages', () => {
    expect(safeErrorMessage(new Error('a\nb'))).toBe('Error: a b');
    expect(safeErrorMessage('x'.repeat(600))).toHaveLength(500);
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1026'), {
      code: 'ECONNREFUSED',
    });
    expect(
      safeErrorMessage(Object.assign(new AggregateError([refused], ''), { code: 'ECONNREFUSED' })),
    ).toBe(
      'AggregateError ECONNREFUSED: | Error ECONNREFUSED: connect ECONNREFUSED 127.0.0.1:1026',
    );
  });
});

const SMTP_URL = `smtp://${env.SMTP_HOST ?? 'localhost'}:${String(env.SMTP_PORT)}`;
const mailpitUp = await isReachable(SMTP_URL, 1026);
if (!mailpitUp) warnSkipped('Mailpit (SMTP)', SMTP_URL);

describe.skipIf(!mailpitUp)('SMTP provider (real Mailpit)', () => {
  it('delivers a rendered email', async () => {
    const provider = createSmtpProvider({
      host: env.SMTP_HOST as string,
      port: env.SMTP_PORT as number,
      from: env.EMAIL_FROM,
    });
    const email = await renderEmail('test', { name: 'Smtp Test' }, SAMPLE_BRAND);
    const { providerMessageId } = await provider.send({
      to: 'smtp-test@example.com',
      ...email,
      tags: { template: 'test' },
    });
    expect(providerMessageId).toMatch(/^<.+>$/);
    await provider.close?.();
  });
});
