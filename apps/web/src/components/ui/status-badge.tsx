import { Badge, type BadgeProps } from './badge';

type Tone = NonNullable<BadgeProps['variant']>;

/**
 * Status colours (UI-04, brand page): green = good / running, amber = waiting or needs action,
 * red = rejected / failed / stopped, grey = draft or inactive, blue = in progress.
 */
const TONES: Record<string, Tone> = {
  active: 'success',
  running: 'success',
  winner_found: 'success',
  approved: 'success',
  verified: 'success',
  captured: 'success',
  completed: 'success',
  paid: 'success',
  available: 'success',
  finalised: 'success',
  sent: 'success',
  pending_email: 'warning',
  pending_profile: 'warning',
  pending_approval: 'warning',
  pending_review: 'warning',
  pending_verification: 'warning',
  pending: 'warning',
  requested: 'warning',
  not_submitted: 'warning',
  on_hold: 'warning',
  paused_insufficient_funds: 'warning',
  daily_budget_reached: 'warning',
  queued: 'warning',
  scheduled: 'info',
  processing: 'info',
  estimated: 'info',
  created: 'info',
  rejected: 'error',
  suspended: 'error',
  blocked: 'error',
  failed: 'error',
  stopped: 'error',
  paused_by_admin: 'error',
  refunded: 'outline',
  partially_refunded: 'outline',
  paused: 'outline',
  paused_by_experiment: 'outline',
  no_winner: 'outline',
  draft: 'outline',
  archived: 'outline',
};

const LABELS: Record<string, string> = {
  pending_email: 'Email not verified',
  pending_profile: 'Profile needed',
  pending_approval: 'Waiting for approval',
  pending_review: 'In review',
  pending_verification: 'Not verified',
  not_submitted: 'Not submitted',
  paused_insufficient_funds: 'Paused: low balance',
  paused_by_admin: 'Paused by admin',
  paused_by_experiment: 'Paused by A/B test',
  winner_found: 'Winner found',
  daily_budget_reached: 'Daily budget reached',
  on_hold: 'On hold',
  partially_refunded: 'Partly refunded',
};

export function statusLabel(status: string): string {
  return (
    LABELS[status] ?? status.replace(/_/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase())
  );
}

/** Badge for any status value from @adspherio/shared (accounts, sites, ads, campaigns, money…). */
export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <Badge variant={TONES[status] ?? 'outline'} className={className}>
      {statusLabel(status)}
    </Badge>
  );
}
