/**
 * Review helper (AIA-04, plan 16 A11): an AI note on the version of an ad waiting for review,
 * and the agreement between the note and the reviewer's decision.
 *
 * The note: the deterministic policy check's findings (`rule` flags) plus the model's verdict and
 * flags (`ai`), from the ad's texts, category and landing page text (no images, no advertiser
 * details). `needs_attention` when either finds something. Test mode: the rule flags and a fixed
 * summary. Never shown to the advertiser; the reviewer decides as before.
 */
import {
  AI_POLICY_CATEGORY_KEYS,
  AdFormat,
  AdStatus,
  AiFeature,
  AiReviewVerdict,
  adTextSchema,
  istDayKey,
  istDayOfWeek,
  nativeCtaLabel,
  type AiReviewFlagInfo,
  type AiReviewInfo,
} from '@adspherio/shared';
import { Types } from 'mongoose';
import { z } from 'zod';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';
import { AdModel, type Ad } from '@/modules/ads/ad.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { getSettings } from '@/modules/settings/settings.service';

import { AI_USAGE_TTL_DAYS } from './aiUsage.model';
import { AiReviewOutcomeModel } from './aiReviewOutcome.model';
import { callAi, isTestMode, recordTestModeUsage } from './client';
import { landingPageText } from './landing';
import { budgetReached } from './limits';
import { checkPolicy, dataText } from './policy';
import { PROMPTS } from './prompts';
import { recordUsage } from './usage';

const DAY_MS = 86_400_000;
const MAX_FLAGS = 6;

/** The answer's shape for structured output (types and enums only). */
export const REVIEW_WIRE_SCHEMA = z.object({
  verdict: z.enum(AiReviewVerdict),
  flags: z.array(z.object({ category: z.enum(AI_POLICY_CATEGORY_KEYS), reason: z.string() })),
  summary: z.string(),
});

const reasonSchema = adTextSchema(2, 300);
const summarySchema = adTextSchema(2, 400);

type AdDoc = Ad & { createdAt?: Date };
type StoredReview = NonNullable<Ad['aiReview']>;

/** The version waiting for review: the ad itself, or its pending change. Null when none. */
export function versionInReview(ad: AdDoc) {
  if (ad.status === AdStatus.PendingReview && ad.submittedAt)
    return {
      change: false,
      submittedAt: ad.submittedAt,
      native: ad.native,
      video: ad.video,
      altText: ad.altText,
      landingUrl: ad.landingUrl,
      categorySlug: ad.categorySlug,
    };
  if ((ad.status === AdStatus.Approved || ad.status === AdStatus.Paused) && ad.pendingChange)
    return {
      change: true,
      submittedAt: ad.pendingChange.submittedAt,
      native: ad.pendingChange.native,
      video: ad.pendingChange.video,
      altText: ad.altText,
      landingUrl: ad.pendingChange.landingUrl,
      categorySlug: ad.pendingChange.categorySlug,
    };
  return null;
}

/** The ad's texts, labelled, for the prompt and the policy check. */
function adTexts(ad: AdDoc, version: NonNullable<ReturnType<typeof versionInReview>>) {
  const fields: [string, string][] = [];
  if (ad.format === AdFormat.Native && version.native) {
    fields.push(['Headline', version.native.headline]);
    fields.push(['Body', version.native.body]);
    fields.push(['Brand name', version.native.brandName]);
    fields.push(['Button', nativeCtaLabel(version.native.ctaKey)]);
  }
  if (ad.format === AdFormat.Video && version.video?.ctaText)
    fields.push(['Button text', version.video.ctaText]);
  if (ad.format !== AdFormat.Native && version.altText)
    fields.push(['Image or video description', version.altText]);
  return fields;
}

