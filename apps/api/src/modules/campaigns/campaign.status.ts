/**
 * The one place that decides which campaign status changes are allowed (CMP-01, plan 06 A1).
 * Any change not listed here is refused with 409.
 */
import { CampaignStatus as S, type CampaignStatus } from '@adspherio/shared';

import { conflict } from '@/lib/errors';

const RUNNING: CampaignStatus[] = [S.Scheduled, S.Active, S.Completed];

export const CAMPAIGN_TRANSITIONS: Readonly<Record<CampaignStatus, readonly CampaignStatus[]>> = {
  [S.Draft]: [S.PendingReview, S.Stopped],
  [S.PendingReview]: [S.Scheduled, S.Active, S.Rejected, S.PausedByAdmin, S.Stopped],
  [S.Rejected]: [S.PendingReview, S.PausedByAdmin, S.Stopped],
  [S.Scheduled]: [S.Active, S.Paused, S.PausedByAdmin, S.Completed, S.Stopped],
  [S.Active]: [
    S.Paused,
    S.PausedByAdmin,
    S.PausedInsufficientFunds,
    S.DailyBudgetReached,
    S.Completed,
    S.Stopped,
  ],
  [S.Paused]: [...RUNNING, S.PausedByAdmin, S.Stopped],
  [S.PausedByAdmin]: [...RUNNING, S.PendingReview, S.Rejected, S.Stopped],
  [S.PausedInsufficientFunds]: [S.Active, S.Paused, S.PausedByAdmin, S.Completed, S.Stopped],
  [S.DailyBudgetReached]: [S.Active, S.Paused, S.PausedByAdmin, S.Completed, S.Stopped],
  [S.Completed]: [],
  [S.Stopped]: [],
};

export function canMove(from: CampaignStatus, to: CampaignStatus): boolean {
  return CAMPAIGN_TRANSITIONS[from].includes(to);
}

const LABELS: Record<CampaignStatus, string> = {
  draft: 'a draft',
  pending_review: 'in review',
  rejected: 'rejected',
  scheduled: 'scheduled',
  active: 'running',
  paused: 'paused',
  paused_by_admin: 'paused by Adspherio',
  paused_insufficient_funds: 'paused for low balance',
  daily_budget_reached: 'at its daily budget',
  completed: 'completed',
  stopped: 'stopped',
};

export function statusLabel(status: CampaignStatus): string {
  return LABELS[status];
}

/** Throws 409 unless the change is allowed. */
export function assertMove(from: CampaignStatus, to: CampaignStatus): void {
  if (!canMove(from, to))
    throw conflict(`This campaign is ${LABELS[from]}, so it cannot be moved to ${LABELS[to]}`);
}

/** Statuses in which the ad server may deliver the campaign (M6). */
export const SERVING_STATUSES: readonly CampaignStatus[] = [S.Active];

/** Statuses the advertiser can no longer change. */
export const FINAL_STATUSES: readonly CampaignStatus[] = [S.Completed, S.Stopped];

/** Has the campaign been through review at least once (format and pricing are fixed)? */
export function isSubmitted(status: CampaignStatus): boolean {
  return status !== S.Draft;
}

/**
 * Where a campaign goes when it is allowed to run again (first approval, resume, admin release):
 * `completed` once the end has passed, `scheduled` before the start, otherwise `active`.
 */
export function runningStatusFor(
  schedule: { startAt?: Date | null; endAt?: Date | null },
  now: Date,
): CampaignStatus {
  if (schedule.endAt && schedule.endAt <= now) return S.Completed;
  if (schedule.startAt && schedule.startAt > now) return S.Scheduled;
  return S.Active;
}
