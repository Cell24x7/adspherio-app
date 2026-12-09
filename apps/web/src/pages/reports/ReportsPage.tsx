import {
  REPORT_GROUPS_FOR,
  type CampaignInfo,
  type ReportGroupBy,
  type ReportMetrics,
  type ReportRow,
  type SiteInfo,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, ShieldCheck } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AreaChart, BarChart, LineChart } from '@/components/ui/charts';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DateRangePicker, presetRange } from '@/components/ui/date-range-picker';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatCard } from '@/components/ui/stat-card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiDownload, apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { saveBlob } from '@/lib/format';
import {
  GROUP_LABELS,
  countOf,
  lastUpdatedText,
  percentOf,
  rupeesOf,
  shortDay,
  useReport,
} from '@/lib/reports';

type Role = 'advertiser' | 'publisher' | 'admin';
const ALL = 'all';

interface Kpi {
  label: string;
  value: (totals: ReportMetrics) => string;
  hint?: string;
}

const KPIS: Record<Role, Kpi[]> = {
  advertiser: [
    { label: 'Viewable impressions', value: (t) => countOf(t.viewableImpressions) },
    { label: 'Clicks', value: (t) => countOf(t.clicks) },
    { label: 'CTR', value: (t) => percentOf(t.ctr) },
    { label: 'Spend', value: (t) => rupeesOf(t.spendPaise) },
    { label: 'Average CPM', value: (t) => rupeesOf(t.avgCpmPaise) },
    { label: 'Average CPC', value: (t) => rupeesOf(t.avgCpcPaise) },
    { label: 'Video views', value: (t) => countOf(t.videoViews) },
    { label: 'View rate', value: (t) => percentOf(t.viewRate) },
  ],
  publisher: [
    {
      label: 'Estimated earnings',
      value: (t) => rupeesOf(t.publisherRevenuePaise),
      hint: 'Final after the monthly review',
    },
    { label: 'Impressions', value: (t) => countOf(t.impressions) },
    { label: 'Viewable impressions', value: (t) => countOf(t.viewableImpressions) },
    { label: 'Clicks', value: (t) => countOf(t.clicks) },
    { label: 'CTR', value: (t) => percentOf(t.ctr) },
    { label: 'eCPM', value: (t) => rupeesOf(t.ecpmPaise), hint: 'Earnings per 1,000 impressions' },
    {
      label: 'Fill rate',
      value: (t) => percentOf(t.fillRate),
      hint: 'Requests answered with a paid ad',
    },
    { label: 'Ad requests', value: (t) => countOf(t.requests) },
  ],
  admin: [
    { label: 'Ad spend', value: (t) => rupeesOf(t.spendPaise) },
    { label: 'Publisher earnings', value: (t) => rupeesOf(t.publisherRevenuePaise) },
    {
      label: 'Platform revenue',
      value: (t) => rupeesOf(t.platformRevenuePaise),
      hint: 'Commission',
    },
    { label: 'Impressions', value: (t) => countOf(t.impressions) },
    { label: 'Clicks', value: (t) => countOf(t.clicks) },
    { label: 'CTR', value: (t) => percentOf(t.ctr) },
    { label: 'Fill rate', value: (t) => percentOf(t.fillRate) },
    {
      label: 'Invalid traffic',
      value: (t) => percentOf(t.invalidRate),
      hint: 'Of all impressions',
    },
  ],
};

const num = (
  pick: (row: ReportRow) => number | null,
  sortKey?: string,
): Omit<Column<ReportRow>, 'key' | 'header'> => ({
  cell: (row) => <span className="tabular-nums">{countOf(pick(row))}</span>,
  align: 'right',
  ...(sortKey ? { sortKey } : {}),
});
const money = (
  pick: (row: ReportRow) => number | null,
  sortKey?: string,
): Omit<Column<ReportRow>, 'key' | 'header'> => ({
  cell: (row) => <span className="tabular-nums">{rupeesOf(pick(row))}</span>,
  align: 'right',
  ...(sortKey ? { sortKey } : {}),
});
const pct = (
  pick: (row: ReportRow) => number | null,
  sortKey?: string,
): Omit<Column<ReportRow>, 'key' | 'header'> => ({
  cell: (row) => <span className="tabular-nums">{percentOf(pick(row))}</span>,
  align: 'right',
  ...(sortKey ? { sortKey } : {}),
});

