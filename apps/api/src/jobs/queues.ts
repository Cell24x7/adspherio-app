import { emailSchema, objectIdSchema } from '@adspherio/shared';
import { Queue, type ConnectionOptions, type DefaultJobOptions, type JobsOptions } from 'bullmq';
import { z } from 'zod';

import { getBullConnection } from '@/lib/redis';

/** Queue names. Later tasks add `events`, `reports` and so on. */
export const QUEUE = {
  system: 'system',
  email: 'email',
  billing: 'billing',
  /** Video checks, posters and 720p copies (CRE-02). */
  media: 'media',
  /** Ad events from the tag and click redirects (TRK-01, TRK-02). */
  events: 'events',
  /** Conversion calls from advertisers' sites and servers (CNV-02). */
  conversions: 'conversions',
  /** AI review notes on ads waiting for review (AIA-04, plan 16 A11). */
  ai: 'ai',
} as const;
export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

/** Redis key prefix for every queue. */
export const QUEUE_PREFIX = 'adspherio';

export const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 86_400, count: 1_000 },
  // Failed jobs are kept 7 days for checking.
  removeOnFail: { age: 7 * 86_400 },
} as const satisfies DefaultJobOptions;

// ---------- Job data schemas (job data is always checked with Zod) ----------

export const SYSTEM_JOB = {
  heartbeat: 'system.heartbeat',
  test: 'system.test',
  /** Weekly ownership and ads.txt re-check of publisher sites (PUB-02). */
  sitesReverify: 'sites.reverify',
  /** Start and end campaigns on time (CMP-06). */
  campaignsTick: 'campaigns.tick',
  /** 00:00 IST: campaigns at their daily budget run again (CMP-06). */
  campaignsDailyReset: 'campaigns.dailyReset',
  /** Weekly GeoLite2 download (GEO-02); does nothing without a MaxMind licence key. */
  geoipRefresh: 'geo.ipRefresh',
  /** Every minute: move ad charges from wallets to publisher earnings (TRK-03, WAL-05). */
  billingSpend: 'billing.spend',
  /** Hourly: sites with an unusual click rate (FRD-03). */
  fraudCtrAlerts: 'fraud.ctrAlerts',
  /** Weekly: cloud providers' IP ranges (FRD-02). */
  fraudUpdateRanges: 'fraud.updateRanges',
  /** Every minute: raw events into the report rollups (TRK-04). */
  statsRollup: 'stats.rollup',
  /** 01:30 IST: yesterday's money adds up (TRK-05). */
  reconcileDaily: 'reconcile.daily',
  /** A big report export, made in the background (RPT-06). */
  reportsExport: 'reports.export',
  /** 08:00 IST: queue the scheduled email reports that are due (RPX-04). */
  reportsSchedules: 'reports.schedules',
  /** One scheduled email report (RPX-04). */
  reportsScheduleSend: 'reports.scheduleSend',
  /** 02:00 IST: finalise earnings past their hold period (PAY-01). */
  earningsFinalise: 'earnings.finalise',
  /** 03:00 IST: on the payout day, make the month's payouts (PAY-04). */
  payoutsDay: 'payouts.day',
  /** Hourly: A/B test winners, the 24-hour rule and the 30-day limit (ABT-03). */
  experimentsCheck: 'experiments.check',
  /** Every 15 minutes: pending pushes, then status and reviews from Meta and Google (plan 17 S8). */
  socialSync: 'social.sync',
  /** Hourly: Meta and Google spend into the stats and the wallets, with the fee (plan 17 S9). */
  socialSpend: 'social.spend',
  /** Hourly: renew the Meta and Google tokens that are due (plan 17 S4). */
  socialTokens: 'social.tokens',
} as const;
export type SystemJobName = (typeof SYSTEM_JOB)[keyof typeof SYSTEM_JOB];

