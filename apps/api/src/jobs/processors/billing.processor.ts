import type { Job } from 'bullmq';

import { logger } from '@/lib/logger';
import { deliverDocument } from '@/modules/billing/billing.service';

import { billingJobSchema } from '../queues';

/** `invoice.deliver`: makes the PDF and emails it (retried with backoff on failure). */
export async function processBillingJob(job: Job): Promise<{ delivered: true }> {
  const { documentId, kind } = billingJobSchema.parse(job.data);
  await deliverDocument(kind, documentId);
  logger.info({ documentId, kind }, 'billing document delivered');
  return { delivered: true };
}
