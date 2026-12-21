/**
 * Plan 16 security review fixes (2026-12-15) that need no database and no Redis: landing page
 * extraction in linear time (H1), the review job's time limit and coalescing (M1, M3), the
 * policy check's text folding (L4), prices and the cost of failed calls (L3), review revisions
 * (M2). The usage log is a fake here; the database and Redis parts are in ai.test.ts.
 */
import Anthropic from '@anthropic-ai/sdk';
import { AdFormat, AdStatus, businessSettingsSchema } from '@adspherio/shared';
import type { Queue } from 'bullmq';
import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AI_JOB_TIMEOUT_MS,
  AiJobTimeoutError,
  withJobTimeout,
} from '@/jobs/processors/ai.processor';
import { AI_JOB, AI_REVIEW_DELAY_MS, enqueueAiReview } from '@/jobs/queues';
import {
  AI_MAX_RETRIES,
  AI_MAX_TOKENS,
  callAi,
  estimateInputTokens,
  setAiClientForTests,
} from '@/modules/ai/client';
import { LANDING_HTML_MAX, extractPageText, stripBlocks } from '@/modules/ai/landing';
import { accountMonthlyCapMicros } from '@/modules/ai/limits';
import { checkPolicy, policyText, redactContacts } from '@/modules/ai/policy';
import { AI_PRICES, HIGHEST_PRICE, costUsdMicros, priceOf } from '@/modules/ai/pricing';
import { PROMPTS } from '@/modules/ai/prompts';
import { reviewRevision, versionInReview } from '@/modules/ai/review.service';
import type { UsageRow } from '@/modules/ai/usage';
import type * as UsageModule from '@/modules/ai/usage';

const recorded: UsageRow[] = [];
vi.mock('@/modules/ai/usage', async (importOriginal) => ({
  ...(await importOriginal<typeof UsageModule>()),
  recordUsage: (row: UsageRow) => {
    recorded.push(row);
    return Promise.resolve();
  },
}));

const elapsed = (work: () => unknown) => {
  const started = performance.now();
  work();
  return performance.now() - started;
};

/** Best of five runs, so a busy CI runner does not decide the result. */
const bestOf5 = (work: () => unknown) =>
  Math.min(...Array.from({ length: 5 }, () => elapsed(work)));

/**
 * Linear time, judged by growth rather than by a fixed number of milliseconds (CI runners differ):
 * four times the input may take at most eight times as long. Linear work takes about four times,
 * quadratic sixteen, so a noisy runner cannot blur the two; a generous ceiling still catches a
 * catastrophic case.
 */
function expectLinear(make: (size: number) => string, work: (text: string) => unknown) {
  const size = 128 * 1024;
  work(make(1_000)); // warm up
  const small = bestOf5(() => work(make(size)));
  const large = bestOf5(() => work(make(size * 4)));
  expect(large, `${small.toFixed(1)} ms → ${large.toFixed(1)} ms`).toBeLessThan(
    Math.max(8 * small, 40),
  );
  expect(large).toBeLessThan(2_000);
}

