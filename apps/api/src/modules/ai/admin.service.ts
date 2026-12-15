/**
 * The admin AI page (plan 16 A7, A8, A11): the switch and limits, usage by day and feature, the
 * month's spend against the budget, and how often reviewers agree with the AI notes.
 */
import {
  istDayKey,
  istMonthKey,
  type AiAgreementWeek,
  type AiSettingsInfo,
  type AiStatus,
  type AiUsageReport,
  type AiUsageRow,
  type aiSettingsRequestSchema,
} from '@adspherio/shared';
import type { Model } from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import type { RequestContext } from '@/lib/requestContext';
import { getSettings, getSettingsGroup, updateSettings } from '@/modules/settings/settings.service';

import { AiReviewOutcomeModel } from './aiReviewOutcome.model';
import { AiUsageModel } from './aiUsage.model';
import { isTestMode } from './client';
import { usedToday } from './limits';
import { istWeekStart } from './review.service';
import { monthSpend } from './usage';

const DAY_MS = 86_400_000;

/** The AI settings. `isSuperAdmin`: whether the reader may raise the budget and the share. */
export async function getAiSettings(isSuperAdmin = false): Promise<AiSettingsInfo> {
  const group = await getSettingsGroup('business');
  return {
    aiEnabled: group.values.aiEnabled,
    aiDailyRequestsPerAccount: group.values.aiDailyRequestsPerAccount,
    aiMonthlyBudgetUsdCents: group.values.aiMonthlyBudgetUsdCents,
    aiAccountMonthlyShareBps: group.values.aiAccountMonthlyShareBps,
    aiDailyReviewsPerAccount: group.values.aiDailyReviewsPerAccount,
    canRaiseBudget: isSuperAdmin,
    version: group.version,
    testMode: isTestMode(),
    model: env.AI_MODEL,
  };
}

/**
 * Saves the AI values into the business settings (versioned, history and audit log). Only the
 * super admin may raise the budget or the account share (403 otherwise, settings.service).
 */
export async function updateAiSettings(
  input: z.output<typeof aiSettingsRequestSchema>,
  ctx: RequestContext,
): Promise<AiSettingsInfo> {
  const group = await getSettingsGroup('business');
  await updateSettings(
    'business',
    {
      version: input.version,
      values: {
        ...group.values,
        aiEnabled: input.aiEnabled,
        aiDailyRequestsPerAccount: input.aiDailyRequestsPerAccount,
        aiMonthlyBudgetUsdCents: input.aiMonthlyBudgetUsdCents,
        ...(input.aiAccountMonthlyShareBps === undefined
          ? {}
          : { aiAccountMonthlyShareBps: input.aiAccountMonthlyShareBps }),
        ...(input.aiDailyReviewsPerAccount === undefined
          ? {}
          : { aiDailyReviewsPerAccount: input.aiDailyReviewsPerAccount }),
      },
      note: input.note ?? 'AI settings',
    },
    ctx,
  );
  return getAiSettings(ctx.isSuperAdmin === true);
}

/** Usage per IST day and feature (default: the last 30 days), and this month's spend. */
export async function usageReport(
  query: { from?: string | undefined; to?: string | undefined },
  now = new Date(),
): Promise<AiUsageReport> {
  const to = query.to ?? istDayKey(now);
  const from = query.from ?? istDayKey(new Date(Date.parse(to) - 29 * DAY_MS));
  const rows = await (AiUsageModel as unknown as Model<never>).aggregate<
    Omit<AiUsageRow, 'date' | 'feature'> & { _id: { day: string; feature: AiUsageRow['feature'] } }
  >([
    { $match: { day: { $gte: from, $lte: to } } },
    {
      $group: {
        _id: { day: '$day', feature: '$feature' },
        requests: { $sum: 1 },
        ok: { $sum: { $cond: [{ $eq: ['$result', 'ok'] }, 1, 0] } },
        refused: { $sum: { $cond: [{ $eq: ['$result', 'refused'] }, 1, 0] } },
        invalid: { $sum: { $cond: [{ $eq: ['$result', 'invalid'] }, 1, 0] } },
        error: { $sum: { $cond: [{ $eq: ['$result', 'error'] }, 1, 0] } },
        limited: { $sum: { $cond: [{ $eq: ['$result', 'limited'] }, 1, 0] } },
        inputTokens: { $sum: '$inputTokens' },
        outputTokens: { $sum: '$outputTokens' },
        cacheReadTokens: { $sum: '$cacheReadTokens' },
        cacheWriteTokens: { $sum: '$cacheWriteTokens' },
        costUsdMicros: { $sum: '$costUsdMicros' },
      },
    },
    { $sort: { '_id.day': 1, '_id.feature': 1 } },
  ]);
  const list: AiUsageRow[] = rows.map(({ _id, ...row }) => ({
    date: _id.day,
    feature: _id.feature,
    ...row,
  }));
  const business = await getSettings('business');
  return {
    from,
    to,
    rows: list,
    totals: {
      requests: list.reduce((sum, row) => sum + row.requests, 0),
      costUsdMicros: list.reduce((sum, row) => sum + row.costUsdMicros, 0),
    },
    month: {
      month: istMonthKey(now),
      spentUsdMicros: await monthSpend(now),
      budgetUsdCents: business.aiMonthlyBudgetUsdCents,
    },
    testMode: isTestMode(),
    model: env.AI_MODEL,
  };
}

/** Agreement per IST week, oldest first, the current week last. Test-mode notes are left out. */
export async function agreementReport(weeks: number, now = new Date()): Promise<AiAgreementWeek[]> {
  const starts = Array.from({ length: weeks }, (_, index) =>
    istWeekStart(new Date(now.getTime() - (weeks - 1 - index) * 7 * DAY_MS)),
  );
  const rows = await (AiReviewOutcomeModel as unknown as Model<never>).aggregate<{
    _id: string;
    decisions: number;
    agreed: number;
  }>([
    { $match: { week: { $gte: starts[0] }, testMode: false } },
    {
      $group: {
        _id: '$week',
        decisions: { $sum: 1 },
        agreed: { $sum: { $cond: ['$agreed', 1, 0] } },
      },
    },
  ]);
  const byWeek = new Map(rows.map((row) => [row._id, row]));
  return starts.map((weekStart) => {
    const row = byWeek.get(weekStart);
    const decisions = row?.decisions ?? 0;
    const agreed = row?.agreed ?? 0;
    return {
      weekStart,
      decisions,
      agreed,
      agreedBps: decisions > 0 ? Math.round((agreed * 10_000) / decisions) : null,
    };
  });
}

/** The advertiser's AI buttons: on or off, test mode, today's use. */
export async function aiStatus(accountId: string, now = new Date()): Promise<AiStatus> {
  const business = await getSettings('business');
  return {
    enabled: business.aiEnabled,
    testMode: isTestMode(),
    dailyLimit: business.aiDailyRequestsPerAccount,
    usedToday: await usedToday(accountId, now),
  };
}