export function reviewUserMessage(input: {
  format: string;
  fields: [string, string][];
  category: { slug: string; name: string; sensitive: boolean } | null;
  landing: { domain: string; text: string | null };
}): string {
  return [
    '<request>',
    'Task: write a review note on this ad for the reviewer.',
    `Ad format: ${input.format}`,
    input.category
      ? `Chosen category: ${input.category.name} (${input.category.slug})${input.category.sensitive ? ', a restricted category' : ''}`
      : 'Chosen category: unknown',
    `Landing page site: ${dataText(input.landing.domain, 100)}`,
    input.landing.text === null ? 'The landing page text could not be read.' : '',
    '</request>',
    '<data source="ad_text">',
    ...(input.fields.length
      ? input.fields.map(([label, value]) => `${label}: ${dataText(value, 300)}`)
      : ['(this ad has no text: an image or video only)']),
    '</data>',
    ...(input.landing.text === null
      ? []
      : [
          '<data source="landing_page">',
          dataText(input.landing.text, 6_000, { lines: true }),
          '</data>',
        ]),
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** The model's flags that pass the checks (category from the list, reason within limits). */
function acceptFlags(raw: readonly { category: string; reason: string }[]): AiReviewFlagInfo[] {
  const flags: AiReviewFlagInfo[] = [];
  for (const flag of raw) {
    const category = z.enum(AI_POLICY_CATEGORY_KEYS).safeParse(flag.category);
    const reason = reasonSchema.safeParse(flag.reason);
    if (!category.success || !reason.success) {
      logger.info('AI review flag dropped: field check');
      continue;
    }
    flags.push({ category: category.data, reason: reason.data, source: 'ai' });
  }
  return flags;
}

/**
 * Makes the note for an ad waiting for review and stores it on the ad (only if that version is
 * still the one in review). Returns what happened, for the job log.
 */
export async function runAiReview(adId: string, now = new Date()): Promise<{ status: string }> {
  const ad = await AdModel.findById(adId).lean<AdDoc>();
  if (!ad) return { status: 'missing' };
  const version = versionInReview(ad);
  if (!version) return { status: 'not_in_review' };
  if (ad.aiReview && ad.aiReview.forSubmittedAt.getTime() === version.submittedAt.getTime())
    return { status: 'already_done' };
  const business = await getSettings('business');
  if (!business.aiEnabled) return { status: 'disabled' };
  const testMode = isTestMode();
  if (await budgetReached(now)) {
    await recordUsage(
      {
        accountId: ad.advertiserId,
        role: 'system',
        feature: AiFeature.Review,
        model: env.AI_MODEL,
        testMode,
        result: 'limited',
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsdMicros: 0,
        latencyMs: 0,
        reason: 'monthly_budget',
      },
      now,
    );
    return { status: 'budget_reached' };
  }

  const fields = adTexts(ad, version);
  const ruleFlags: AiReviewFlagInfo[] = checkPolicy(
    fields.map(([, value]) => value),
    { categorySlug: version.categorySlug },
  ).map((issue) => ({ ...issue, source: 'rule' }));

  let verdict: AiReviewVerdict;
  let aiFlags: AiReviewFlagInfo[] = [];
  let summary: string | null;
  if (testMode) {
    verdict = ruleFlags.length ? AiReviewVerdict.NeedsAttention : AiReviewVerdict.LooksOk;
    summary = 'Test mode: a sample note from the automatic text checks only, not from the AI.';
    await recordTestModeUsage(AiFeature.Review, ad.advertiserId, 'system', 'ok', now);
  } else {
    const [category, landingText] = await Promise.all([
      CategoryModel.findOne({ slug: version.categorySlug }).select('slug name sensitive').lean(),
      landingPageText(version.landingUrl),
    ]);
    const outcome = await callAi({
      feature: AiFeature.Review,
      schema: REVIEW_WIRE_SCHEMA,
      effort: 'low',
      maxTokens: 8_000,
      user: reviewUserMessage({
        format: ad.format,
        fields,
        category: category
          ? { slug: category.slug, name: category.name, sensitive: category.sensitive }
          : null,
        landing: { domain: new URL(version.landingUrl).hostname, text: landingText },
      }),
      accountId: ad.advertiserId,
      role: 'system',
      now,
      accept: (output) => {
        const parsedSummary = summarySchema.safeParse(output.summary);
        return {
          verdict: output.verdict,
          flags: acceptFlags(output.flags),
          summary: parsedSummary.success ? parsedSummary.data : null,
        };
      },
    });
    // Refused, cut off or failed: no note (the reviewer works as before).
    if (outcome.result !== 'ok') return { status: outcome.result };
    verdict = outcome.output.verdict;
    aiFlags = outcome.output.flags;
    summary = outcome.output.summary;
  }
  const flags = [...ruleFlags, ...aiFlags].slice(0, MAX_FLAGS);
  if (flags.length > 0) verdict = AiReviewVerdict.NeedsAttention;
  const review: StoredReview = {
    verdict,
    flags,
    ...(summary ? { summary } : {}),
    testMode,
    model: env.AI_MODEL,
    promptVersion: PROMPTS.review.version,
    change: version.change,
    forSubmittedAt: version.submittedAt,
    at: now,
  } as StoredReview;
  // Straight to the collection: a note changes nothing the ad server uses, so no snapshot
  // rebuild (the model's write hook would publish one). Only if the version is still in review.
  const result = await AdModel.collection.updateOne(
    {
      _id: new Types.ObjectId(adId),
      [version.change ? 'pendingChange.submittedAt' : 'submittedAt']: version.submittedAt,
    },
    { $set: { aiReview: review } },
  );
  return { status: result.modifiedCount === 1 ? 'stored' : 'changed_meanwhile' };
}

/** The note for the admin screens, or null. `current` = about the version in review now. */
export function aiReviewInfo(ad: AdDoc): AiReviewInfo | null {
  if (!ad.aiReview) return null;
  const version = versionInReview(ad);
  return {
    verdict: ad.aiReview.verdict,
    flags: ad.aiReview.flags.map((flag) => ({
      category: flag.category,
      reason: flag.reason,
      source: flag.source,
    })),
    summary: ad.aiReview.summary ?? null,
    testMode: ad.aiReview.testMode,
    at: ad.aiReview.at.toISOString(),
    current:
      version !== null && version.submittedAt.getTime() === ad.aiReview.forSubmittedAt.getTime(),
  };
}

/** IST Monday of the week containing `date`, YYYY-MM-DD. */
export function istWeekStart(date: Date): string {
  const offset = (istDayOfWeek(date) + 6) % 7;
  return istDayKey(new Date(date.getTime() - offset * DAY_MS));
}

/**
 * Records the reviewer's decision against the AI note (A11), when the note is about the version
 * that was decided. Call with the ad as loaded before the decision. Never throws.
 */
export async function recordReviewOutcome(
  ad: AdDoc,
  decision: 'approved' | 'rejected',
  now = new Date(),
): Promise<void> {
  try {
    const version = versionInReview(ad);
    if (!ad.aiReview || !version) return;
    if (ad.aiReview.forSubmittedAt.getTime() !== version.submittedAt.getTime()) return;
    const agreed =
      (decision === 'approved' && ad.aiReview.verdict === AiReviewVerdict.LooksOk) ||
      (decision === 'rejected' && ad.aiReview.verdict === AiReviewVerdict.NeedsAttention);
    await AiReviewOutcomeModel.create({
      adId: ad._id,
      verdict: ad.aiReview.verdict,
      decision,
      agreed,
      testMode: ad.aiReview.testMode,
      change: version.change,
      decidedAt: now,
      week: istWeekStart(now),
      expiresAt: new Date(now.getTime() + AI_USAGE_TTL_DAYS * DAY_MS),
    });
  } catch (error) {
    logger.warn({ err: error }, 'AI review agreement could not be recorded');
  }
}
