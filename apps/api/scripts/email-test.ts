/**
 * Sends the TestEmail through the queue:  pnpm --filter @adspherio/api email:test you@example.com
 * The worker must be running (pnpm dev). Locally the email shows in Mailpit: http://localhost:8026
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { closeQueues } from '@/jobs/queues';
import { connectDb, disconnectDb } from '@/lib/db';
import { logger } from '@/lib/logger';
import { closeRedis } from '@/lib/redis';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { sendEmail } from '@/modules/email/email.service';

const HINT_AFTER_MS = 10_000;

async function main(): Promise<number> {
  const to = process.argv[2];
  if (!to) {
    logger.error('usage: pnpm --filter @adspherio/api email:test you@example.com');
    return 1;
  }
  await connectDb();
  const { emailLogId, jobId } = await sendEmail({
    template: 'test',
    to,
    props: { name: 'there', message: `Sent by email:test at ${new Date().toISOString()}` },
  });
  logger.info({ emailLogId, jobId, to }, 'email queued, waiting for the worker');

  const started = Date.now();
  for (;;) {
    const log = await EmailLogModel.findById(emailLogId).lean();
    if (log?.status === 'sent') {
      logger.info({ emailLogId, providerMessageId: log.providerMessageId }, 'email sent');
      return 0;
    }
    if (log?.status === 'failed') {
      logger.error({ emailLogId, error: log.error }, 'email failed');
      return 1;
    }
    if (Date.now() - started > HINT_AFTER_MS) {
      if (log?.attempts) {
        logger.warn(
          { emailLogId, attempts: log.attempts },
          'the worker tried but sending failed; it will retry with backoff. Check the worker logs.',
        );
      } else {
        logger.warn(
          { emailLogId },
          'the job was not picked up within 10 s. Is the worker running? Start it with `pnpm dev`.',
        );
      }
      return 2;
    }
    await sleep(500);
  }
}

const code = await main().catch((error: unknown) => {
  logger.error({ err: error }, 'email:test failed');
  return 1;
});
await closeQueues();
await closeRedis();
await disconnectDb();
process.exit(code);