export const systemJobSchemas = {
  [SYSTEM_JOB.heartbeat]: z.strictObject({}),
  [SYSTEM_JOB.test]: z.strictObject({
    message: z.string().trim().max(500).optional(),
    /** When true the processor throws, to prove retries and backoff. */
    fail: z.boolean().optional(),
  }),
  [SYSTEM_JOB.sitesReverify]: z.strictObject({}),
  [SYSTEM_JOB.campaignsTick]: z.strictObject({}),
  [SYSTEM_JOB.campaignsDailyReset]: z.strictObject({}),
  [SYSTEM_JOB.geoipRefresh]: z.strictObject({}),
  [SYSTEM_JOB.billingSpend]: z.strictObject({}),
  [SYSTEM_JOB.fraudCtrAlerts]: z.strictObject({}),
  [SYSTEM_JOB.fraudUpdateRanges]: z.strictObject({}),
  [SYSTEM_JOB.statsRollup]: z.strictObject({}),
  [SYSTEM_JOB.reconcileDaily]: z.strictObject({}),
  [SYSTEM_JOB.earningsFinalise]: z.strictObject({}),
  [SYSTEM_JOB.payoutsDay]: z.strictObject({}),
  [SYSTEM_JOB.reportsSchedules]: z.strictObject({}),
  [SYSTEM_JOB.experimentsCheck]: z.strictObject({}),
  [SYSTEM_JOB.socialSync]: z.strictObject({}),
  [SYSTEM_JOB.socialSpend]: z.strictObject({}),
  [SYSTEM_JOB.socialTokens]: z.strictObject({}),
  [SYSTEM_JOB.reportsScheduleSend]: z.strictObject({
    scheduleId: objectIdSchema,
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
  [SYSTEM_JOB.reportsExport]: z.strictObject({
    scope: z.strictObject({
      role: z.enum(['admin', 'advertiser', 'publisher']),
      userId: objectIdSchema,
    }),
    /** The report query (checked again with the report schema by the processor). */
    query: z.record(z.string(), z.unknown()),
    format: z.enum(['csv', 'xlsx']),
  }),
} satisfies Record<SystemJobName, z.ZodType>;
export type SystemJobData<N extends SystemJobName> = z.infer<(typeof systemJobSchemas)[N]>;

export const EMAIL_JOB = { send: 'email.send' } as const;
export const emailJobSchema = z.strictObject({
  emailLogId: objectIdSchema,
  /**
   * Template props, kept only in the job (Redis) until it is removed, never in the database.
   * The processor checks them again against the template schema.
   */
  props: z.record(z.string(), z.unknown()),
  /** Reply-To address, for example the sender of a contact form message (plan 08). */
  replyTo: emailSchema.optional(),
  /** Files to attach, read from storage when the email is sent (never kept in Redis). */
  attachments: z
    .array(
      z.strictObject({
        filename: z.string().min(1).max(120),
        bucket: z.enum(['public', 'private']),
        key: z.string().min(1).max(300),
        contentType: z.string().min(3).max(100),
      }),
    )
    .max(5)
    .optional(),
});
export type EmailJobData = z.infer<typeof emailJobSchema>;

// ---------- Queues ----------

/** Creates a queue with the project defaults. Tests pass their own connection and prefix. */
export function createQueue(
  name: QueueName,
  connection: ConnectionOptions,
  prefix: string = QUEUE_PREFIX,
): Queue {
  return new Queue(name, { connection, prefix, defaultJobOptions: DEFAULT_JOB_OPTIONS });
}

const queues = new Map<QueueName, Queue>();

/** The shared queue instance for `name` (created on first use). */
export function getQueue(name: QueueName): Queue {
  let queue = queues.get(name);
  if (!queue) {
    queue = createQueue(name, getBullConnection());
    queues.set(name, queue);
  }
  return queue;
}

/** Closes every queue created by `getQueue`. The shared connection is closed by `closeRedis`. */
export async function closeQueues(): Promise<void> {
  const open = [...queues.values()];
  queues.clear();
  await Promise.all(open.map((queue) => queue.close()));
}

// ---------- Typed enqueue helpers ----------

/** Adds a `system` job after validating its data. */
export async function enqueueSystemJob<N extends SystemJobName>(
  name: N,
  data: SystemJobData<N>,
  options?: JobsOptions,
  queue: Queue = getQueue(QUEUE.system),
): Promise<string> {
  const parsed = systemJobSchemas[name].parse(data);
  const job = await queue.add(name, parsed, options);
  return job.id as string;
}

/** Adds an `email` job after validating its data. Use `sendEmail` (FND-08) instead of calling this. */
export async function enqueueEmail(
  data: EmailJobData,
  options?: JobsOptions,
  queue: Queue = getQueue(QUEUE.email),
): Promise<string> {
  const parsed = emailJobSchema.parse(data);
  const job = await queue.add(EMAIL_JOB.send, parsed, options);
  return job.id as string;
}

// ---------- Billing (WAL-04) ----------

export const BILLING_JOB = { deliverInvoice: 'invoice.deliver' } as const;
export const billingJobSchema = z.strictObject({
  /** Invoice or credit note id. */
  documentId: objectIdSchema,
  kind: z.enum(['invoice', 'credit_note']),
});
export type BillingJobData = z.infer<typeof billingJobSchema>;

/** Queues making the PDF and emailing it. jobId = document id, so it is queued only once. */
export async function enqueueBilling(
  data: BillingJobData,
  queue: Queue = getQueue(QUEUE.billing),
): Promise<string> {
  const parsed = billingJobSchema.parse(data);
  const job = await queue.add(BILLING_JOB.deliverInvoice, parsed, {
    jobId: `${parsed.kind}-${parsed.documentId}`,
  });
  return job.id as string;
}

// ---------- Media (CRE-02) ----------

export const MEDIA_JOB = { processVideo: 'media.processVideo' } as const;
export const mediaJobSchema = z.strictObject({
  adId: objectIdSchema,
  /** `live` = the ad's own video; `pending` = the video in a change waiting for review. */
  target: z.enum(['live', 'pending']),
  /** The file this job was queued for; the job does nothing if the ad has another file by then. */
  key: z.string().min(1).max(300),
});
export type MediaJobData = z.infer<typeof mediaJobSchema>;

/** Queues the check of one uploaded video. jobId = ad + file, so a file is processed once. */
export async function enqueueMedia(
  data: MediaJobData,
  queue: Queue = getQueue(QUEUE.media),
): Promise<string> {
  const parsed = mediaJobSchema.parse(data);
  const job = await queue.add(MEDIA_JOB.processVideo, parsed, {
    jobId: `video-${parsed.adId}-${parsed.key.replace(/[^A-Za-z0-9]/g, '_')}`,
    attempts: 3,
  });
  return job.id as string;
}

// ---------- Ad events (TRK-01, plan 07 G10) ----------

export const EVENTS_JOB = { process: 'events.process' } as const;
export const TRACKED_EVENT_TYPES = [
  'rendered',
  'viewable',
  'click',
  'video_start',
  'video_q25',
  'video_q50',
  'video_q75',
  'video_complete',
  'video_view',
  'video_skip',
  'video_mute',
  'video_unmute',
  'ad_close',
] as const;
export const eventsJobSchema = z.strictObject({
  events: z
    .array(
      z.strictObject({
        /** Signed ad token from the request answer. */
        token: z.string().min(10).max(2_000),
        type: z.enum(TRACKED_EVENT_TYPES),
        /** Seconds watched (video_view). */
        watched: z.number().min(0).max(3_600).optional(),
        /** Click redirect only: the id added to the landing URL (CNV-02). */
        clickId: z
          .string()
          .regex(/^[A-Za-z0-9_-]{16,32}$/)
          .optional(),
      }),
    )
    .min(1)
    .max(20),
  /** Visitor IP: kept only in the job (Redis) until processed; events store a keyed hash. */
  ip: z.string().min(1).max(64),
  userAgent: z.string().max(500),
  /** Page URL host, for the domain check. */
  pageDomain: z.string().max(253).nullable(),
  /** Bot signals from the tag. */
  webdriver: z.boolean(),
  headless: z.boolean(),
  /** When the API received them (ms). */
  receivedAt: z.number().int(),
  /**
   * True for views that came before their impression was stored and were looked at again a few
   * seconds later (plan 14 review M3): if the impression is still missing, they are invalid.
   */
  waitedForImpression: z.boolean().optional(),
  /**
   * Events from the SDK's `/ad/v1/app/events` (plan 15 R14). The processor checks them against
   * app tokens (R15): the bundle, and the install (`installKey` = the person key, worked out on
   * the server from the install id, which is never queued or stored).
   */
  channel: z.literal('app').optional(),
  appBundle: z.string().max(255).optional(),
  installKey: z.string().max(64).optional(),
  /** The SDK's emulator (F2) and root or jailbreak (F4) signals. */
  emulator: z.boolean().optional(),
  rooted: z.boolean().optional(),
});
export type EventsJobData = z.infer<typeof eventsJobSchema>;

/** How long views that came before their impression wait for it (another job may hold it). */
export const EVENTS_IMPRESSION_WAIT_MS = 5_000;

/** Queues a batch of events. No retries of the HTTP request: the answer is always 204. */
export async function enqueueEvents(
  data: EventsJobData,
  queue: Queue = getQueue(QUEUE.events),
  delayMs = 0,
): Promise<string> {
  const parsed = eventsJobSchema.parse(data);
  const job = await queue.add(EVENTS_JOB.process, parsed, {
    ...(delayMs > 0 ? { delay: delayMs } : {}),
    attempts: 3,
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 86_400 },
  });
  return job.id as string;
}

// ---------- Conversions (CNV-02, plan 12 C5, C6) ----------

export const CONVERSIONS_JOB = { process: 'conversions.process' } as const;
/** Tries to find the click: it may still be in the events queue for a few seconds. */
export const CONVERSION_ATTEMPTS = 4;
export const conversionsJobSchema = z.strictObject({
  goalKey: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/),
  clickId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{16,32}$/)
    .optional(),
  valuePaise: z.number().int().min(0).optional(),
  /** Keyed hash of the shop's order id (never the order id itself). */
  orderHash: z.string().max(64).optional(),
  source: z.enum(['script', 'pixel', 'postback']),
  /** When the API received it (ms). */
  receivedAt: z.number().int(),
  /**
   * Random id made when the call is queued, the same on every retry of the job: the dedupe key of
   * an `every` goal without an order id, so a retry never counts twice (review L3).
   */
  nonce: z
    .string()
    .regex(/^[A-Za-z0-9_-]{16,32}$/)
    .optional(),
});
export type ConversionsJobData = z.infer<typeof conversionsJobSchema>;

