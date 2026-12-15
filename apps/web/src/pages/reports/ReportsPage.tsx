import {
  GOAL_GROUP_BYS,
  PINCODE_MIN_IMPRESSIONS,
  REPORT_GROUPS_FOR,
  type CampaignInfo,
  type ReportGroupBy,
  type ReportMetrics,
  type ReportQuery,
  type ReportRow,
  type ReportViewDto,
  type SiteInfo,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, Info, Mail, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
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
import { Label } from '@/components/ui/label';
import { StatCard } from '@/components/ui/stat-card';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ReportScheduleDialog } from '@/features/ReportScheduleDialog';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiDownload, apiList, apiRequest } from '@/lib/api/client';
import { appName, useOwnApps } from '@/lib/apps';
import { errorMessage } from '@/lib/api/errors';
import { useConversionGoals } from '@/lib/conversions';
import { saveBlob } from '@/lib/format';
import {
  GROUP_LABELS,
  changePercent,
  countOf,
  lastUpdatedText,
  percentOf,
  previousRange,
  roasOf,
  rowLabel,
  rupeesOf,
  shortDay,
  useReport,
} from '@/lib/reports';
import { useSocialReportsOn } from '@/lib/social';

import { AllChannelsCard } from './AllChannels';
import { SavedViewsMenu } from './SavedViews';

