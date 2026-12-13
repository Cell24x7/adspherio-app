import type { AdInfo, CampaignDetail, CampaignInfo } from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { Label } from '@/components/ui/label';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';
import { FORMAT_LABELS, PRICING_LABELS, adminCampaignKeys, isEnded, rupees } from '@/lib/campaigns';
import { adStatusKey } from '@/lib/experiments';
import { formatDate, formatDateTime } from '@/lib/format';
import { BudgetBar } from '@/pages/campaigns/CampaignsPage';
import { AdminCampaignExperiments } from '@/pages/campaigns/Experiments';
import { CampaignSummary } from '@/pages/campaigns/CampaignWizard';

type Advertiser = { id: string; name: string; email: string; businessName: string | null };
type AdminCampaignItem = CampaignInfo & { advertiser: Advertiser };

const STATUSES = [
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

/** ADM-04: every campaign, filtered by advertiser, status and format. */
export function AdminCampaignsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const query = {
    page: Number(params.get('page') ?? 1),
    limit: 20,
    q: params.get('q') ?? undefined,
    status: params.get('status') ?? undefined,
    format: params.get('format') ?? undefined,
    advertiserId: params.get('advertiserId') ?? undefined,
  };
  const set = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };
  const list = useQuery({
    queryKey: [...adminCampaignKeys.all, query],
    queryFn: () => apiList<AdminCampaignItem>('/admin/campaigns', { query }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<AdminCampaignItem>[] = [
    {
      key: 'name',
      header: 'Campaign',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.name}</p>
          <p className="text-xs text-muted-foreground">
            {FORMAT_LABELS[row.format]} · {PRICING_LABELS[row.pricingModel].short} · {row.ads.total}{' '}
            ad{row.ads.total === 1 ? '' : 's'}
          </p>
        </div>
      ),
    },
    {
      key: 'advertiser',
      header: 'Advertiser',
      cell: (row) => (
        <div>
          <p>{row.advertiser.businessName ?? row.advertiser.name}</p>
          <p className="text-xs text-muted-foreground">{row.advertiser.email}</p>
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    { key: 'budget', header: 'Budget used', cell: (row) => <BudgetBar campaign={row} /> },
    { key: 'created', header: 'Created', cell: (row) => formatDate(row.createdAt) },
  ];
  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Every advertiser campaign. Pause or stop any of them with a reason."
      />
      {query.advertiserId ? (
        <Alert tone="info" className="mb-4">
          Showing one advertiser.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => set({ advertiserId: undefined })}
          >
            Show all
          </button>
        </Alert>
      ) : null}
      <DataTable
        columns={columns}
        rows={list.data?.items}
        meta={list.data?.meta}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        search={query.q}
        onSearchChange={(q) => set({ q })}
        searchPlaceholder="Search campaigns"
        onPageChange={(page) => set({ page: String(page) })}
        filters={
          <>
            <Combobox
              className="w-48"
              options={STATUSES.map((status) => ({ value: status, label: statusLabel(status) }))}
              value={query.status}
              onChange={(status) => set({ status })}
              placeholder="All statuses"
            />
            <Combobox
              className="w-36"
              options={(['banner', 'video', 'native'] as const).map((format) => ({
                value: format,
                label: FORMAT_LABELS[format],
              }))}
              value={query.format}
              onChange={(format) => set({ format })}
              placeholder="All formats"
            />
          </>
        }
        onRowClick={(row) => void navigate(`/admin/campaigns/${row.id}`)}
        empty={{ title: 'No campaigns' }}
      />
    </>
  );
}