// Many timed runs of large inputs: a slow CI runner needs more than the default 5 s per test.
describe('landing page text in linear time (H1)', { timeout: 30_000 }, () => {
  it('extracts a 512 KB hostile page quickly (it reads at most the first 100 KB)', () => {
    const half = 256 * 1024;
    const pages = [
      // Many `<` inside the title, never closed.
      `<html><head><title>${'<'.repeat(half * 2)}`,
      // An opened title full of `<a` (tag starts without an end).
      `<title>${'<a'.repeat(half)}`,
      // Long letter runs without an `@` (the old email regex was quadratic on these).
      `<p>${'a'.repeat(half * 2 - 10)}</p>`,
      // Many `a@` fragments.
      `<p>${'a@'.repeat(half)}</p>`,
      // Unclosed comments and script blocks over and over.
      '<!--<script>'.repeat(half / 6),
      // Paragraphs that open and never close.
      '<p>text '.repeat(half / 4),
      // A long digit run, emails and phone fragments in many short paragraphs.
      `${'<p>call 98765 43210 or mail a.b@c.de now, please</p>'.repeat(10_000)}`,
    ];
    for (const page of pages) {
      expect(page.length).toBeGreaterThanOrEqual(500 * 1024);
      let text = '';
      const ms = elapsed(() => {
        text = extractPageText(page);
      });
      // A quadratic pass would take seconds here; 1 s leaves room for a slow CI runner.
      expect(ms, page.slice(0, 20)).toBeLessThan(1_000);
      expect([...text].length).toBeLessThanOrEqual(6_000);
    }
  });

  it('removes contacts in linear time and keeps the email and phone patterns bounded', () => {
    const hostile: ((size: number) => string)[] = [
      (size) => 'a'.repeat(size),
      (size) => 'a@'.repeat(size / 2),
      (size) => `${'a'.repeat(100)}@${'b.'.repeat(Math.floor(size / 2.6))}`,
      (size) => '1'.repeat(size),
    ];
    for (const make of hostile) expectLinear(make, redactContacts);
    expect(redactContacts('Mail hello@shop.co.in or call +91 98765 43210')).toBe(
      'Mail [removed] or call [removed]',
    );
  });

  it('reads only the first 100 KB and still finds the main text', () => {
    const page = `<title>Shop</title>${' '.repeat(LANDING_HTML_MAX)}<p>Far below the first 100 KB of the page</p>`;
    expect(extractPageText(page)).toBe('Title: Shop');
  });

  it('extracts the same text as before from a normal page', () => {
    const page = [
      '<!DOCTYPE html><html><head><TITLE>Sweet Crumbs &amp; Co</TITLE>',
      '<meta property="og:description" content="Fallback">',
      '<META name="description" content="Eggless cakes in Pune">',
      '<script>var x = "<p>not this</p>";</script><style>p{}</style><!-- <p>nor this</p> -->',
      '</head><body><noscript><p>Turn on JavaScript please</p></noscript>',
      '<h1 class="big">Birthday <em>cakes</em></h1><h2>x</h2><h3>Same-day delivery</h3>',
      '<p>Order by 6 pm for next-day delivery, call 9876543210.</p>',
      '<ul><li><p>Chocolate truffle cake, 1 kg, &#8377;899</p></li></ul><p>Short</p>',
      '<svg><text>Inside an svg image</text></svg><p>Mail orders@sweetcrumbs.example any time</p>',
    ].join('');
    expect(extractPageText(page)).toBe(
      [
        'Title: Sweet Crumbs & Co',
        'Description: Eggless cakes in Pune',
        'Headings: Birthday cakes | Same-day delivery',
        'Order by 6 pm for next-day delivery, call [removed].',
        'Chocolate truffle cake, 1 kg, ₹899',
        'Mail [removed] any time',
      ].join('\n'),
    );
  });

  it('cuts to the limit after removing contacts, never leaving part of a number', () => {
    // Paragraphs of 999 and 995 characters: the phone number starts 4 characters before the
    // 6,000th character, so cutting first would leave "9876" behind.
    const paragraphs = [...Array<number>(5).fill(999), 995].map((size) => 'x'.repeat(size));
    const page = [...paragraphs, '9876543210 and more text'].map((p) => `<p>${p}</p>`).join('');
    const text = extractPageText(page, 6_000);
    expect([...text].length).toBe(6_000);
    expect(text).not.toMatch(/\d/);
    expect(text.endsWith('\n[rem')).toBe(true);
  });

  it('skips script, style and comments with indexOf, unclosed ones end the page', () => {
    expect(stripBlocks('a<script src="x">b</script >c<!--d-->e<scripts>f')).toBe('a c e<scripts>f');
    expect(stripBlocks('a<style>never closed <p>b</p>')).toBe('a ');
    expect(stripBlocks('a<!-- never closed')).toBe('a ');
    expect(stripBlocks('İstanbul <SCRIPT>x</SCRIPT> ok')).toBe('İstanbul   ok');
  });
});

describe('policy check text folding (L4)', () => {
  const categories = (text: string) => checkPolicy([text]).map((issue) => issue.category);

  it('sees through zero-width joiners, full-width and look-alike letters', () => {
    expect(categories('Buy a g‍un online')).toEqual(['prohibited_content']);
    expect(categories('Buy a g‌u​n online')).toEqual(['prohibited_content']);
    expect(categories('Buy a ｇｕｎ online')).toEqual(['prohibited_content']);
    expect(categories('Buy a 𝐠𝐮𝐧 online')).toEqual(['prohibited_content']);
    // Cyrillic а and о in Latin words.
    expect(categories('Guаrаnteed results')).toEqual(['misleading_claim']);
    expect(categories('Pure cоcaine')).toEqual(['prohibited_content']);
    expect(categories('Double yоur money')).toEqual(['scam']);
    // Full-width digits are digits.
    expect(categories('Call ９８７６５４３２１０')).toEqual(['contact_details']);
  });

  it('keeps Devanagari matching (joiners removed) and passes normal text', () => {
    expect(categories('शर्‍तिया इलाज')).toEqual(['misleading_claim']);
    expect(categories('ताज़ा केक, आज ही ऑर्डर करें')).toEqual([]);
    expect(categories('Fresh eggless cakes, order today')).toEqual([]);
    expect(categories('Café crème brûlée')).toEqual([]);
    expect(policyText('क्‍ष')).toBe('क्ष');
  });
});