function columnsFor(role: Role, groupBy: ReportGroupBy): Column<ReportRow>[] {
  const first: Column<ReportRow> = {
    key: 'label',
    header: GROUP_LABELS[groupBy],
    cell: (row) => <span className="font-medium text-brand-navy">{row.label}</span>,
    sortKey: 'key',
  };
  const common = [
    { key: 'impressions', header: 'Impressions', ...num((r) => r.impressions, 'impressions') },
    {
      key: 'viewable',
      header: 'Viewable',
      ...num((r) => r.viewableImpressions, 'viewableImpressions'),
    },
    { key: 'clicks', header: 'Clicks', ...num((r) => r.clicks, 'clicks') },
    { key: 'ctr', header: 'CTR', ...pct((r) => r.ctr) },
  ];
  const invalid = {
    key: 'invalid',
    header: 'Invalid filtered',
    ...num((r) => r.invalidImpressions + r.invalidClicks),
  };
  if (role === 'advertiser')
    return [
      first,
      ...common,
      { key: 'spend', header: 'Spend', ...money((r) => r.spendPaise, 'spend') },
      { key: 'cpm', header: 'Avg CPM', ...money((r) => r.avgCpmPaise) },
      { key: 'views', header: 'Video views', ...num((r) => r.videoViews, 'videoViews') },
      invalid,
    ];
  const requestCols =
    groupBy === 'date' || groupBy === 'site' || groupBy === 'unit' || groupBy === 'publisher'
      ? [
          { key: 'requests', header: 'Requests', ...num((r) => r.requests) },
          { key: 'fill', header: 'Fill rate', ...pct((r) => r.fillRate) },
        ]
      : [];
  if (role === 'publisher')
    return [
      first,
      ...requestCols,
      ...common,
      {
        key: 'earnings',
        header: 'Earnings',
        ...money((r) => r.publisherRevenuePaise, 'publisherRevenue'),
      },
      { key: 'ecpm', header: 'eCPM', ...money((r) => r.ecpmPaise) },
      invalid,
    ];
  return [
    first,
    ...requestCols,
    ...common,
    { key: 'spend', header: 'Spend', ...money((r) => r.spendPaise, 'spend') },
    {
      key: 'earnings',
      header: 'Publisher',
      ...money((r) => r.publisherRevenuePaise, 'publisherRevenue'),
    },
    { key: 'profit', header: 'Platform', ...money((r) => r.platformRevenuePaise) },
    invalid,
  ];
}

const TITLES: Record<Role, { title: string; description: string }> = {
  advertiser: {
    title: 'Reports',
    description: 'How your ads are doing: impressions, clicks, spend and video views.',
  },
  publisher: {
    title: 'Reports',
    description: 'What your websites earn, and how much of the traffic gets a paid ad.',
  },
  admin: {
    title: 'Platform reports',
    description: 'Spend, publisher earnings and platform revenue across Adspherio.',
  },
};

