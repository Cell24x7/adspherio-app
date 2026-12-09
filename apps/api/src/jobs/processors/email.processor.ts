import { UnrecoverableError, type Job } from 'bullmq';
import { ZodError } from 'zod';

import type { Brand } from '@/emails/brand';
import { isTemplateName } from '@/emails/registry';
import { renderEmail } from '@/emails/render';
import { brandFromSettings, getEmailProvider, type EmailProvider } from '@/lib/email';
import { getObjectBuffer } from '@/lib/storage';
import { logger } from '@/lib/logger';
import { EmailLogModel } from '@/modules/email/emailLog.model';

import { emailJobSchema } from '../queues';

/**
 * Error text safe to store: one line, max 500 characters, with the error code and any inner
 * errors (e.g. "connect ECONNREFUSED ::1:1026" and "...127.0.0.1:1026" inside an AggregateError).
 * Provider errors hold no secrets.
 */
export function safeErrorMessage(error: unknown): string {
  const describe = (value: unknown): string => {
    if (!(value instanceof Error)) return String(value);
    const code = (value as { code?: unknown }).code;
    const head = [value.name, typeof code === 'string' ? code : undefined]
      .filter(Boolean)
      .join(' ');
    const inner =
      value instanceof AggregateError && value.errors.length > 0
        ? value.errors.map(describe).join('; ')
        : '';
    return [`${head}: ${value.message}`.trim(), inner].filter(Boolean).join(' | ');
  };
  return describe(error).replace(/\s+/g, ' ').slice(0, 500);
}

export interface EmailProcessorDeps {
  provider: () => EmailProvider;
  brand: () => Brand | Promise<Brand>;
  /** Reads an attachment from storage. */
  readFile?: (bucket: 'public' | 'private', key: string) => Promise<Buffer>;
}

/** Builds the email processor. Tests pass a fake provider. */
export function createEmailProcessor({
  provider,
  brand,
  readFile = getObjectBuffer,
}: EmailProcessorDeps) {
  return async function processEmail(
    job: Job,
  ): Promise<{ providerMessageId: string } | { skipped: true }> {
    const { emailLogId, props, attachments, replyTo } = emailJobSchema.parse(job.data);
    const log = await EmailLogModel.findById(emailLogId);
    if (!log) throw new UnrecoverableError(`emailLog ${emailLogId} not found`);
    if (log.status === 'sent') return { skipped: true }; // already sent (job re-run)

    const attempt = job.attemptsMade + 1;
    const maxAttempts = job.opts.attempts ?? 1;
    try {
      if (!isTemplateName(log.template)) {
        throw new UnrecoverableError(`unknown email template "${log.template}"`);
      }
      const rendered = await renderEmail(log.template, props as never, await brand()).catch(
        (error: unknown) => {
          // Bad props or a broken template: retrying cannot help.
          throw error instanceof ZodError
            ? new UnrecoverableError(`invalid props for template "${log.template}"`)
            : error;
        },
      );
      const files = attachments?.length
        ? await Promise.all(
            attachments.map(async (file) => ({
              filename: file.filename,
              contentType: file.contentType,
              content: await readFile(file.bucket, file.key),
            })),
          )
        : undefined;
      const { providerMessageId } = await provider().send({
        to: log.to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        tags: { template: log.template },
        ...(replyTo ? { replyTo } : {}),
        ...(files ? { attachments: files } : {}),
      });
      log.set({ status: 'sent', providerMessageId, sentAt: new Date(), attempts: attempt });
      log.set('error', undefined);
      await log.save();
      logger.info({ emailLogId, template: log.template, attempt }, 'email sent');
      return { providerMessageId };
    } catch (error) {
      const final = error instanceof UnrecoverableError || attempt >= maxAttempts;
      await EmailLogModel.updateOne(
        { _id: log._id },
        // Earlier failures only count the attempt; BullMQ retries with backoff.
        final
          ? { attempts: attempt, status: 'failed', error: safeErrorMessage(error) }
          : { attempts: attempt },
      );
      throw error;
    }
  };
}

/** The worker's email processor, using EMAIL_PROVIDER and the env brand values. */
export const processEmailJob = createEmailProcessor({
  provider: getEmailProvider,
  brand: brandFromSettings,
});
