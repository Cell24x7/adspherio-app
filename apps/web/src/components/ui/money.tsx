import { formatINR, formatINRCompact, paise as toPaise } from '@adspherio/shared/money';

import { cn } from '@/lib/utils';

/** ₹ amount from whole paise (UI-04), Indian grouping: ₹1,23,456.78. `compact`: ₹1.2 L. */
export function Money({
  paise,
  compact,
  showPaise = true,
  className,
}: {
  paise: number;
  compact?: boolean;
  showPaise?: boolean;
  className?: string;
}) {
  const value = toPaise(paise);
  return (
    <span className={cn('tabular-nums', className)}>
      {compact ? formatINRCompact(value) : formatINR(value, { showPaise })}
    </span>
  );
}

const numberFormat = new Intl.NumberFormat('en-IN');
const compactFormat = new Intl.NumberFormat('en-IN', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Count in Indian grouping (12,34,567) or compact (12 L). */
export function formatCount(value: number, compact = false): string {
  return compact ? compactFormat.format(value) : numberFormat.format(value);
}

export function NumberText({
  value,
  compact,
  className,
}: {
  value: number;
  compact?: boolean;
  className?: string;
}) {
  return <span className={cn('tabular-nums', className)}>{formatCount(value, compact)}</span>;
}

/** Percentage with up to 2 decimals (CTR, fill rate). */
export function formatPercent(value: number, digits = 2): string {
  return `${value.toLocaleString('en-IN', { maximumFractionDigits: digits })}%`;
}
