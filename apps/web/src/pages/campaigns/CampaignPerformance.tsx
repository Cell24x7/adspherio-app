import type { PricingModel } from '@adspherio/shared';
import { Link } from 'react-router';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LineChart } from '@/components/ui/charts';
import { presetRange } from '@/components/ui/date-range-picker';
import { countOf, lastUpdatedText, percentOf, rupeesOf, shortDay, useReport } from '@/lib/reports';

/** CMP-03 detail: the last 30 days of one campaign, from the reports API (refreshed every minute). */
export function CampaignPerformance({
  campaignId,
  pricingModel,
}: {
  campaignId: string;
  pricingModel: PricingModel;
}) {
  const range = presetRange('last30');
  const report = useReport({ ...range, groupBy: 'date', campaignId, limit: 500 });
  const totals = report.data?.totals;
  const video = pricingModel === 'cpv';
  const tiles = [
    { label: 'Viewable impressions', value: countOf(totals?.viewableImpressions) },
    video
      ? { label: 'Video views', value: countOf(totals?.videoViews) }
      : { label: 'Clicks', value: countOf(totals?.clicks) },
    video
      ? { label: 'View rate', value: percentOf(totals?.viewRate) }
      : { label: 'CTR', value: percentOf(totals?.ctr) },
    { label: 'Spend', value: rupeesOf(totals?.spendPaise) },
  ];
  const rows = (report.data?.rows ?? []).map((row) => ({
    x: shortDay(row.key),
    impressions: row.viewableImpressions,
    actions: video ? row.videoViews : row.clicks,
  }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Last 30 days</CardTitle>
        <CardDescription>
          {lastUpdatedText(report.data?.lastUpdated)} ·{' '}
          <Link
            to={`/advertiser/reports?campaignId=${campaignId}&groupBy=date`}
            className="text-brand-blue hover:underline"
          >
            Full report
          </Link>
        </CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {tiles.map((tile) => (
            <div key={tile.label} className="rounded-control border p-3">
              <dt className="text-xs text-muted-foreground">{tile.label}</dt>
              <dd className="mt-1 text-lg font-semibold text-brand-navy">
                {report.isPending ? '…' : tile.value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-4">
          <LineChart
            data={rows}
            xKey="x"
            series={[
              { key: 'impressions', label: 'Viewable impressions' },
              { key: 'actions', label: video ? 'Video views' : 'Clicks' },
            ]}
            height={220}
            empty={
              <p className="py-12 text-center text-sm text-muted-foreground">
                No delivery yet in the last 30 days.
              </p>
            }
          />
        </div>
      </CardContent>
    </Card>
  );
}
