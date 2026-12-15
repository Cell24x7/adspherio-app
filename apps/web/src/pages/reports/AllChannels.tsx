/**
 * "All channels" (M15, plan 17 S11, SOC-05): Adspherio, Instagram, Facebook and Google side by
 * side with their total, in the reports page and as cards on the advertiser's home page. Spend
 * includes Adspherio's service fee on the social channels; the total is the sum of the channels.
 */
import type { ChannelStats, ChannelTotals } from '@adspherio/shared';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { errorMessage } from '@/lib/api/errors';
import { countOf, percentOf, rupeesOf } from '@/lib/reports';
import { ALL_CHANNEL_LABELS, useChannelStats } from '@/lib/social';

type Metrics = Omit<ChannelTotals, 'channel' | 'label'>;

const METRICS: { label: string; value: (row: Metrics) => string }[] = [
  { label: 'Spend', value: (row) => rupeesOf(row.spendPaise) },
  { label: 'Impressions', value: (row) => countOf(row.impressions) },
  { label: 'Clicks', value: (row) => countOf(row.clicks) },
  { label: 'CTR', value: (row) => percentOf(row.ctr) },
  { label: 'Conversions', value: (row) => countOf(row.conversions) },
];

const nameOf = (row: ChannelTotals) => ALL_CHANNEL_LABELS[row.channel] ?? row.label;

/** One column per channel and the total; one row per number. */
export function ChannelStatsTable({ stats }: { stats: ChannelStats }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[36rem] text-sm">
        <caption className="sr-only">
          Each channel and the total, {stats.from} to {stats.to}
        </caption>
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            <td className="py-2" />
            {stats.channels.map((row) => (
              <th key={row.channel} scope="col" className="py-2 text-right font-medium">
                {nameOf(row)}
              </th>
            ))}
            <th scope="col" className="py-2 text-right font-semibold text-brand-navy">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {METRICS.map((metric) => (
            <tr key={metric.label} className="border-b last:border-b-0">
              <th scope="row" className="py-2 text-left font-medium text-muted-foreground">
                {metric.label}
              </th>
              {stats.channels.map((row) => (
                <td key={row.channel} className="py-2 text-right tabular-nums">
                  {metric.value(row)}
                </td>
              ))}
              <td className="py-2 text-right font-semibold text-brand-navy tabular-nums">
                {metric.value(stats.total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The reports page's "All channels" card for the chosen dates. */
export function AllChannelsCard({
  role,
  from,
  to,
}: {
  role: 'advertiser' | 'admin';
  from: string;
  to: string;
}) {
  const stats = useChannelStats(role, { from, to });
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>All channels side by side</CardTitle>
        <CardDescription>
          Spend on Instagram, Facebook and Google includes Adspherio’s service fee.
        </CardDescription>
      </CardHeader>
      <CardContent className="min-h-56">
        {stats.data ? (
          <ChannelStatsTable stats={stats.data} />
        ) : stats.isError ? (
          <Alert tone="error" title="The channel totals could not load">
            {errorMessage(stats.error)}
          </Alert>
        ) : (
          <Skeleton className="h-48" />
        )}
      </CardContent>
    </Card>
  );
}

/** One card per channel on the advertiser's home page (last 30 days). */
export function ChannelCards({ stats }: { stats: ChannelStats }) {
  return (
    <section aria-labelledby="channel-cards-title" className="mt-6 space-y-3">
      <div>
        <h2 id="channel-cards-title" className="text-lg text-brand-navy">
          By channel, last 30 days
        </h2>
        <p className="text-sm text-muted-foreground">
          Spend on Instagram, Facebook and Google includes Adspherio’s service fee. Total:{' '}
          {rupeesOf(stats.total.spendPaise)}.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.channels.map((row) => (
          <Card key={row.channel} className="p-5">
            <h3 className="text-sm text-muted-foreground">{nameOf(row)}</h3>
            <p className="mt-1 text-2xl font-semibold text-brand-navy">
              {rupeesOf(row.spendPaise)}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">Impressions</dt>
              <dd className="text-right tabular-nums">{countOf(row.impressions)}</dd>
              <dt className="text-muted-foreground">Clicks</dt>
              <dd className="text-right tabular-nums">{countOf(row.clicks)}</dd>
              <dt className="text-muted-foreground">CTR</dt>
              <dd className="text-right tabular-nums">{percentOf(row.ctr)}</dd>
              <dt className="text-muted-foreground">Conversions</dt>
              <dd className="text-right tabular-nums">{countOf(row.conversions)}</dd>
            </dl>
          </Card>
        ))}
      </div>
    </section>
  );
}