/** ADM-04: one campaign with its ads; pause, stop or release with a reason. */
export function AdminCampaignDetailPage() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: [...adminCampaignKeys.all, 'detail', id],
    queryFn: () =>
      apiRequest<{ campaign: CampaignDetail & { advertiser: Advertiser }; ads: AdInfo[] }>(
        `/admin/campaigns/${id}`,
      ),
  });
  const [dialog, setDialog] = useState<'pause' | 'stop' | 'release' | null>(null);
  const [reason, setReason] = useState('');
  if (!detail.data) return <PageSpinner />;
  const { campaign, ads } = detail.data;
  const refresh = () => client.invalidateQueries({ queryKey: adminCampaignKeys.all });
  const open = (name: typeof dialog) => {
    setReason('');
    setDialog(name);
  };
  const ended = isEnded(campaign.status);
  return (
    <>
      <PageHeader
        title={campaign.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={campaign.status} />
            <Link
              className="text-muted-foreground underline"
              to={`/admin/users/${campaign.advertiser.id}`}
            >
              {campaign.advertiser.businessName ?? campaign.advertiser.name}
            </Link>
          </span>
        }
        actions={
          <>
            {campaign.status === 'paused_by_admin' ? (
              <Button onClick={() => open('release')}>Release</Button>
            ) : !ended && campaign.status !== 'draft' ? (
              <Button variant="outline" onClick={() => open('pause')}>
                Pause
              </Button>
            ) : null}
            {!ended ? (
              <Button variant="destructive" onClick={() => open('stop')}>
                Stop
              </Button>
            ) : null}
          </>
        }
      />
      {campaign.adminHold ? (
        <Alert tone="warning" title="Paused by an admin" className="mb-4">
          {campaign.adminHold.reason} ({formatDateTime(campaign.adminHold.at)})
        </Alert>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Setup</CardTitle>
            </CardHeader>
            <CardContent>
              <BudgetBar campaign={campaign} />
              <div className="mt-4">
                <CampaignSummary campaign={campaign} />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Ads</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {ads.map((ad) => (
                  <li
                    key={ad.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <Link
                      className="font-medium text-primary hover:underline"
                      to={`/admin/ads/${ad.id}`}
                    >
                      {ad.name}
                    </Link>
                    <span className="flex items-center gap-2">
                      {ad.pendingChange ? <StatusBadge status="pending_review" /> : null}
                      <StatusBadge status={adStatusKey(ad)} />
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
          <AdminCampaignExperiments campaignId={campaign.id} />
        </div>
        <Card>
          <CardHeader>
            <CardTitle>History</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-2 text-sm">
              {[...campaign.statusHistory].reverse().map((entry, index) => (
                <li key={`${entry.at}-${index.toString()}`}>
                  <span className="font-medium">{statusLabel(entry.status)}</span>{' '}
                  <span className="text-muted-foreground">{formatDateTime(entry.at)}</span>
                  {entry.byAdmin ? <span className="block text-xs">by an admin</span> : null}
                  {entry.note ? (
                    <span className="block text-xs text-muted-foreground">“{entry.note}”</span>
                  ) : null}
                </li>
              ))}
            </ol>
            <p className="mt-4 text-xs text-muted-foreground">
              Spent {rupees(campaign.spentPaise)} of {rupees(campaign.totalBudgetPaise)}
            </p>
          </CardContent>
        </Card>
      </div>
      {(['pause', 'stop'] as const).map((name) => (
        <ConfirmDialog
          key={name}
          open={dialog === name}
          onOpenChange={(next) => !next && setDialog(null)}
          title={name === 'pause' ? 'Pause this campaign?' : 'Stop this campaign?'}
          description={
            name === 'pause'
              ? 'The advertiser cannot resume it until you release it. They get an email with the reason.'
              : 'Stopping is final. The advertiser gets an email with the reason.'
          }
          confirmLabel={name === 'pause' ? 'Pause campaign' : 'Stop campaign'}
          destructive
          confirmDisabled={reason.trim().length < 5}
          onConfirm={async () => {
            await apiRequest(`/admin/campaigns/${id}/${name}`, {
              method: 'POST',
              body: { reason: reason.trim() },
            });
            await refresh();
            toast.success(name === 'pause' ? 'Campaign paused' : 'Campaign stopped');
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={`${name}-reason`}>Reason (shown to the advertiser)</Label>
            <Textarea
              id={`${name}-reason`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
            />
          </div>
        </ConfirmDialog>
      ))}
      <ConfirmDialog
        open={dialog === 'release'}
        onOpenChange={(next) => !next && setDialog(null)}
        title="Release this campaign?"
        description="It runs again if its ads and dates allow. The advertiser is told."
        confirmLabel="Release"
        onConfirm={async () => {
          await apiRequest(`/admin/campaigns/${id}/release`, { method: 'POST' });
          await refresh();
          toast.success('Campaign released');
        }}
      />
    </>
  );
}
