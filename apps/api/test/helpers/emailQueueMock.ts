/** Captures emails instead of queueing them in Redis (imports nothing from the app). */
import type * as Queues from '@/jobs/queues';

/** Emails "sent" in this test file (the job data the worker would get). */
export const sentEmails: {
  emailLogId: string;
  props: Record<string, unknown>;
  attachments?: unknown[];
  replyTo?: string;
}[] = [];
/** Video jobs queued in this test file. */
export const queuedMedia: { adId: string; target: 'live' | 'pending'; key: string }[] = [];
/** Ad event batches queued in this test file. */
export const queuedEvents: Record<string, unknown>[] = [];
/** Billing jobs queued in this test file. */
export const queuedBilling: { documentId: string; kind: string }[] = [];

export function mockEmailQueue(actual: typeof Queues): typeof Queues {
  return {
    ...actual,
    enqueueEmail: (data: { emailLogId: string; props: Record<string, unknown> }) => {
      sentEmails.push(data);
      return Promise.resolve(`email-${data.emailLogId}`);
    },
    enqueueMedia: (data: { adId: string; target: 'live' | 'pending'; key: string }) => {
      queuedMedia.push(data);
      return Promise.resolve(`video-${data.adId}`);
    },
    enqueueEvents: (data: Record<string, unknown>) => {
      queuedEvents.push(data);
      return Promise.resolve(`events-${queuedEvents.length}`);
    },
    enqueueBilling: (data: { documentId: string; kind: string }) => {
      queuedBilling.push(data);
      return Promise.resolve(`${data.kind}-${data.documentId}`);
    },
  };
}