describe('prices and the cost of failed calls (L3)', () => {
  beforeEach(() => {
    recorded.length = 0;
  });
  afterEach(() => setAiClientForTests(undefined));

  it('prices an unknown model at the highest known rate', () => {
    for (const price of Object.values(AI_PRICES)) {
      expect(HIGHEST_PRICE.input).toBeGreaterThanOrEqual(price.input);
      expect(HIGHEST_PRICE.output).toBeGreaterThanOrEqual(price.output);
      expect(HIGHEST_PRICE.cacheRead).toBeGreaterThanOrEqual(price.cacheRead);
      expect(HIGHEST_PRICE.cacheWrite).toBeGreaterThanOrEqual(price.cacheWrite);
    }
    expect(priceOf('claude-some-future-model')).toEqual(HIGHEST_PRICE);
    expect(priceOf('claude-opus-5-5')).toEqual(AI_PRICES['claude-opus-5-5']);
  });

  it('estimates input tokens on the high side (bytes / 3)', () => {
    expect(estimateInputTokens(['abc', 'abcd'])).toBe(3);
    // Devanagari: 3 bytes a character, about one token a character.
    expect(estimateInputTokens(['केक'])).toBe(3);
  });

  const call = (signal?: AbortSignal) =>
    callAi({
      feature: 'ad_text',
      schema: (() => {
        // Any Zod schema: the fake never parses.
        return businessSettingsSchema;
      })(),
      accept: () => null,
      effort: 'low',
      maxTokens: AI_MAX_TOKENS,
      user: 'Task: write ad text options.',
      accountId: new Types.ObjectId().toString(),
      role: 'advertiser',
      ...(signal ? { signal } : {}),
    });

  function failWith(error: unknown) {
    const seen: unknown[] = [];
    setAiClientForTests({
      beta: {
        messages: {
          parse: (_params, options) => {
            seen.push(options);
            return Promise.reject(error instanceof Error ? error : new Error(String(error)));
          },
        },
      },
    });
    return seen;
  }

  it('records an estimated cost for timeouts, lost connections and aborts, none for 5xx', async () => {
    const oneAttempt = costUsdMicros(
      {
        inputTokens: estimateInputTokens([PROMPTS.ad_text.system, 'Task: write ad text options.']),
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      AI_PRICES['claude-opus-5-5']!,
    );
    expect(oneAttempt).toBeGreaterThan(0);

    failWith(new Anthropic.APIConnectionTimeoutError());
    expect(await call()).toMatchObject({ result: 'error', reason: 'timeout' });
    expect(recorded.at(-1)).toMatchObject({
      result: 'error',
      reason: 'timeout',
      costUsdMicros: (AI_MAX_RETRIES + 1) * oneAttempt,
    });

    failWith(new Anthropic.APIConnectionError({ message: 'reset' }));
    await call();
    expect(recorded.at(-1)).toMatchObject({ reason: 'connection', costUsdMicros: oneAttempt });

    const controller = new AbortController();
    const seen = failWith(new Anthropic.APIUserAbortError());
    await call(controller.signal);
    expect(recorded.at(-1)).toMatchObject({ reason: 'aborted', costUsdMicros: oneAttempt });
    expect(seen[0]).toEqual({ signal: controller.signal });

    failWith(
      new Anthropic.InternalServerError(500, { type: 'error' }, 'server error', new Headers()),
    );
    await call();
    expect(recorded.at(-1)).toMatchObject({ reason: 'server_error', costUsdMicros: 0 });
  });

  it('never asks for more output than fits the timeout', async () => {
    failWith(new Error('not called'));
    await expect(
      callAi({
        feature: 'targeting',
        schema: businessSettingsSchema,
        accept: () => null,
        effort: 'medium',
        maxTokens: 12_000,
        user: 'x',
        accountId: null,
        role: 'advertiser',
      }),
    ).rejects.toThrow(/AI_MAX_TOKENS/);
  });
});

describe('review jobs: coalescing and the time limit (M1, M3)', () => {
  it('queues one delayed note per ad, a newer submit replacing a waiting one', async () => {
    const add = vi.fn((name: string, data: unknown, options: unknown) =>
      Promise.resolve({ id: 'job-1', name, data, options }),
    );
    const adId = new Types.ObjectId().toString();
    await enqueueAiReview({ adId }, { add } as unknown as Queue);
    await enqueueAiReview({ adId }, { add } as unknown as Queue);
    expect(add).toHaveBeenCalledTimes(2);
    for (const [name, data, options] of add.mock.calls) {
      expect(name).toBe(AI_JOB.review);
      expect(data).toEqual({ adId });
      expect(options).toMatchObject({
        delay: AI_REVIEW_DELAY_MS,
        deduplication: {
          id: `ai-review-${adId}`,
          ttl: AI_REVIEW_DELAY_MS,
          extend: true,
          replace: true,
        },
      });
      // No job id of its own: BullMQ ignores a second job with the same id, even a finished one.
      expect(options).not.toHaveProperty('jobId');
    }
    expect(AI_REVIEW_DELAY_MS).toBe(60_000);
  });

  it('aborts a stuck review job at its time limit', async () => {
    let aborted = false;
    const started = Date.now();
    await expect(
      withJobTimeout(
        (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
          }),
        100,
      ),
    ).rejects.toBeInstanceOf(AiJobTimeoutError);
    expect(aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await withJobTimeout(() => Promise.resolve('done'), 100)).toBe('done');
    // Above two 60 s attempts of the Claude API call.
    expect(AI_JOB_TIMEOUT_MS).toBeGreaterThan((AI_MAX_RETRIES + 1) * 60_000);
  });
});

