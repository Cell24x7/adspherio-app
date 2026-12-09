import { ArrowDownRight, ArrowUpRight, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { Card } from './card';
import { Skeleton } from './feedback';

export interface StatCardProps {
  label: string;
  value: ReactNode;
  icon?: LucideIcon;
  /** Change versus the previous period, in percent (for example 12.4 or -3). */
  changePercent?: number | null;
  /** For costs a rise is bad: show increases in red. */
  higherIsBetter?: boolean;
  hint?: ReactNode;
  loading?: boolean;
  className?: string;
}

/** KPI tile (UI-04) with the change versus the previous period. */
export function StatCard({
  label,
  value,
  icon: Icon,
  changePercent,
  higherIsBetter = true,
  hint,
  loading,
  className,
}: StatCardProps) {
  const hasChange = typeof changePercent === 'number' && Number.isFinite(changePercent);
  const up = hasChange && changePercent > 0;
  const good = hasChange && (changePercent === 0 || up === higherIsBetter);
  return (
    <Card className={cn('p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-muted-foreground">{label}</p>
        {Icon ? (
          <span className="flex size-8 items-center justify-center rounded-control bg-brand-light-blue text-brand-blue">
            <Icon className="size-4" />
          </span>
        ) : null}
      </div>
      {loading ? (
        <Skeleton className="mt-1 h-8 w-32" />
      ) : (
        <p className="mt-1 font-heading text-2xl font-bold text-brand-navy">{value}</p>
      )}
      <div className="mt-1 flex items-center gap-2 text-xs">
        {hasChange && !loading ? (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 font-semibold',
              good ? 'text-success' : 'text-error',
            )}
          >
            {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
            {Math.abs(changePercent).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%
          </span>
        ) : null}
        {hint ? <span className="text-muted-foreground">{hint}</span> : null}
      </div>
    </Card>
  );
}
