/**
 * Review helper (AIA-04, plan 16 A11): an AI note on the version of an ad waiting for review,
 * and the agreement between the note and the reviewer's decision.
 *
 * The note: the deterministic policy check's findings (`rule` flags) plus the model's verdict and
 * flags (`ai`), from the ad's texts, category and landing page text (no images, no advertiser
 * details). `needs_attention` when either finds something. Test mode: the rule flags and a fixed
 * summary. Never shown to the advertiser; the reviewer decides as before.
 *
 * Versions: a note is about one exact version of the reviewed fields (texts, landing URL,
 * category, creative files), identified by `reviewRevision` (a hash of them). An advertiser can
 * edit an ad that waits for review without a new `submittedAt`, so the time alone cannot tell
 * versions apart. A note is stored only if the ad still has that revision when the answer comes
 * (checked and written without a gap: the write requires the `updatedAt` that was read); the
 * edit queues a note for the new version. `current` and the agreement count compare revisions.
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
import { createHash } from 'node:crypto';

import { Types } from 'mongoose';
import { z } from 'zod';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';
import { AdModel, type Ad } from '@/modules/ads/ad.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { getSettings } from '@/modules/settings/settings.service';

import { AI_USAGE_TTL_DAYS } from './aiUsage.model';
import { AiReviewOutcomeModel } from './aiReviewOutcome.model';
import { AI_MAX_TOKENS, callAi, isTestMode, recordTestModeUsage } from './client';
import { landingPageText } from './landing';
import { admitReview } from './limits';
import { checkPolicy, dataText } from './policy';
import { PROMPTS } from './prompts';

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

type AdDoc = Ad & { createdAt?: Date; updatedAt?: Date };
type StoredReview = NonNullable<Ad['aiReview']>;

/** The version waiting for review: the ad itself, or its pending change. Null when none. */
export function versionInReview(ad: AdDoc) {
  if (ad.status === AdStatus.PendingReview && ad.submittedAt)
    return {
      change: false,
      submittedAt: ad.submittedAt,
      banners: ad.banners,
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
      banners: ad.pendingChange.banners,
      native: ad.pendingChange.native,
      video: ad.pendingChange.video,
      altText: ad.altText,
      landingUrl: ad.pendingChange.landingUrl,
      categorySlug: ad.pendingChange.categorySlug,
    };
  return null;
}

type Version = NonNullable<ReturnType<typeof versionInReview>>;

const fileKey = (file: { key?: string | null } | null | undefined) => file?.key ?? null;

/**
 * The review revision of a version: a hash of everything the note looks at or the reviewer
 * judges (format, texts, landing URL, category, creative files). Any edit changes it.
 */
export function reviewRevision(ad: Pick<AdDoc, 'format'>, version: Version): string {
  const native = version.native;
  const video = version.video;
  const fields = {
    format: ad.format,
    change: version.change,
    landingUrl: version.landingUrl,
    categorySlug: version.categorySlug,
    altText: version.altText ?? null,
    banners: (version.banners ?? []).map((banner) => [banner.sizeKey, fileKey(banner.file)]),
    native: native
      ? {
          headline: native.headline,
          body: native.body,
          brandName: native.brandName,
          ctaKey: native.ctaKey,
          image: fileKey(native.image?.file),
          squareImage: fileKey(native.squareImage?.file),
          logo: fileKey(native.logo?.file),
        }
      : null,
    video: video
      ? {
          file: fileKey(video.file),
          ctaText: video.ctaText ?? null,
          companion: fileKey(video.companionBanner?.file),
        }
      : null,
  };
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);
}

/** The ad's texts, labelled, for the prompt and the policy check. */
function adTexts(ad: AdDoc, version: Version) {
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

/** Times the store step re-reads the ad when an unrelated write came in between. */
const STORE_TRIES = 3;

/**
 * Stores the note only if the ad still has the revision the note is about: the ad is read, its
 * revision compared, and the note written with a filter on the `updatedAt` that was read (every
 * ad write through the model changes it), so nothing can change the ad in between.
 */
async function storeIfStillCurrent(
  adId: string,
  revision: string,
  review: StoredReview,
): Promise<'stored' | 'changed_meanwhile'> {
  for (let attempt = 0; attempt < STORE_TRIES; attempt++) {
    const ad = await AdModel.findById(adId).lean<AdDoc>();
    const version = ad ? versionInReview(ad) : null;
    if (!ad || !version || reviewRevision(ad, version) !== revision) return 'changed_meanwhile';
    // Straight to the collection: a note changes nothing the ad server uses, so no snapshot
    // rebuild (the model's write hook would publish one), and `updatedAt` stays as it is.
    const result = await AdModel.collection.updateOne(
      {
        _id: new Types.ObjectId(adId),
        updatedAt: ad.updatedAt ?? null,
        [version.change ? 'pendingChange.submittedAt' : 'submittedAt']: version.submittedAt,
      },
      { $set: { aiReview: review } },
    );
    if (result.matchedCount === 1) return 'stored';
  }
  return 'changed_meanwhile';
}

/**
 * Makes the note for an ad waiting for review and stores it on the ad (only if that version is
 * still the one in review). Returns what happened, for the job log. `signal` aborts the Claude
 * API call (the job's time limit).
 */
export async function runAiReview(
  adId: string,
  now = new Date(),
  options: { signal?: AbortSignal } = {},
): Promise<{ status: string }> {
  const ad = await AdModel.findById(adId).lean<AdDoc>();
  if (!ad) return { status: 'missing' };
  const version = versionInReview(ad);
  if (!version) return { status: 'not_in_review' };
  const revision = reviewRevision(ad, version);
  if (ad.aiReview?.revision === revision) return { status: 'already_done' };
  const business = await getSettings('business');
  if (!business.aiEnabled) return { status: 'disabled' };
  const testMode = isTestMode();
  const limit = await admitReview(ad.advertiserId.toString(), now);
  if (limit) return { status: limit === 'monthly_budget' ? 'budget_reached' : limit };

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
      maxTokens: AI_MAX_TOKENS,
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
      ...(options.signal ? { signal: options.signal } : {}),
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
    revision,
    at: now,
  } as StoredReview;
  return { status: await storeIfStillCurrent(adId, revision, review) };
}

/** True when the ad's note is about the version waiting for review now. */
function noteIsCurrent(ad: AdDoc): boolean {
  const version = versionInReview(ad);
  return (
    version !== null &&
    ad.aiReview?.revision !== undefined &&
    ad.aiReview.revision !== null &&
    ad.aiReview.revision === reviewRevision(ad, version)
  );
}

/** The note for the admin screens, or null. `current` = about the version in review now. */
export function aiReviewInfo(ad: AdDoc): AiReviewInfo | null {
  if (!ad.aiReview) return null;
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
    current: noteIsCurrent(ad),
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
    if (!ad.aiReview || !version || !noteIsCurrent(ad)) return;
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