type Role = 'advertiser' | 'publisher' | 'admin';
const ALL = 'all';
/** "Date, Campaign, Ad and Website". */
const listOf = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}` : items.join('');

interface Kpi {
  label: string;
  pick: (totals: ReportMetrics) => number | null;
  format: (value: number | null) => string;
  hint?: string;
  /** A rise is bad (costs, invalid traffic): the change shows red when it goes up. */
  lowerIsBetter?: boolean;
}

const KPIS: Record<Role, Kpi[]> = {
  advertiser: [
    { label: 'Viewable impressions', pick: (t) => t.viewableImpressions, format: countOf },
    { label: 'Clicks', pick: (t) => t.clicks, format: countOf },
    { label: 'CTR', pick: (t) => t.ctr, format: (v) => percentOf(v) },
    { label: 'Spend', pick: (t) => t.spendPaise, format: rupeesOf },
    { label: 'Average CPM', pick: (t) => t.avgCpmPaise, format: rupeesOf, lowerIsBetter: true },
    { label: 'Average CPC', pick: (t) => t.avgCpcPaise, format: rupeesOf, lowerIsBetter: true },
    { label: 'Video views', pick: (t) => t.videoViews, format: countOf },
    { label: 'View rate', pick: (t) => t.viewRate, format: (v) => percentOf(v) },
    { label: 'Conversions', pick: (t) => t.conversions, format: countOf },
    {
      label: 'Cost per conversion',
      pick: (t) => t.costPerConversionPaise,
      format: rupeesOf,
      lowerIsBetter: true,
    },
    { label: 'Conversion value', pick: (t) => t.conversionValuePaise, format: rupeesOf },
    {
      label: 'ROAS',
      pick: (t) => t.roas,
      format: roasOf,
      hint: 'Conversion value ÷ spend',
    },
  ],
  publisher: [
    {
      label: 'Estimated earnings',
      pick: (t) => t.publisherRevenuePaise,
      format: rupeesOf,
      hint: 'Final after the monthly review',
    },
    { label: 'Impressions', pick: (t) => t.impressions, format: countOf },
    { label: 'Viewable impressions', pick: (t) => t.viewableImpressions, format: countOf },
    { label: 'Clicks', pick: (t) => t.clicks, format: countOf },
    { label: 'CTR', pick: (t) => t.ctr, format: (v) => percentOf(v) },
    {
      label: 'eCPM',
      pick: (t) => t.ecpmPaise,
      format: rupeesOf,
      hint: 'Earnings per 1,000 impressions',
    },
    {
      label: 'Fill rate',
      pick: (t) => t.fillRate,
      format: (v) => percentOf(v),
      hint: 'Requests answered with a paid ad',
    },
    { label: 'Ad requests', pick: (t) => t.requests, format: countOf },
  ],
  admin: [
    { label: 'Ad spend', pick: (t) => t.spendPaise, format: rupeesOf },
    { label: 'Publisher earnings', pick: (t) => t.publisherRevenuePaise, format: rupeesOf },
    {
      label: 'Platform revenue',
      pick: (t) => t.platformRevenuePaise,
      format: rupeesOf,
      hint: 'Commission',
    },
    { label: 'Impressions', pick: (t) => t.impressions, format: countOf },
    { label: 'Clicks', pick: (t) => t.clicks, format: countOf },
    { label: 'CTR', pick: (t) => t.ctr, format: (v) => percentOf(v) },
    { label: 'Fill rate', pick: (t) => t.fillRate, format: (v) => percentOf(v) },
    {
      label: 'Invalid traffic',
      pick: (t) => t.invalidRate,
      format: (v) => percentOf(v),
      hint: 'Of all impressions',
      lowerIsBetter: true,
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

/** Conversion columns (advertisers and admins; publishers never see conversions). */
const CONVERSION_COLUMNS: Column<ReportRow>[] = [
  { key: 'conversions', header: 'Conversions', ...num((r) => r.conversions, 'conversions') },
  { key: 'convRate', header: 'Conv. rate', ...pct((r) => r.conversionRate) },
  { key: 'cpa', header: 'Cost per conversion', ...money((r) => r.costPerConversionPaise) },
  {
    key: 'convValue',
    header: 'Conversion value',
    ...money((r) => r.conversionValuePaise, 'conversionValue'),
  },
  {
    key: 'roas',
    header: 'ROAS',
    cell: (row) => <span className="tabular-nums">{roasOf(row.roas)}</span>,
    align: 'right',
  },
];

/** The grouping's name: the channel grouping is "All channels" once social ads are on (S11). */
const groupLabel = (group: ReportGroupBy, socialOn: boolean) =>
  group === 'channel' && socialOn ? 'All channels' : GROUP_LABELS[group];

function columnsFor(role: Role, groupBy: ReportGroupBy, socialOn = false): Column<ReportRow>[] {
  const first: Column<ReportRow> = {
    key: 'label',
    header: groupLabel(groupBy, socialOn),
    cell: (row) => <span className="font-medium text-brand-navy">{rowLabel(groupBy, row)}</span>,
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
      ...CONVERSION_COLUMNS,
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
    ...CONVERSION_COLUMNS,
    invalid,
  ];
}

const TITLES: Record<Role, { title: string; description: string }> = {
  advertiser: {
    title: 'Reports',
    description: 'How your ads are doing: impressions, clicks, spend, video views and conversions.',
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
  const compare = params.get('compare') === 'previous';
  // Conversion goal (advertisers and admins): the API answers only for some groupings.
  const goalId = role === 'publisher' ? undefined : (params.get('goalId') ?? undefined);
  const goalHint = `works when grouped by ${listOf(
    groups.filter((group) => GOAL_GROUP_BYS.includes(group)).map((group) => GROUP_LABELS[group]),
  )}`;
  const goalWorks = GOAL_GROUP_BYS.includes(groupBy);
  /** Instagram, Facebook and Google rows in the channel grouping (plan 17 S11). */
  const socialOn = useSocialReportsOn(role);
  const appliedGoal = goalWorks ? goalId : undefined;
  const [emailOpen, setEmailOpen] = useState(false);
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
  const compared = compare ? { compare: 'previous' as const } : {};
  const series = useReport({
    ...filters,
    // Hourly rows cannot be filtered by goal; the goal totals then come from `goalTotals`.
    ...(appliedGoal && !oneDay ? { goalId: appliedGoal } : {}),
    groupBy: oneDay ? 'hour' : 'date',
    limit: 500,
    ...compared,
  });
  const goalTotals = useReport(
    { ...filters, goalId: appliedGoal, groupBy: 'date', limit: 1, ...compared },
    Boolean(appliedGoal && oneDay),
  );
  const kpiReport = appliedGoal && oneDay ? goalTotals : series;
  const table = useReport({
    ...filters,
    ...(appliedGoal ? { goalId: appliedGoal } : {}),
    groupBy,
    page,
    limit: 25,
    ...(sort ? { sort } : {}),
  });
  const goals = useConversionGoals(role === 'advertiser');
  /** The report on screen, for saved views and email schedules (no page or dates' defaults). */
  const currentQuery: ReportQuery = {
    ...filters,
    groupBy,
    ...(appliedGoal ? { goalId: appliedGoal } : {}),
    ...(sort ? { sort } : {}),
    ...compared,
  };
  const openView = (view: ReportViewDto) => {
    const { query } = view;
    const next = new URLSearchParams();
    next.set('from', query.from);
    next.set('to', query.to);
    next.set('groupBy', query.groupBy);
    if (query.campaignId) next.set('campaignId', query.campaignId);
    if (query.siteId) next.set('siteId', query.siteId);
    if (query.goalId) next.set('goalId', query.goalId);
    if (query.sort) next.set('sort', query.sort);
    if (query.compare) next.set('compare', query.compare);
    setParams(next, { replace: true });
    toast.success(`Opened “${view.name}”`);
  };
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
  // Apps are filtered like websites (plan 15 R19): "Name (Android)".
  const apps = useOwnApps(role === 'publisher');
  const appList = Array.isArray(apps.data) ? apps.data : [];

  const totals = kpiReport.data?.totals;
  const previous = kpiReport.data?.previous;
  const before = previousRange(from, to);
  const comparedWith = `vs ${shortDay(before.from)} – ${shortDay(before.to)}`;
  const moneyOf = (row: ReportMetrics) =>
    Math.round(
      role === 'publisher'
        ? row.publisherRevenuePaise
        : role === 'admin'
          ? row.platformRevenuePaise
          : row.spendPaise,
    ) / 100;
  const previousSeries = compare && !oneDay ? series.data?.previous?.series : null;
  const chartRows = (series.data?.rows ?? []).map((row, index) => ({
    x: oneDay ? row.key.slice(11, 16) : shortDay(row.key),
    impressions: row.impressions,
    clicks: row.clicks,
    money: moneyOf(row),
    spend: Math.round(row.spendPaise) / 100,
    ...(previousSeries?.[index] ? { previousMoney: moneyOf(previousSeries[index]) } : {}),
  }));
  const moneyLabel =
    role === 'publisher' ? 'Earnings (₹)' : role === 'admin' ? 'Platform revenue (₹)' : 'Spend (₹)';

  const exportReport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    try {
      const { blob, fileName } = await apiDownload('/reports/export', {
        query: {
          ...filters,
          groupBy,
          ...(appliedGoal ? { goalId: appliedGoal } : {}),
          ...(sort ? { sort } : {}),
          format,
        },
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
          <div className="flex flex-wrap gap-2">
            <SavedViewsMenu current={currentQuery} onOpen={openView} />
            <Button variant="outline" onClick={() => setEmailOpen(true)}>
              <Mail /> Email me this report
            </Button>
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
                <DropdownMenuItem onSelect={() => void exportReport('pdf')}>
                  Download PDF
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />
      <ReportScheduleDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        query={currentQuery}
        defaultName={`Report by ${GROUP_LABELS[groupBy].replace(' (approximate)', '')}`}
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
            <SelectTrigger
              className="sm:w-64"
              aria-label={appList.length ? 'Website or app' : 'Website'}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                {appList.length ? 'All websites and apps' : 'All websites'}
              </SelectItem>
              {(sites.data ?? []).map((site) => (
                <SelectItem key={site.id} value={site.id}>
                  {site.domain}
                </SelectItem>
              ))}
              {appList.map((app) => (
                <SelectItem key={app.id} value={app.id}>
                  {appName(app)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {role === 'advertiser' ? (
          <div>
            <Label htmlFor="report-goal" className="sr-only">
              Conversion goal{goalWorks ? '' : ` (${goalHint})`}
            </Label>
            <Select
              value={goalId ?? ALL}
              disabled={!goalWorks}
              onValueChange={(value) => set({ goalId: value === ALL ? undefined : value })}
            >
              <SelectTrigger id="report-goal" className="sm:w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All conversion goals</SelectItem>
                {(goals.data ?? []).map((goal) => (
                  <SelectItem key={goal.id} value={goal.id}>
                    {goal.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {role === 'admin' && goalId ? (
          <Badge variant="outline" className="gap-1.5 py-1">
            {goalWorks ? 'One conversion goal' : 'Goal filter off for this grouping'}
            <button
              type="button"
              className="rounded-full hover:text-foreground"
              aria-label="Clear the goal filter"
              onClick={() => set({ goalId: undefined })}
            >
              <X className="size-3.5" />
            </button>
          </Badge>
        ) : null}
        <div className="flex items-center gap-2">
          <Switch
            id="report-compare"
            checked={compare}
            onCheckedChange={(checked) => set({ compare: checked ? 'previous' : undefined })}
          />
          <Label htmlFor="report-compare" className="font-normal">
            Compare with previous period
          </Label>
        </div>
        <p className="text-xs text-muted-foreground sm:ml-auto" aria-live="polite">
          {lastUpdatedText(series.data?.lastUpdated)}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {KPIS[role].map((kpi) => {
          const change =
            compare && totals && previous
              ? changePercent(kpi.pick(totals), kpi.pick(previous.totals))
              : null;
          // Set as soon as the switch is on, so the cards do not grow when the numbers arrive.
          const hint = compare ? comparedWith : kpi.hint;
          return (
            <StatCard
              key={kpi.label}
              label={kpi.label}
              loading={kpiReport.isPending}
              value={totals ? kpi.format(kpi.pick(totals)) : '—'}
              changePercent={change}
              higherIsBetter={!kpi.lowerIsBetter}
              {...(hint ? { hint } : {})}
            />
          );
        })}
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
              series={[
                { key: 'money', label: moneyLabel },
                ...(previousSeries
                  ? [{ key: 'previousMoney', label: 'Previous period', dashed: true }]
                  : []),
              ]}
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
                  {groupLabel(group, socialOn)}
                </TabsTrigger>
              ))}
          </TabsList>
        </Tabs>
        {goalId && !goalWorks ? (
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-px size-3.5 shrink-0" />
            The goal filter is off for this grouping (it {goalHint}), so conversions count all
            goals.
          </p>
        ) : null}
        {groupBy === 'pincode' ? (
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-px size-3.5 shrink-0" />
            Pincodes are approximate: they are worked out from the visitor’s network, not their
            address. Areas with fewer than {PINCODE_MIN_IMPRESSIONS} impressions are grouped as
            “Other (small areas)”.
          </p>
        ) : null}
        {groupBy === 'channel' ? (
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-px size-3.5 shrink-0" />
            Websites show ads through our tag; apps through our Android and iOS SDKs. Group by{' '}
            {GROUP_LABELS.site.toLowerCase()} to see each app, named with its platform.
            {socialOn
              ? ' Instagram, Facebook and Google numbers come from their own reports about once an hour; their spend includes Adspherio’s service fee.'
              : ''}
          </p>
        ) : null}
        {groupBy === 'interest' ? (
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-px size-3.5 shrink-0" />
            The interest of the page the ad showed on, from the page’s topic and the website’s
            topics, never from the person. “Not matched” means the page matched no interest.
          </p>
        ) : null}
        {groupBy === 'unitType' ? (
          <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-px size-3.5 shrink-0" />
            For video in the player (in-stream), viewable means viewable (played 2 s): the ad played
            for 2 seconds. Other units count viewable when half the ad is on screen. In apps, half
            the ad must be on screen for 1 second (2 seconds of play for video). Interstitials are
            full-screen app ads, image or video.
          </p>
        ) : null}
        <div className="mt-3">
          <DataTable
            columns={columnsFor(role, groupBy, socialOn)}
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
        {groupBy === 'channel' && socialOn && role !== 'publisher' && !campaignId && !siteId ? (
          <AllChannelsCard role={role} from={from} to={to} />
        ) : null}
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