/** Queues one conversion call. Retries (with a short backoff) give the click time to arrive. */
export async function enqueueConversion(
  data: ConversionsJobData,
  queue: Queue = getQueue(QUEUE.conversions),
): Promise<string> {
  const parsed = conversionsJobSchema.parse(data);
  const job = await queue.add(CONVERSIONS_JOB.process, parsed, {
    attempts: CONVERSION_ATTEMPTS,
    backoff: { type: 'fixed', delay: 3_000 },
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 86_400 },
  });
  return job.id as string;
}

// ---------- AI review notes (AIA-04, plan 16 A11) ----------

export const AI_JOB = { review: 'ai.review' } as const;
export const aiReviewJobSchema = z.strictObject({ adId: objectIdSchema });
export type AiReviewJobData = z.infer<typeof aiReviewJobSchema>;

/** How long a review note waits after the last submit or edit of an ad (coalescing). */
export const AI_REVIEW_DELAY_MS = 60_000;

/**
 * Queues an AI note for an ad that went to review, 60 s later, at most one waiting per ad
 * (BullMQ deduplication in debounce mode: `ttl` = the delay, `extend`, `replace`). While the
 * job is still delayed, another submit or edit of the same ad replaces it and starts the 60 s
 * again, so a burst of edits costs one note, about the last version. Once the job has started
 * (or the ttl has passed) a new add makes a new job; the review then skips a version that already
 * has its note (`already_done`) and never stores a note about a version that changed meanwhile.
 */
export async function enqueueAiReview(
  data: AiReviewJobData,
  queue: Queue = getQueue(QUEUE.ai),
): Promise<string> {
  const parsed = aiReviewJobSchema.parse(data);
  const job = await queue.add(AI_JOB.review, parsed, {
    delay: AI_REVIEW_DELAY_MS,
    deduplication: {
      id: `ai-review-${parsed.adId}`,
      ttl: AI_REVIEW_DELAY_MS,
      extend: true,
      replace: true,
    },
    attempts: 2,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { age: 86_400, count: 1_000 },
  });
  return job.id as string;
}
