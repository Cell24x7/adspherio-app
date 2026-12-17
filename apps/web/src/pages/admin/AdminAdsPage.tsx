import {
  AD_REJECTION_REASON_LABELS,
  type AdInfo,
  type AdRejectionReason,
  type AiReviewInfo,
  type SocialCampaignInfo,
} from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, ExternalLink, Link2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { Label } from '@/components/ui/label';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { FORMAT_LABELS, REJECTION_OPTIONS, adminCampaignKeys } from '@/lib/campaigns';
import { adStatusKey } from '@/lib/experiments';
import { formatDateTime, timeAgo } from '@/lib/format';
import { categoryName, useCategories } from '@/lib/sites';
import { CreativePreview } from '@/pages/campaigns/AdPreview';

import { AiReviewNote, AiVerdictBadge } from './AiReviewNote';

export interface AdminAdItem extends AdInfo {
  advertiser: { id: string; name: string; email: string; businessName: string | null };
  campaign: { id: string; name: string; status: string };
  queuedAt: string | null;
  isChange: boolean;
  /** The AI review note (AIA-04): only a hint, the reviewer decides. */
  aiReview?: AiReviewInfo | null;
}

interface AdminAdDetail {
  ad: AdminAdItem;
  /** Instagram/Facebook or Google text of the campaign (M15 security fixes M6). */
  social?: SocialCampaignInfo | null;
  category: { name: string; sensitive: boolean } | null;
  statusHistory: { status: string; at: string; reason: string | null; note: string | null }[];
}

interface LinkCheck {
  url: string;
  ok: boolean;
  https: boolean;
  status: number | null;
  finalUrl: string | null;
  error: string | null;
}

