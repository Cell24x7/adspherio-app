/**
 * Email sending settings (super admin): emails go out through the MailFlow API when a key is
 * saved here, otherwise through the server's own setup (EMAIL_PROVIDER). Kept in the database so
 * switching needs no server setting or restart; the key is encrypted and never shown again.
 */
import {
  MAILFLOW_DEFAULT_API_URL,
  emailSendingRequestSchema,
  type EmailSendingInfo,
  type EmailSendingRequest,
} from '@adspherio/shared';

import { decryptField, encryptField, lastChars } from '@/lib/crypto';
import { createMailflowProvider, type MailflowConfig } from '@/lib/email/mailflow';
import { badRequest, unauthorized } from '@/lib/errors';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/requestContext';
import { audit } from '@/modules/audit/audit.service';
import { UserModel } from '@/modules/users/user.model';

import { EmailSendingModel } from './emailSending.model';

const DOC_ID = 'mailflow';
const CACHE_MS = 30_000;

let cache: { at: number; config: MailflowConfig | null } | undefined;

/** Forgets the cached config (after a change; other processes pick it up within 30 s). */
export function clearEmailSendingCache(): void {
  cache = undefined;
}

/** The saved MailFlow config with the key decrypted, or null when none is saved. Cached 30 s. */
export async function loadMailflowConfig(now = Date.now()): Promise<MailflowConfig | null> {
  if (cache && now - cache.at < CACHE_MS) return cache.config;
  const doc = await EmailSendingModel.findById(DOC_ID).lean();
  let config: MailflowConfig | null = null;
  if (doc) {
    try {
      config = {
        apiUrl: doc.apiUrl,
        apiKey: decryptField(doc.apiKeyEncrypted),
        fromName: doc.fromName,
        fromEmail: doc.fromEmail,
      };
    } catch (error) {
      // Saved with another DATA_ENCRYPTION_KEY: fall back to the server's own setup.
      logger.error({ err: error }, 'email sending: the saved MailFlow key cannot be read');
    }
  }
  cache = { at: now, config };
  return config;
}

export async function getEmailSending(): Promise<EmailSendingInfo> {
  const doc = await EmailSendingModel.findById(DOC_ID).lean();
  return {
    configured: Boolean(doc),
    apiUrl: doc?.apiUrl ?? MAILFLOW_DEFAULT_API_URL,
    fromName: doc?.fromName ?? null,
    fromEmail: doc?.fromEmail ?? null,
    keyLast4: doc?.keyLast4 ?? null,
    updatedAt: doc?.updatedAt?.toISOString() ?? null,
  };
}

export async function saveEmailSending(
  input: EmailSendingRequest,
  ctx: RequestContext,
): Promise<EmailSendingInfo> {
  const values = emailSendingRequestSchema.parse(input);
  const existing = await EmailSendingModel.findById(DOC_ID).lean();
  if (!values.apiKey && !existing) {
    throw badRequest('Paste the MailFlow API key', [
      { path: 'apiKey', message: 'Paste the MailFlow API key' },
    ]);
  }
  await EmailSendingModel.updateOne(
    { _id: DOC_ID },
    {
      $set: {
        apiUrl: values.apiUrl,
        fromName: values.fromName,
        fromEmail: values.fromEmail,
        ...(values.apiKey
          ? { apiKeyEncrypted: encryptField(values.apiKey), keyLast4: lastChars(values.apiKey) }
          : {}),
        ...(ctx.actorId ? { updatedBy: ctx.actorId } : {}),
      },
    },
    { upsert: true },
  );
  clearEmailSendingCache();
  await audit(ctx, {
    action: 'settings.email_sending',
    targetType: 'settings',
    before: existing
      ? { apiUrl: existing.apiUrl, fromName: existing.fromName, fromEmail: existing.fromEmail }
      : null,
    after: {
      apiUrl: values.apiUrl,
      fromName: values.fromName,
      fromEmail: values.fromEmail,
      ...(values.apiKey ? { apiKey: `new key ending ${lastChars(values.apiKey)}` } : {}),
    },
  });
  return getEmailSending();
}

/** Stops using MailFlow: emails go back to the server's own setup. */
export async function removeEmailSending(ctx: RequestContext): Promise<void> {
  const removed = await EmailSendingModel.findByIdAndDelete(DOC_ID).lean();
  clearEmailSendingCache();
  if (removed) {
    await audit(ctx, {
      action: 'settings.email_sending_remove',
      targetType: 'settings',
      before: { apiUrl: removed.apiUrl, fromEmail: removed.fromEmail },
    });
  }
}

/**
 * Sends a short test email to the super admin's own address straight away (not through the
 * queue), so a wrong key or sender shows up at once with MailFlow's own reason.
 */
export async function sendEmailSendingTest(
  ctx: RequestContext,
  fetchImpl: typeof fetch = fetch,
): Promise<{ to: string }> {
  clearEmailSendingCache();
  const fresh = await loadMailflowConfig();
  if (!fresh) throw badRequest('Save the MailFlow API key first');
  const admin = ctx.actorId ? await UserModel.findById(ctx.actorId).select('email').lean() : null;
  if (!admin) throw unauthorized();
  try {
    await createMailflowProvider(fresh, fetchImpl).send({
      to: admin.email,
      subject: 'Adspherio test email',
      html: '<p>This test email came from Adspherio through MailFlow. Email sending works.</p>',
      text: 'This test email came from Adspherio through MailFlow. Email sending works.',
    });
  } catch (error) {
    throw badRequest(`The test email was not sent: ${(error as Error).message}`);
  }
  return { to: admin.email };
}