/** RPT-02 (advertisers), RPT-03 (publishers), RPT-04 (admins). */
export function ReportsPage({ role }: { role: Role }) {
  const [params, setParams] = useSearchParams();
  const defaults = presetRange('last7');
  const from = params.get('from') ?? defaults.from;
  const to = params.get('to') ?? defaults.to;
  const groups = REPORT_GROUPS_FOR[role] as readonly ReportGroupBy[];
  const fallbackGroup: ReportGroupBy =
    role === 'advertiser' ? 'campaign' : role === 'publisher' ? 'site' : 'advertiser';
  const requested = params.get('groupBy') as ReportGroupBy | null;
  const groupBy = requested && groups.includes(requested) ? requested : fallbackGroup;
  const campaignId = params.get('campaignId') ?? undefined;
  const siteId = params.get('siteId') ?? undefined;
  const page = Number(params.get('page') ?? 1);
  const sort = params.get('sort') ?? undefined;
  const set = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };

  const filters = {
    from,
    to,
    ...(campaignId ? { campaignId } : {}),
    ...(siteId ? { siteId } : {}),
  };
  const oneDay = from === to;
  const series = useReport({ ...filters, groupBy: oneDay ? 'hour' : 'date', limit: 500 });
  const table = useReport({ ...filters, groupBy, page, limit: 25, ...(sort ? { sort } : {}) });
  const campaigns = useQuery({
    queryKey: ['advertiser', 'campaigns', 'report-filter'],
    queryFn: () => apiList<CampaignInfo>('/advertiser/campaigns', { query: { limit: 100 } }),
    enabled: role === 'advertiser',
  });
  const sites = useQuery({
    queryKey: ['publisher', 'sites'],
    queryFn: () => apiRequest<SiteInfo[]>('/publisher/sites'),
    enabled: role === 'publisher',
  });

  const totals = series.data?.totals;
  const chartRows = (series.data?.rows ?? []).map((row) => ({
    x: oneDay ? row.key.slice(11, 16) : shortDay(row.key),
    impressions: row.impressions,
    clicks: row.clicks,
    money:
      Math.round(
        role === 'publisher'
          ? row.publisherRevenuePaise
          : role === 'admin'
            ? row.platformRevenuePaise
            : row.spendPaise,
      ) / 100,
    spend: Math.round(row.spendPaise) / 100,
  }));
  const moneyLabel =
    role === 'publisher' ? 'Earnings (₹)' : role === 'admin' ? 'Platform revenue (₹)' : 'Spend (₹)';

  const exportReport = async (format: 'csv' | 'xlsx') => {
    try {
      const { blob, fileName } = await apiDownload('/reports/export', {
        query: { ...filters, groupBy, format },
      });
      if (blob.type.includes('application/json')) {
        toast.info(
          'This report is big. We are preparing the file and will notify you when it is ready.',
        );
        return;
      }
      saveBlob(blob, fileName);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const invalid = totals ? totals.invalidImpressions + totals.invalidClicks : 0;
  const funnel = totals
    ? [
        { step: 'Started', views: totals.videoStarts },
        { step: '25%', views: totals.videoQ25 },
        { step: '50%', views: totals.videoQ50 },
        { step: '75%', views: totals.videoQ75 },
        { step: '100%', views: totals.videoCompletes },
      ]
    : [];

  return (
    <>
      <PageHeader
        title={TITLES[role].title}
        description={TITLES[role].description}
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">
                <Download /> Export
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void exportReport('csv')}>CSV</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void exportReport('xlsx')}>
                Excel (XLSX)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <DateRangePicker
          value={{ from, to }}
          onChange={(range) => set({ from: range.from, to: range.to })}
        />
        {role === 'advertiser' ? (
          <Select
            value={campaignId ?? ALL}
            onValueChange={(value) => set({ campaignId: value === ALL ? undefined : value })}
          >
            <SelectTrigger className="sm:w-64" aria-label="Campaign">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All campaigns</SelectItem>
              {(campaigns.data?.items ?? []).map((campaign) => (
                <SelectItem key={campaign.id} value={campaign.id}>
                  {campaign.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {role === 'publisher' ? (
          <Select
            value={siteId ?? ALL}
            onValueChange={(value) => set({ siteId: value === ALL ? undefined : value })}
          >
            <SelectTrigger className="sm:w-64" aria-label="Website">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All websites</SelectItem>
              {(sites.data ?? []).map((site) => (
                <SelectItem key={site.id} value={site.id}>
                  {site.domain}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <p className="text-xs text-muted-foreground sm:ml-auto" aria-live="polite">
          {lastUpdatedText(series.data?.lastUpdated)}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {KPIS[role].map((kpi) => (
          <StatCard
            key={kpi.label}
            label={kpi.label}
            loading={series.isPending}
            value={totals ? kpi.value(totals) : '—'}
            {...(kpi.hint ? { hint: kpi.hint } : {})}
          />
        ))}
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{moneyLabel.replace(' (₹)', '')}</CardTitle>
            <CardDescription>{oneDay ? 'By hour (IST)' : 'By day'}</CardDescription>
          </CardHeader>
          <CardContent>
            <AreaChart
              data={chartRows}
              xKey="x"
              series={[{ key: 'money', label: moneyLabel }]}
              formatValue={(value) => `₹${value.toLocaleString('en-IN')}`}
              empty={
                <p className="py-16 text-center text-sm text-muted-foreground">
                  No data for these dates yet.
                </p>
              }
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Impressions and clicks</CardTitle>
            <CardDescription>{oneDay ? 'By hour (IST)' : 'By day'}</CardDescription>
          </CardHeader>
          <CardContent>
            <LineChart
              data={chartRows}
              xKey="x"
              series={[
                { key: 'impressions', label: 'Impressions' },
                { key: 'clicks', label: 'Clicks' },
              ]}
              empty={
                <p className="py-16 text-center text-sm text-muted-foreground">
                  No data for these dates yet.
                </p>
              }
            />
          </CardContent>
        </Card>
      </div>

      {role === 'advertiser' && totals && totals.videoStarts > 0 ? (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle>Video: how far people watched</CardTitle>
            <CardDescription>
              {percentOf(totals.videoStarts ? totals.videoCompletes / totals.videoStarts : null)}{' '}
              watched to the end.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart
              data={funnel}
              xKey="step"
              series={[{ key: 'views', label: 'Viewers' }]}
              height={220}
            />
          </CardContent>
        </Card>
      ) : null}

      {totals ? (
        <Card className="mt-4 border-success/30">
          <CardContent className="flex items-start gap-3 pt-6 text-sm">
            <ShieldCheck className="size-5 shrink-0 text-success" />
            <p>
              <strong>{countOf(invalid)}</strong> invalid impressions and clicks were filtered out
              {role === 'advertiser'
                ? ' and never charged'
                : role === 'publisher'
                  ? ' and are not paid'
                  : ''}
              : bots, data-centre traffic, repeated clicks and visits from the wrong website.
              {totals.invalidRate !== null
                ? ` That is ${percentOf(totals.invalidRate)} of all impressions.`
                : ''}
            </p>
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-6">
        <Tabs value={groupBy} onValueChange={(value) => set({ groupBy: value, sort: undefined })}>
          <TabsList className="h-auto flex-wrap justify-start">
            {groups
              .filter((group) => group !== 'hour')
              .map((group) => (
                <TabsTrigger key={group} value={group}>
                  {GROUP_LABELS[group]}
                </TabsTrigger>
              ))}
          </TabsList>
        </Tabs>
        <div className="mt-3">
          <DataTable
            columns={columnsFor(role, groupBy)}
            rows={table.data?.rows}
            rowKey={(row) => row.key}
            loading={table.isFetching}
            meta={table.data?.meta}
            sort={sort}
            onSortChange={(next) => set({ sort: next })}
            onPageChange={(next) => set({ page: String(next) })}
            empty={{
              title: 'No data yet',
              description: 'Numbers appear here within a minute or two of ads being shown.',
            }}
          />
        </div>
      </div>
    </>
  );
}

export function AdvertiserReportsPage() {
  return <ReportsPage role="advertiser" />;
}
export function PublisherReportsPage() {
  return <ReportsPage role="publisher" />;
}
export function AdminReportsPage() {
  return <ReportsPage role="admin" />;
}
