/**
 * Shared set-up for API tests that need MongoDB: an in-memory replica set, the app, captured
 * emails (no Redis needed) and helpers to create users and log in.
 *
 * Every test file that sends email must mock the queue module itself (vi.mock is per file):
 *   vi.mock('@/jobs/queues', async (importOriginal) =>
 *     (await import('./helpers/emailQueueMock')).mockEmailQueue(await importOriginal()),
 *   );
 */
import { AccountStatus, Role } from '@adspherio/shared';
import type { Express } from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';

import { createApp, type AppOptions } from '@/app';
import { ensureIndexes } from '@/db/migrator';
import { encryptField } from '@/lib/crypto';
import { connectDb, disconnectDb } from '@/lib/db';
import { hashPassword } from '@/lib/password';
import { resetAllLimitersForTests } from '@/lib/rateLimit';
import { CSRF_HEADER, CSRF_HEADER_VALUE } from '@/middleware/csrf';
import { ALL_MODELS } from '@/models';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { clearSellersCache } from '@/modules/sellers/sellers.service';
import { clearSettingsCache } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import { queuedBilling, queuedEvents, sentEmails } from './emailQueueMock';

export { queuedBilling, queuedEvents, sentEmails };

export const WEB_ORIGIN = 'http://localhost:5173';
export const TEST_PASSWORD = 'Strong pass 1';

/** The newest captured email of a template to an address, with its props. */
export async function lastEmail(to: string, template: string) {
  const log = await EmailLogModel.findOne({ to: to.toLowerCase(), template })
    .sort({ _id: -1 })
    .lean();
  if (!log) return undefined;
  const job = sentEmails.find((item) => item.emailLogId === log._id.toString());
  return job ? { subject: log.subject, props: job.props } : undefined;
}

/** Token from a link like http://…/verify-email?token=abc. */
export function tokenFrom(url: unknown): string {
  return new URL(String(url)).searchParams.get('token') ?? '';
}

let mongo: MongoMemoryReplSet | undefined;

export async function startTestDb(): Promise<void> {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDb(mongo.getUri(), 1);
  await ensureIndexes(ALL_MODELS);
}

export async function stopTestDb(): Promise<void> {
  await disconnectDb();
  await mongo?.stop();
}

/** Empties every collection and the limiters, between tests. */
export async function resetTestDb(): Promise<void> {
  resetAllLimitersForTests();
  clearSettingsCache();
  clearSellersCache();
  sentEmails.length = 0;
  queuedBilling.length = 0;
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

export function testApp(options: AppOptions = {}): Express {
  return createApp({ appEnv: 'test', corsOrigins: [WEB_ORIGIN], ...options });
}

export interface TestUserInput {
  email?: string;
  role?: Role;
  status?: AccountStatus;
  isSuperAdmin?: boolean;
  twoFactorSecret?: string;
  name?: string;
}

/** Creates a verified user straight in the database. */
export async function createUser(input: TestUserInput = {}) {
  const role = input.role ?? Role.Advertiser;
  return UserModel.create({
    email: input.email ?? `${role}-${new mongoose.Types.ObjectId().toString()}@example.com`,
    passwordHash: await hashPassword(TEST_PASSWORD),
    role,
    status: input.status ?? AccountStatus.Active,
    name: input.name ?? 'Test User',
    phone: '+919876543210',
    emailVerifiedAt: new Date(),
    ...(input.isSuperAdmin ? { isSuperAdmin: true } : {}),
    ...(input.twoFactorSecret
      ? {
          twoFactor: {
            enabled: true,
            secretEnc: encryptField(input.twoFactorSecret),
            enabledAt: new Date(),
          },
        }
      : {}),
  });
}

/** Logs in with the password and returns the access token and the refresh cookie. */
export async function loginAs(app: Express, email: string, password = TEST_PASSWORD) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  if (res.status !== 200 || res.body.data.step !== 'done') {
    throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return {
    accessToken: res.body.data.accessToken as string,
    cookie: refreshCookieOf(res.headers['set-cookie']),
  };
}

/** `adsp_rt=…` from a Set-Cookie header (for sending back). */
export function refreshCookieOf(setCookie: unknown): string {
  const list = Array.isArray(setCookie)
    ? (setCookie as string[])
    : [typeof setCookie === 'string' ? setCookie : ''];
  return list.find((cookie) => cookie.startsWith('adsp_rt='))?.split(';')[0] ?? '';
}

export const csrfHeaders = { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
