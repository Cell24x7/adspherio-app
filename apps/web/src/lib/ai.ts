/**
 * AI assistant in the web app (M14, plan 16 A9–A12): query keys, the advertiser's AI status,
 * labels, plain error messages and US-dollar amounts. Every AI output is shown as a suggestion.
 */
import {
  AI_POLICY_CATEGORIES,
  USD_MICROS_PER_CENT,
  type AiFeature,
  type AiGoal,
  type AiLanguage,
  type AiResult,
  type AiReviewVerdict,
  type AiStatus,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';

export const aiKeys = {
  status: ['advertiser', 'ai', 'status'] as const,
  admin: ['admin', 'ai'] as const,
  settings: ['admin', 'ai', 'settings'] as const,
  usage: (range: { from: string; to: string }) => ['admin', 'ai', 'usage', range] as const,
  agreement: (weeks: number) => ['admin', 'ai', 'agreement', weeks] as const,
};

/** Whether the AI buttons show, test mode, and today's use (advertisers only). */
export function useAiStatus() {
  return useQuery({
    queryKey: aiKeys.status,
    queryFn: () => apiRequest<AiStatus>('/advertiser/ai/status'),
    staleTime: 60_000,
    meta: { silent: true },
  });
}

/** True when the advertiser may ask for suggestions now (the switch is on). */
export const aiAvailable = (status: AiStatus | undefined) => status?.enabled === true;

/** True when today's requests are used up. */
export const aiUsedUp = (status: AiStatus | undefined) =>
  status !== undefined && status.usedToday >= status.dailyLimit;

/** "12 of 50 left today". */
export function aiLeftText(status: AiStatus | undefined): string {
  if (!status) return '';
  const left = Math.max(0, status.dailyLimit - status.usedToday);
  return `${left.toString()} of ${status.dailyLimit.toString()} suggestions left today`;
}

export const AI_LANGUAGE_OPTIONS: { value: AiLanguage; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'hinglish', label: 'Hinglish' },
];

export const AI_GOAL_OPTIONS: { value: AiGoal; label: string; hint: string }[] = [
  { value: 'visits', label: 'Visits', hint: 'People come to the shop or the website' },
  { value: 'calls', label: 'Calls', hint: 'People call or message you' },
  { value: 'sales', label: 'Sales', hint: 'People buy online' },
  { value: 'awareness', label: 'Awareness', hint: 'More people know the name' },
];

export const AI_FEATURE_LABELS: Record<AiFeature, string> = {
  ad_text: 'Ad text',
  targeting: 'Targeting',
  review: 'Review notes',
};

export const AI_RESULT_LABELS: Record<AiResult, string> = {
  ok: 'Answered',
  refused: 'Declined by the AI',
  invalid: 'Unusable answer',
  error: 'Error',
  limited: 'Stopped by a limit',
};

export const AI_VERDICT_LABELS: Record<AiReviewVerdict, string> = {
  looks_ok: 'Looks OK',
  needs_attention: 'Needs attention',
};

export const aiCategoryLabel = (key: string) =>
  AI_POLICY_CATEGORIES.find((item) => item.key === key)?.label ?? key.replace(/_/g, ' ');

/** A title and a plain message for a failed AI request (switch off, limits, errors). */
export function aiErrorInfo(error: unknown): { title: string; message: string } {
  if (error instanceof ApiError) {
    if (error.status === 429) return { title: 'Limit reached', message: error.message };
    if (error.status === 403)
      return { title: 'AI suggestions are switched off', message: error.message };
    if (error.status === 400) return { title: 'Check the details', message: error.message };
  }
  return { title: 'No suggestions right now', message: errorMessage(error) };
}

// --- US dollars (AI costs; whole micros and cents, never floats) ---

const groups = new Intl.NumberFormat('en-US');

/** "$1,234.56" from whole US cents. */
export function usdFromCents(cents: number): string {
  const whole = Math.trunc(cents);
  const sign = whole < 0 ? '-' : '';
  const abs = Math.abs(whole);
  const dollars = Math.floor(abs / 100);
  const rest = abs % 100;
  return `${sign}$${groups.format(dollars)}.${rest.toString().padStart(2, '0')}`;
}

/** "$0.42" from whole micros (1 cent = 10,000 micros); "under $0.01" for a little more than 0. */
export function usdFromMicros(micros: number): string {
  const cents = Math.round(micros / USD_MICROS_PER_CENT);
  if (cents === 0 && micros > 0) return 'under $0.01';
  return usdFromCents(cents);
}

/** Parses "50", "50.5" or "1,250.75" dollars into whole cents; null when it is not an amount. */
export function centsFromDollarText(text: string): number | null {
  const match = /^\s*\$?\s*(\d{1,7}(?:,\d{3})*|\d+)(?:\.(\d{0,2}))?\s*$/.exec(text);
  if (!match) return null;
  const dollars = Number(match[1]!.replace(/,/g, ''));
  const cents = Number((match[2] ?? '').padEnd(2, '0'));
  const total = dollars * 100 + cents;
  return Number.isSafeInteger(total) ? total : null;
}

/** "50.00" for an input box, from whole cents. */
export const dollarTextFromCents = (cents: number) => usdFromCents(cents).replace(/[$,]/g, '');

/** Spent share of the budget in whole basis points (10,000 = all of it). */
export function spentBps(spentMicros: number, budgetCents: number): number | null {
  const budgetMicros = budgetCents * USD_MICROS_PER_CENT;
  if (budgetMicros <= 0) return null;
  return Math.floor((spentMicros * 10_000) / budgetMicros);
}

/** "42.5%" from basis points. */
export const percentFromBps = (bps: number | null) =>
  bps === null ? '—' : `${(bps / 100).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