describe('review revisions and account caps (M2, M3)', () => {
  const ad = (altText: string, extra: Record<string, unknown> = {}) =>
    ({
      _id: new Types.ObjectId(),
      format: AdFormat.Banner,
      status: AdStatus.PendingReview,
      submittedAt: new Date('2026-12-15T05:00:00Z'),
      banners: [
        {
          sizeKey: '300x250',
          file: { key: 'creatives/a.png', bucket: 'public', mime: 'image/png', bytes: 1 },
        },
      ],
      altText,
      landingUrl: 'https://sweetcrumbs.example/',
      categorySlug: 'food',
      ...extra,
    }) as unknown as Parameters<typeof versionInReview>[0];

  const revisionOf = (value: ReturnType<typeof ad>) =>
    reviewRevision(value, versionInReview(value)!);

  it('changes with any reviewed field, not with the time alone', () => {
    const base = revisionOf(ad('Fresh cakes'));
    expect(revisionOf(ad('Fresh cakes'))).toBe(base);
    expect(revisionOf(ad('Fresh cakes', { submittedAt: new Date() }))).toBe(base);
    expect(revisionOf(ad('Fresh cakes v2'))).not.toBe(base);
    expect(revisionOf(ad('Fresh cakes', { landingUrl: 'https://other.example/' }))).not.toBe(base);
    expect(revisionOf(ad('Fresh cakes', { categorySlug: 'alcohol' }))).not.toBe(base);
    expect(
      revisionOf(
        ad('Fresh cakes', {
          banners: [
            {
              sizeKey: '300x250',
              file: { key: 'creatives/b.png', bucket: 'public', mime: 'image/png', bytes: 1 },
            },
          ],
        }),
      ),
    ).not.toBe(base);
  });

  it('works out one account’s monthly cap as a share of the budget', () => {
    const business = businessSettingsSchema.parse({});
    expect(business.aiAccountMonthlyShareBps).toBe(2_000);
    expect(business.aiDailyReviewsPerAccount).toBe(20);
    // $50 × 20% = $10 = 10,000,000 micros.
    expect(accountMonthlyCapMicros(business)).toBe(10_000_000);
    expect(
      accountMonthlyCapMicros({
        ...business,
        aiMonthlyBudgetUsdCents: 333,
        aiAccountMonthlyShareBps: 3_333,
      }),
    ).toBe(Math.floor((333 * 10_000 * 3_333) / 10_000));
  });
});
