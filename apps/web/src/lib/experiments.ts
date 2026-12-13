/**
 * A/B testing in the web app (ABT-04, plan 13 D12, D13): query keys, hooks, labels, the start
 * form's ad rules and the plain sentences. The API is /api/v1/advertiser/…/experiments and
 * /api/v1/admin/campaigns/:id/experiments (read only).
 */
import {
  OPEN_EXPERIMENT_STATUSES,
  experimentSentence,
  type AdFormat,
  type AdInfo,
  type ExperimentApplySkipReason,
  type ExperimentDto,
  type ExperimentGoal,
  type ExperimentResultsDto,
  type ExperimentStatus,
  type ExperimentStopReason,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { ApiError, apiRequest } from '@/lib/api/client';
import { adminCampaignKeys, campaignKeys } from '@/lib/campaigns';

/** Live numbers refresh this often while a test is open (the API computes them on each read). */
export const RESULTS_REFRESH_MS = 60_000;

export const experimentKeys = {
  /** Under the campaign's key, so campaign changes refresh the tests too. */
  advertiser: (campaignId: string) => [...campaignKeys.one(campaignId), 'experiments'] as const,
  admin: (campaignId: string) => [...adminCampaignKeys.all, 'experiments', campaignId] as const,
};

export const isOpenExperiment = (status: ExperimentStatus) =>
  OPEN_EXPERIMENT_STATUSES.includes(status);

/** The campaign's tests, newest first; refreshed every minute while one is open. */
export function useCampaignExperiments(campaignId: string, admin = false) {
  return useQuery({
    queryKey: admin ? experimentKeys.admin(campaignId) : experimentKeys.advertiser(campaignId),
    queryFn: () =>
      apiRequest<ExperimentDto[]>(
        admin
          ? `/admin/campaigns/${campaignId}/experiments`
          : `/advertiser/campaigns/${campaignId}/experiments`,
      ),
    refetchInterval: (query) =>
      query.state.data?.some((item) => isOpenExperiment(item.status)) ? RESULTS_REFRESH_MS : false,
  });
}

/** What each goal compares, in plain words; `trials` and `successes` name the table columns. */
export const GOAL_INFO: Record<
  ExperimentGoal,
  { label: string; hint: string; trials: string; successes: string }
> = {
  ctr: {
    label: 'Click rate (CTR)',
    hint: 'Clicks out of impressions',
    trials: 'Impressions',
    successes: 'Clicks',
  },
  view_rate: {
    label: 'View rate',
    hint: 'Video views out of video starts',
    trials: 'Video starts',
    successes: 'Video views',
  },
  conversion_rate: {
    label: 'Conversion rate',
    hint: 'Clicks that led to a conversion, out of all clicks',
    trials: 'Clicks',
    successes: 'Converted clicks',
  },
};

export const STOP_REASON_LABELS: Record<ExperimentStopReason, string> = {
  advertiser: 'You stopped it.',
  variant_rejected: 'An ad in the test was not approved after a change.',
  variant_archived: 'An ad in the test was removed.',
  campaign_completed: 'The campaign ended.',
  campaign_stopped: 'The campaign was stopped.',
  no_servable_variant:
    'None of its ads could be shown for a day, so the campaign was not delivering.',
};

/** Why auto-apply did not pause the losing ads; the winner can still be applied by hand. */
export const APPLY_SKIP_LABELS: Record<ExperimentApplySkipReason, string> = {
  winner_not_running:
    'The other ads were not paused because the winning ad was not running then. Make sure it runs, then apply the winner.',
  traffic_reversed:
    'The other ads were not paused because some traffic of this test was found invalid in the last day. Check the numbers, then apply the winner if you agree.',
};

/**
 * The status badge key of an ad: who paused it, when it is paused (plan 13 D11). Ads that lost an
 * A/B test show "Paused by A/B test".
 */
export function adStatusKey(ad: Pick<AdInfo, 'status' | 'pausedBy'>): string {
  if (ad.status !== 'paused') return ad.status;
  if (ad.pausedBy === 'experiment') return 'paused_by_experiment';
  if (ad.pausedBy === 'admin') return 'paused_by_admin';
  return 'paused';
}

/** Banner sizes as a stable key ("300x250,728x90"), as the API compares them. */
export const adSizesKey = (ad: Pick<AdInfo, 'banners'>) =>
  [...new Set(ad.banners.map((banner) => banner.size))].sort().join(',');

const sizesText = (ad: Pick<AdInfo, 'banners'>) =>
  adSizesKey(ad).replace(/x/g, '×').replace(/,/g, ', ');

/** Why an ad cannot run in a test on its own (D3); null when it can. */
export function adNotTestableReason(ad: AdInfo, campaignFormat: AdFormat): string | null {
  if (ad.adminHold) return 'Paused by Adspherio.';
  if (ad.format !== campaignFormat) return 'A different format from the campaign.';
  switch (ad.status) {
    case 'approved':
      break;
    case 'paused':
      return ad.pausedBy === 'experiment'
        ? 'Paused by an earlier A/B test. Resume it on the Ads tab to use it.'
        : 'Paused. Resume it on the Ads tab to use it.';
    case 'pending_review':
      return 'Waiting for review.';
    case 'rejected':
      return 'Not approved.';
    case 'draft':
      return 'Not sent for review yet.';
    default:
      return 'Only approved, running ads can be tested.';
  }
  if (ad.format === 'video' && ad.video?.processing !== 'ready')
    return 'The video is still being checked.';
  return null;
}

/**
 * Why an ad cannot be picked now: its own reason, a size other than Ad A's, or the 3-ad limit.
 * `selected` are the chosen ad ids in label order.
 */
export function adPickReason(
  ad: AdInfo,
  campaignFormat: AdFormat,
  selected: readonly string[],
  ads: readonly AdInfo[],
  max: number,
): string | null {
  const own = adNotTestableReason(ad, campaignFormat);
  if (own) return own;
  if (selected.includes(ad.id)) return null;
  const first = ads.find((item) => item.id === selected[0]);
  if (first && ad.format === 'banner' && adSizesKey(ad) !== adSizesKey(first))
    return `Sizes ${sizesText(ad)}; Ad A has ${sizesText(first)}. Ads in a test need the same sizes.`;
  if (selected.length >= max) return `A test compares at most ${max.toString()} ads.`;
  return null;
}

/** At least two testable ads share the same sizes (else no test can start). */
export function hasTestablePair(ads: readonly AdInfo[], campaignFormat: AdFormat): boolean {
  const counts = new Map<string, number>();
  for (const ad of ads) {
    if (adNotTestableReason(ad, campaignFormat)) continue;
    const key = ad.format === 'banner' ? adSizesKey(ad) : 'video';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.values()].some((count) => count >= 2);
}

/**
 * API field errors of the start form, on the form's fields. `adIds.N` errors go on the ad list
 * with the ad's name; rule errors keep the API's main message, which says what is wrong.
 */
export function startFormErrors(
  error: unknown,
  adName: (index: number) => string | undefined,
): { field: 'name' | 'adIds' | 'goal' | 'conversionGoalId' | 'minImpressions'; message: string }[] {
  if (!(error instanceof ApiError) || !error.details.length) return [];
  const generic = error.message === 'Some fields are invalid';
  const out: ReturnType<typeof startFormErrors> = [];
  for (const detail of error.details) {
    const [head, index] = detail.path.split('.');
    let text = detail.message;
    if (head === 'adIds' && index !== undefined) {
      const name = adName(Number(index));
      if (name && !text.includes(name)) text = `${name}: ${text}`;
    }
    const message = generic ? text : `${error.message}. ${text}`;
    if (
      head === 'name' ||
      head === 'adIds' ||
      head === 'goal' ||
      head === 'conversionGoalId' ||
      head === 'minImpressions'
    )
      out.push({ field: head, message });
  }
  return out;
}

const percentFormat = (digits: number) =>
  new Intl.NumberFormat('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });

/** A rate as a percentage with two decimals ("0.35%"); "—" with no data. */
export const rateText = (rate: number | null) =>
  rate === null ? '—' : `${percentFormat(2).format(rate * 100)}%`;

/** Uplift with a sign, so colour is never the only signal ("+23%", "−5%"). */
export function upliftText(uplift: number | null): string {
  if (uplift === null) return '—';
  const value = Math.round(uplift * 100);
  if (value === 0) return '0%';
  return value > 0 ? `+${value.toString()}%` : `−${Math.abs(value).toString()}%`;
}

export const confidenceText = (percent: number) => `${percentFormat(1).format(percent)}%`;

/** The confidence needed per comparison after the Bonferroni correction ("95%", "97.5%"). */
export const neededConfidenceText = (alpha: number) => confidenceText((1 - alpha) * 100);

/**
 * The plain sentences of D12 for these numbers: the leader against each other ad, once every ad
 * has the minimum sample. Empty before that or with no single leader.
 */
export function resultSentences(goal: ExperimentGoal, results: ExperimentResultsDto): string[] {
  if (!results.minimumReached || !results.leaderAdId) return [];
  const leader = results.variants.find((variant) => variant.adId === results.leaderAdId);
  if (!leader) return [];
  return results.comparisons.map((comparison) =>
    experimentSentence({
      goal,
      leaderLabel: leader.label,
      otherLabel: comparison.label,
      uplift: comparison.uplift,
      confidencePercent: comparison.confidencePercent,
    }),
  );
}