/** REV-01: the ad review queue (oldest first) and every ad. */
export function AdminAdsPage() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const categories = useCategories();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'all' ? 'all' : 'review';
  const query = {
    view,
    page: Number(params.get('page') ?? 1),
    limit: 20,
    status: view === 'all' ? (params.get('status') ?? undefined) : undefined,
    format: params.get('format') ?? undefined,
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
    queryKey: [...adminCampaignKeys.ads, query],
    queryFn: () => apiList<AdminAdItem>('/admin/ads', { query }),
    placeholderData: keepPreviousData,
  });
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const rows = list.data?.items ?? [];
  const toggle = (id: string) =>
    setSelected((all) => (all.includes(id) ? all.filter((item) => item !== id) : [...all, id]));

  const columns: Column<AdminAdItem>[] = [
    ...(view === 'review'
      ? [
          {
            key: 'select',
            header: (
              <Checkbox
                aria-label="Select all"
                checked={rows.length > 0 && rows.every((row) => selected.includes(row.id))}
                onCheckedChange={(on) => setSelected(on === true ? rows.map((row) => row.id) : [])}
                onClick={(event) => event.stopPropagation()}
              />
            ),
            cell: (row: AdminAdItem) => (
              <Checkbox
                aria-label={`Select ${row.name}`}
                checked={selected.includes(row.id)}
                onCheckedChange={() => toggle(row.id)}
                onClick={(event) => event.stopPropagation()}
              />
            ),
          },
        ]
      : []),
    {
      key: 'ad',
      header: 'Ad',
      cell: (row) => (
        <div className="flex items-center gap-3">
          {row.banners[0] || row.video?.posterUrl || row.native ? (
            <img
              src={row.banners[0]?.url ?? row.video?.posterUrl ?? row.native?.image.smallUrl ?? ''}
              alt=""
              className="h-10 w-16 rounded border object-contain"
            />
          ) : null}
          <div>
            <p className="font-medium text-brand-navy">{row.name}</p>
            <p className="text-xs text-muted-foreground">
              {row.format === 'banner'
                ? `${row.banners.length.toString()} size(s)`
                : FORMAT_LABELS[row.format]}
              {row.isChange ? ' · change to an approved ad' : ''}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'advertiser',
      header: 'Advertiser',
      cell: (row) => (
        <div>
          <p>{row.advertiser.businessName ?? row.advertiser.name}</p>
          <p className="text-xs text-muted-foreground">{row.campaign.name}</p>
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      cell: (row) =>
        categoryName(categories.data, row.pendingChange?.categorySlug ?? row.categorySlug),
    },
    ...(view === 'review'
      ? [
          {
            key: 'ai',
            header: 'AI note',
            // Only "Needs attention" on a current note: no "Looks OK" in the queue, so the AI's
            // verdict never reads as an approval (it drives no sorting or bulk action either).
            cell: (row: AdminAdItem) =>
              row.aiReview?.verdict === 'needs_attention' && row.aiReview.current ? (
                <AiVerdictBadge verdict="needs_attention" />
              ) : (
                '—'
              ),
          },
        ]
      : []),
    view === 'review'
      ? {
          key: 'waiting',
          header: 'Waiting',
          cell: (row) => (row.queuedAt ? timeAgo(row.queuedAt) : '—'),
        }
      : {
          key: 'status',
          header: 'Status',
          cell: (row) => <StatusBadge status={adStatusKey(row)} />,
        },
  ];

  return (
    <>
      <PageHeader
        title="Ad review"
        description="Check every new ad and every change to an approved ad, oldest first."
        actions={
          view === 'review' && selected.length ? (
            <Button onClick={() => setBulkOpen(true)}>
              <CheckCheck /> Approve {selected.length.toString()}
            </Button>
          ) : null
        }
      />
      <Tabs
        value={view}
        onValueChange={(value) => {
          setSelected([]);
          set({ view: value === 'all' ? 'all' : undefined, status: undefined });
        }}
        className="mb-4"
      >
        <TabsList>
          <TabsTrigger value="review">Waiting for review</TabsTrigger>
          <TabsTrigger value="all">All ads</TabsTrigger>
        </TabsList>
      </Tabs>
      <DataTable
        columns={columns}
        rows={rows}
        meta={list.data?.meta}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        onPageChange={(page) => set({ page: String(page) })}
        filters={
          <>
            {view === 'all' ? (
              <Combobox
                className="w-44"
                options={[
                  'draft',
                  'pending_review',
                  'approved',
                  'rejected',
                  'paused',
                  'archived',
                ].map((status) => ({
                  value: status,
                  label: statusLabel(status),
                }))}
                value={query.status}
                onChange={(status) => set({ status })}
                placeholder="All statuses"
              />
            ) : null}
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
        onRowClick={(row) => void navigate(`/admin/ads/${row.id}`)}
        empty={{ title: view === 'review' ? 'Nothing waiting for review' : 'No ads yet' }}
      />
      <ConfirmDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        title={`Approve ${selected.length.toString()} ads?`}
        description="Only approve ads you have checked. Each advertiser gets an email."
        confirmLabel="Approve"
        onConfirm={async () => {
          const result = await apiRequest<{
            approved: string[];
            failed: { id: string; message: string }[];
          }>('/admin/ads/bulk-approve', { method: 'POST', body: { ids: selected } });
          setSelected([]);
          await client.invalidateQueries({ queryKey: adminCampaignKeys.ads });
          if (result.failed.length)
            toast.warning(
              `${result.approved.length.toString()} approved; ${result.failed.length.toString()} could not be: ${result.failed[0]!.message}`,
            );
          else toast.success(`${result.approved.length.toString()} ads approved`);
        }}
      />
    </>
  );
}

const HISTORY_REASONS: Record<string, string> = {
  ...AD_REJECTION_REASON_LABELS,
  change_approved: 'Change approved',
  video_ready: 'Video checked',
  edited: 'Edited by the advertiser',
  admin_pause: 'Paused by admin',
  admin_archive: 'Removed by admin',
  admin_release: 'Released by admin',
  campaign_stopped: 'Campaign stopped',
  duplicated: 'Copied',
};

function historyReason(reason: string): string {
  if (reason.startsWith('change_rejected:'))
    return `Change rejected: ${HISTORY_REASONS[reason.slice(16)] ?? reason.slice(16)}`;
  return HISTORY_REASONS[reason] ?? reason.replace(/_/g, ' ');
}

/** REV-01 detail: real previews, link check, approve / reject, and admin holds (ADM-04). */
export function AdminAdDetailPage() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const categories = useCategories();
  const detail = useQuery({
    queryKey: [...adminCampaignKeys.ads, 'detail', id],
    queryFn: () => apiRequest<AdminAdDetail>(`/admin/ads/${id}`),
  });
  const [dialog, setDialog] = useState<
    'approve' | 'reject' | 'pause' | 'remove' | 'release' | null
  >(null);
  const [reason, setReason] = useState<AdRejectionReason | undefined>();
  const [note, setNote] = useState('');
  const [category, setCategory] = useState<string | undefined>();
  const [links, setLinks] = useState<LinkCheck[] | null>(null);
  const [checking, setChecking] = useState(false);
  if (!detail.data) return <PageSpinner />;
  const { ad } = detail.data;
  const waiting = ad.status === 'pending_review' || Boolean(ad.pendingChange);
  const current = ad.pendingChange?.categorySlug ?? ad.categorySlug;
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: adminCampaignKeys.ads }),
      client.invalidateQueries({ queryKey: adminCampaignKeys.queueCount }),
    ]);
  const open = (name: typeof dialog) => {
    setReason(undefined);
    setNote('');
    setCategory(current);
    setDialog(name);
  };
  async function checkLinks() {
    setChecking(true);
    try {
      setLinks(await apiRequest<LinkCheck[]>(`/admin/ads/${id}/check-link`, { method: 'POST' }));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setChecking(false);
    }
  }
  return (
    <>
      <PageHeader
        title={ad.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={adStatusKey(ad)} />
            {ad.isChange ? <StatusBadge status="pending_review" /> : null}
            <span className="text-muted-foreground">
              {ad.advertiser.businessName ?? ad.advertiser.name} ·{' '}
              <Link className="underline" to={`/admin/campaigns/${ad.campaign.id}`}>
                {ad.campaign.name}
              </Link>
            </span>
          </span>
        }
        actions={
          <>
            {waiting ? (
              <>
                <Button onClick={() => open('approve')}>Approve</Button>
                <Button variant="destructive" onClick={() => open('reject')}>
                  Reject
                </Button>
              </>
            ) : null}
            {ad.status === 'approved' ? (
              <Button variant="outline" onClick={() => open('pause')}>
                Pause
              </Button>
            ) : null}
            {ad.adminHold?.action === 'pause' ? (
              <Button variant="outline" onClick={() => open('release')}>
                Release hold
              </Button>
            ) : null}
            {ad.status !== 'archived' ? (
              <Button variant="outline" onClick={() => open('remove')}>
                Remove
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0 space-y-4">
          {ad.pendingChange ? (
            <Card>
              <CardHeader>
                <CardTitle>Change waiting for review</CardTitle>
                <p className="text-sm text-muted-foreground">
                  Sent {timeAgo(ad.pendingChange.submittedAt)}. Category:{' '}
                  {categoryName(categories.data, ad.pendingChange.categorySlug)}
                </p>
              </CardHeader>
              <CardContent>
                <CreativePreview creative={ad.pendingChange} />
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>{ad.pendingChange ? 'Approved version (running now)' : 'Ad'}</CardTitle>
            </CardHeader>
            <CardContent>
              <CreativePreview creative={ad} />
              {ad.altText ? (
                <p className="mt-3 text-sm text-muted-foreground">Description: “{ad.altText}”</p>
              ) : null}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          {ad.aiReview ? <AiReviewNote note={ad.aiReview} /> : null}
          <Card>
            <CardHeader>
              <CardTitle>Checks</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>
                Category: <strong>{categoryName(categories.data, current)}</strong>
                {detail.data.category?.sensitive
                  ? ' (restricted: shows only on sites that allow it)'
                  : ''}
              </p>
              <p>
                Policy accepted: {ad.policyAcceptedAt ? formatDateTime(ad.policyAcceptedAt) : 'No'}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void checkLinks()}
                disabled={checking}
              >
                <Link2 /> {checking ? 'Checking…' : 'Check landing page'}
              </Button>
              {links?.map((link) => (
                <Alert key={link.url} tone={link.ok && link.https ? 'success' : 'error'}>
                  <span className="block break-all">{link.url}</span>
                  {link.status ? `HTTP ${link.status.toString()}` : link.error}
                  {link.finalUrl && link.finalUrl !== link.url ? (
                    <span className="block break-all">Ends at {link.finalUrl}</span>
                  ) : null}
                  {!link.https ? <span className="block">Not https</span> : null}
                </Alert>
              ))}
              <a
                href={ad.pendingChange?.landingUrl ?? ad.landingUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex items-center gap-1 text-primary underline"
              >
                Open landing page <ExternalLink className="size-3" />
              </a>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Advertiser</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p className="font-medium">{ad.advertiser.businessName ?? ad.advertiser.name}</p>
              <p className="text-muted-foreground">{ad.advertiser.email}</p>
              <Link className="text-primary underline" to={`/admin/users/${ad.advertiser.id}`}>
                Open account
              </Link>
            </CardContent>
          </Card>
          {detail.data.social?.meta || detail.data.social?.google ? (
            <Card>
              <CardHeader>
                <CardTitle>
                  {detail.data.social.meta ? 'Text on Instagram and Facebook' : 'Text on Google'}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p className="text-muted-foreground">
                  Approving this ad sends this text with it. Check it like the ad.
                </p>
                {detail.data.social.meta ? (
                  <dl className="space-y-1">
                    <dt className="font-medium">Headline</dt>
                    <dd>{detail.data.social.meta.headline}</dd>
                    <dt className="font-medium">Text</dt>
                    <dd className="whitespace-pre-line">{detail.data.social.meta.primaryText}</dd>
                    <dt className="font-medium">Button</dt>
                    <dd>{detail.data.social.meta.callToAction.replace(/_/g, ' ')}</dd>
                  </dl>
                ) : null}
                {detail.data.social.google ? (
                  <dl className="space-y-1">
                    <dt className="font-medium">Headlines</dt>
                    <dd>{detail.data.social.google.headlines.join(' · ') || '—'}</dd>
                    <dt className="font-medium">Descriptions</dt>
                    <dd>{detail.data.social.google.descriptions.join(' · ') || '—'}</dd>
                    <dt className="font-medium">Keywords</dt>
                    <dd>
                      {detail.data.social.google.keywords.map((k) => k.text).join(', ') || '—'}
                    </dd>
                  </dl>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>History</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="space-y-2 text-sm">
                {[...detail.data.statusHistory].reverse().map((entry, index) => (
                  <li key={`${entry.at}-${index.toString()}`}>
                    <span className="font-medium">{statusLabel(entry.status)}</span>{' '}
                    <span className="text-muted-foreground">{formatDateTime(entry.at)}</span>
                    {entry.reason ? (
                      <span className="block text-xs">{historyReason(entry.reason)}</span>
                    ) : null}
                    {entry.note ? (
                      <span className="block text-xs text-muted-foreground">“{entry.note}”</span>
                    ) : null}
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={dialog === 'approve'}
        onOpenChange={(next) => !next && setDialog(null)}
        title={ad.isChange ? 'Approve this change?' : 'Approve this ad?'}
        confirmLabel="Approve"
        onConfirm={async () => {
          await apiRequest(`/admin/ads/${id}/approve`, {
            method: 'POST',
            body: {
              ...(note.trim() ? { note: note.trim() } : {}),
              ...(category && category !== current ? { categorySlug: category } : {}),
            },
          });
          await refresh();
          toast.success('Approved');
        }}
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="adminads-category">Category</Label>
            <Combobox
              id="adminads-category"
              options={(categories.data ?? []).map((item) => ({
                value: item.slug,
                label: item.name,
              }))}
              value={category}
              onChange={setCategory}
            />
            <p className="text-xs text-muted-foreground">
              Correct it if the advertiser chose the wrong one.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="approve-note">Note (optional)</Label>
            <Textarea
              id="approve-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={2000}
            />
          </div>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === 'reject'}
        onOpenChange={(next) => !next && setDialog(null)}
        title={ad.isChange ? 'Reject this change?' : 'Reject this ad?'}
        description={
          ad.isChange
            ? 'The approved version keeps running. The advertiser gets an email with the reason.'
            : 'The advertiser gets an email with the reason.'
        }
        confirmLabel="Reject"
        destructive
        confirmDisabled={!reason}
        onConfirm={async () => {
          await apiRequest(`/admin/ads/${id}/reject`, {
            method: 'POST',
            body: { reason, ...(note.trim() ? { note: note.trim() } : {}) },
          });
          await refresh();
          toast.success('Rejected');
        }}
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="adminads-reason">Reason</Label>
            <Combobox
              id="adminads-reason"
              options={REJECTION_OPTIONS}
              value={reason}
              onChange={(value) => setReason(value as AdRejectionReason | undefined)}
              placeholder="Choose a reason"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reject-note">Note to the advertiser (optional)</Label>
            <Textarea
              id="reject-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={2000}
            />
          </div>
        </div>
      </ConfirmDialog>
      {(['pause', 'remove'] as const).map((name) => (
        <ConfirmDialog
          key={name}
          open={dialog === name}
          onOpenChange={(next) => !next && setDialog(null)}
          title={name === 'pause' ? 'Pause this ad?' : 'Remove this ad?'}
          description={
            name === 'pause'
              ? 'The advertiser cannot resume it until you release the hold.'
              : 'Removing is final. The advertiser is told the reason.'
          }
          confirmLabel={name === 'pause' ? 'Pause ad' : 'Remove ad'}
          destructive
          confirmDisabled={note.trim().length < 5}
          onConfirm={async () => {
            await apiRequest(`/admin/ads/${id}/${name}`, {
              method: 'POST',
              body: { reason: note.trim() },
            });
            await refresh();
            toast.success(name === 'pause' ? 'Ad paused' : 'Ad removed');
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={`${name}-reason`}>Reason (shown to the advertiser)</Label>
            <Textarea
              id={`${name}-reason`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
            />
          </div>
        </ConfirmDialog>
      ))}
      <ConfirmDialog
        open={dialog === 'release'}
        onOpenChange={(next) => !next && setDialog(null)}
        title="Release the hold?"
        description="The ad can run again."
        confirmLabel="Release"
        onConfirm={async () => {
          await apiRequest(`/admin/ads/${id}/release`, { method: 'POST' });
          await refresh();
          toast.success('Hold released');
        }}
      />
    </>
  );
}
