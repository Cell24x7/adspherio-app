import type { CampaignInfo, CampaignStatus } from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Megaphone, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { DataTable, type Column } from '@/components/ui/data-table';
import { EmptyState } from '@/components/ui/feedback';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList } from '@/lib/api/client';
import { FORMAT_LABELS, PRICING_LABELS, campaignKeys, rupees } from '@/lib/campaigns';
import { formatDate } from '@/lib/format';
import { countOf, percentOf } from '@/lib/reports';
import { socialChannelLabel } from '@/lib/social';

const STATUSES: CampaignStatus[] = [
  'draft',
  'pending_review',
  'rejected',
  'scheduled',
  'active',
  'paused',
  'paused_by_admin',
  'paused_insufficient_funds',
  'daily_budget_reached',
  'completed',
  'stopped',
];

export function BudgetBar({
  campaign,
}: {
  campaign: Pick<CampaignInfo, 'spentPaise' | 'totalBudgetPaise'>;
}) {
  if (!campaign.totalBudgetPaise) return <span className="text-muted-foreground">—</span>;
  const used = Math.min(100, Math.round((campaign.spentPaise / campaign.totalBudgetPaise) * 100));
  return (
    <div className="min-w-32 space-y-1">
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${used.toString()}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">
        {rupees(campaign.spentPaise)} of {rupees(campaign.totalBudgetPaise)}
      </p>
    </div>
  );
}

/** CMP-03: the advertiser's campaigns with their numbers since the start (M7). */
export function CampaignsPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [query, setQuery] = useState<{
    page: number;
    q?: string;
    status?: string | undefined;
    format?: string | undefined;
    sort?: string | undefined;
  }>({ page: 1, status: params.get('status') ?? undefined });
  const list = useQuery({
    queryKey: campaignKeys.list(query),
    queryFn: () => apiList<CampaignInfo>('/advertiser/campaigns', { query }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<CampaignInfo>[] = [
    {
      key: 'name',
      header: 'Campaign',
      sortKey: 'name',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.name}</p>
          <p className="text-xs text-muted-foreground">
            {row.social ? (
              <>
                {socialChannelLabel(row.social.channel)}
                {row.social.google?.campaignType === 'search'
                  ? ' · Search'
                  : ` · ${row.ads.total.toString()} ad${row.ads.total === 1 ? '' : 's'}`}
              </>
            ) : (
              <>
                {FORMAT_LABELS[row.format]} · {PRICING_LABELS[row.pricingModel].short} ·{' '}
                {row.ads.total} ad{row.ads.total === 1 ? '' : 's'}
              </>
            )}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortKey: 'status',
      cell: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: 'impressions',
      header: 'Impressions',
      align: 'right',
      cell: (row) => <span className="tabular-nums">{countOf(row.performance?.impressions)}</span>,
    },
    {
      key: 'clicks',
      header: 'Clicks',
      align: 'right',
      cell: (row) => (
        <span className="tabular-nums">
          {row.format === 'video'
            ? `${countOf(row.performance?.videoViews)} views`
            : countOf(row.performance?.clicks)}
        </span>
      ),
    },
    {
      key: 'ctr',
      header: 'CTR',
      align: 'right',
      cell: (row) => <span className="tabular-nums">{percentOf(row.performance?.ctr)}</span>,
    },
    {
      key: 'budget',
      header: 'Budget used',
      sortKey: 'spentPaise',
      cell: (row) => <BudgetBar campaign={row} />,
    },
    { key: 'daily', header: 'Daily', align: 'right', cell: (row) => rupees(row.dailyBudgetPaise) },
    {
      key: 'dates',
      header: 'Dates',
      sortKey: 'startAt',
      cell: (row) =>
        row.startAt
          ? `${formatDate(row.startAt)} → ${row.endAt ? formatDate(row.endAt) : 'open'}`
          : '—',
    },
  ];
  const empty =
    list.data && list.data.meta.total === 0 && !query.q && !query.status && !query.format;
  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Create campaigns, follow their review and control their budgets."
        actions={
          <Button asChild>
            <Link to="/advertiser/campaigns/new">
              <Plus /> New campaign
            </Link>
          </Button>
        }
      />
      {empty ? (
        <Card>
          <EmptyState
            icon={Megaphone}
            title="Create your first campaign"
            description="Choose banner or video ads, set a budget and who should see them. Our team reviews every ad before it runs."
            action={
              <Button asChild>
                <Link to="/advertiser/campaigns/new">
                  <Plus /> New campaign
                </Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <DataTable
          columns={columns}
          rows={list.data?.items}
          meta={list.data?.meta}
          rowKey={(row) => row.id}
          loading={list.isFetching}
          search={query.q}
          onSearchChange={(q) => setQuery({ ...query, q, page: 1 })}
          searchPlaceholder="Search campaigns"
          onPageChange={(page) => setQuery({ ...query, page })}
          sort={query.sort}
          onSortChange={(sort) => setQuery({ ...query, sort, page: 1 })}
          filters={
            <>
              <Combobox
                className="w-48"
                options={STATUSES.map((status) => ({ value: status, label: statusLabel(status) }))}
                value={query.status}
                onChange={(status) => setQuery({ ...query, status, page: 1 })}
                placeholder="All statuses"
              />
              <Combobox
                className="w-36"
                options={(['banner', 'video', 'native'] as const).map((format) => ({
                  value: format,
                  label: FORMAT_LABELS[format],
                }))}
                value={query.format}
                onChange={(format) => setQuery({ ...query, format, page: 1 })}
                placeholder="All formats"
              />
            </>
          }
          onRowClick={(row) =>
            void navigate(
              row.status === 'draft'
                ? `/advertiser/campaigns/${row.id}/setup`
                : `/advertiser/campaigns/${row.id}`,
            )
          }
          empty={{ title: 'No campaigns match' }}
        />
      )}
    </>
  );
}
