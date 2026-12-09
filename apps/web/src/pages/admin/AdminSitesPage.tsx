import {
  SITE_REJECTION_REASON_LABELS,
  SiteStatus,
  type AdUnitInfo,
  type SiteInfo,
} from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, formatDateTime } from '@/lib/format';
import {
  LANGUAGE_OPTIONS,
  METHOD_LABELS,
  PLACEMENT_LABELS,
  categoryName,
  useCategories,
} from '@/lib/sites';

interface AdminSiteItem extends SiteInfo {
  publisher: { id: string; name: string; email: string; displayName: string | null };
}

interface AdminSiteDetail {
  site: AdminSiteItem;
  otherPublishersWithDomain: number;
  statusHistory: { status: string; at: string; reason: string | null; note: string | null }[];
  block: { reason: string; at: string } | null;
  units: AdUnitInfo[];
}

const ALL = 'all';

/** History reasons are a rejection reason or, for "verified", the method that worked. */
function reasonLabel(reason: string): string {
  const labels: Record<string, string> = { ...SITE_REJECTION_REASON_LABELS, ...METHOD_LABELS };
  return labels[reason] ?? reason;
}

/** ADM-03: the review queue and every website. */
export function AdminSitesPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const categories = useCategories();
  const view = params.get('view') ?? 'queue';
  const query = {
    page: Number(params.get('page') ?? 1),
    limit: 20,
    q: params.get('q') ?? undefined,
    status: view === 'queue' ? SiteStatus.PendingApproval : (params.get('status') ?? undefined),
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
    queryKey: ['admin', 'sites', query],
    queryFn: () => apiList<AdminSiteItem>('/admin/sites', { query }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<AdminSiteItem>[] = [
    {
      key: 'domain',
      header: 'Website',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.domain}</p>
          <p className="text-xs text-muted-foreground">{row.name}</p>
        </div>
      ),
    },
    {
      key: 'publisher',
      header: 'Publisher',
      cell: (row) => (
        <div>
          <p>{row.publisher.displayName ?? row.publisher.name}</p>
          <p className="text-xs text-muted-foreground">{row.publisher.email}</p>
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Topic',
      cell: (row) => categoryName(categories.data, row.primaryCategory),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'visitors',
      header: 'Visitors / month',
      align: 'right',
      cell: (row) =>
        row.monthlyVisitors === null ? '—' : row.monthlyVisitors.toLocaleString('en-IN'),
    },
    { key: 'added', header: 'Added', cell: (row) => formatDate(row.createdAt) },
  ];
  return (
    <>
      <PageHeader title="Websites" description="Review new websites and manage approved ones." />
      <Tabs
        value={view}
        onValueChange={(value) =>
          set({ view: value === 'queue' ? undefined : value, status: undefined })
        }
        className="mb-4"
      >
        <TabsList>
          <TabsTrigger value="queue">Waiting for approval</TabsTrigger>
          <TabsTrigger value="all">All websites</TabsTrigger>
        </TabsList>
      </Tabs>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={(page) => set({ page: String(page) })}
        search={query.q}
        onSearchChange={(value) => set({ q: value || undefined })}
        searchPlaceholder="Domain or name"
        onRowClick={(row) => void navigate(`/admin/sites/${row.id}`)}
        filters={
          view === 'all' ? (
            <Select
              value={query.status ?? ALL}
              onValueChange={(value) => set({ status: value === ALL ? undefined : value })}
            >
              <SelectTrigger className="sm:w-52" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All statuses</SelectItem>
                {Object.values(SiteStatus).map((status) => (
                  <SelectItem key={status} value={status}>
                    {statusLabel(status)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : undefined
        }
        empty={
          view === 'queue'
            ? {
                title: 'Nothing to review',
                description: 'New websites show here once the publisher has verified them.',
              }
            : { title: 'No websites found' }
        }
      />
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b py-2 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right text-brand-navy">{children}</span>
    </div>
  );
}

type Action = 'approve' | 'reject' | 'block' | 'unblock' | 'category' | null;

/** ADM-03: one website with the review actions. */
export function AdminSiteDetailPage() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const categories = useCategories();
  const detail = useQuery({
    queryKey: ['admin', 'sites', 'detail', id],
    queryFn: () => apiRequest<AdminSiteDetail>(`/admin/sites/${id}`),
  });
  const [action, setAction] = useState<Action>(null);
  const [reason, setReason] = useState<string>('not_enough_content');
  const [note, setNote] = useState('');
  const [primary, setPrimary] = useState<string | null>(null);
  const [secondary, setSecondary] = useState<string | null>(null);
  if (!detail.data) return <PageSpinner />;
  const { site, statusHistory, block, units, otherPublishersWithDomain } = detail.data;
  const options = (categories.data ?? [])
    .filter((category) => !category.sensitive)
    .map((category) => ({ value: category.slug, label: category.name }));
  const run = async (
    path: string,
    body: unknown,
    done: string,
    method: 'POST' | 'PUT' = 'POST',
  ) => {
    try {
      await apiRequest(`/admin/sites/${id}/${path}`, { method, body });
      toast.success(done);
      setAction(null);
      setNote('');
      await client.invalidateQueries({ queryKey: ['admin', 'sites'] });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const language = LANGUAGE_OPTIONS.find((option) => option.value === site.language)?.label;
  return (
    <>
      <PageHeader
        title={site.domain}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {site.name} <StatusBadge status={site.status} />
          </span>
        }
        actions={
          <>
            <Button variant="outline" asChild>
              <a href={`https://${site.domain}/`} target="_blank" rel="noreferrer">
                <ExternalLink /> Open website
              </a>
            </Button>
            {site.status === 'pending_approval' ? (
              <>
                <Button variant="destructive" onClick={() => setAction('reject')}>
                  Reject
                </Button>
                <Button onClick={() => setAction('approve')}>Approve</Button>
              </>
            ) : null}
            {site.status === 'blocked' ? (
              <Button onClick={() => setAction('unblock')}>Unblock</Button>
            ) : (
              <Button variant="destructive" onClick={() => setAction('block')}>
                Block
              </Button>
            )}
          </>
        }
      />
      {otherPublishersWithDomain > 0 ? (
        <Alert tone="warning" title="Same domain on another account" className="mb-4">
          {otherPublishersWithDomain} other publisher account
          {otherPublishersWithDomain === 1 ? ' has' : 's have'} added {site.domain}. Check who
          really owns it before approving.
        </Alert>
      ) : null}
      {block ? (
        <Alert tone="error" title={`Blocked on ${formatDate(block.at)}`} className="mb-4">
          {block.reason}
        </Alert>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Website</CardTitle>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPrimary(site.primaryCategory);
                setSecondary(site.secondaryCategory);
                setAction('category');
              }}
            >
              Change topic
            </Button>
          </CardHeader>
          <CardContent>
            <Row label="Publisher">
              <Link
                className="text-brand-blue hover:underline"
                to={`/admin/users/${site.publisher.id}`}
              >
                {site.publisher.displayName ?? site.publisher.name}
              </Link>
            </Row>
            <Row label="Main topic">{categoryName(categories.data, site.primaryCategory)}</Row>
            <Row label="Second topic">{categoryName(categories.data, site.secondaryCategory)}</Row>
            <Row label="Language">{language ?? site.language}</Row>
            <Row label="Visitors a month">
              {site.monthlyVisitors === null ? '—' : site.monthlyVisitors.toLocaleString('en-IN')}
            </Row>
            <Row label="Ownership">
              {site.verification.verifiedAt
                ? `${METHOD_LABELS[site.verification.method ?? 'meta_tag']}, ${formatDate(site.verification.verifiedAt)}`
                : 'Not verified'}
              {site.verification.failingSince ? ' (failing weekly check)' : ''}
            </Row>
            <Row label="ads.txt">{statusLabel(site.adsTxt.status)}</Row>
            <Row label="Blocked topics">
              {site.categoryRules.blocked.length
                ? site.categoryRules.blocked
                    .map((slug) => categoryName(categories.data, slug))
                    .join(', ')
                : 'None'}
            </Row>
            <Row label="Sensitive topics allowed">
              {site.categoryRules.allowedSensitive.length
                ? site.categoryRules.allowedSensitive
                    .map((slug) => categoryName(categories.data, slug))
                    .join(', ')
                : 'None'}
            </Row>
            {site.description ? (
              <p className="pt-3 text-sm text-muted-foreground">{site.description}</p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>History</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-3">
              {[...statusHistory].reverse().map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge status={entry.status} />
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(entry.at)}
                    </span>
                  </div>
                  {entry.reason ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {reasonLabel(entry.reason)}
                      {entry.note ? `: ${entry.note}` : ''}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Ad units ({units.length})</CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable
              columns={[
                { key: 'name', header: 'Name', cell: (row: AdUnitInfo) => row.name },
                {
                  key: 'format',
                  header: 'Format',
                  cell: (row: AdUnitInfo) =>
                    row.format === 'video' ? 'Video' : `Banner ${row.sizes.join(', ')}`,
                },
                {
                  key: 'placement',
                  header: 'Placement',
                  cell: (row: AdUnitInfo) => PLACEMENT_LABELS[row.placement],
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (row: AdUnitInfo) => <StatusBadge status={row.status} />,
                },
                {
                  key: 'created',
                  header: 'Created',
                  cell: (row: AdUnitInfo) => formatDate(row.createdAt),
                },
              ]}
              rows={units}
              rowKey={(row) => row.id}
              empty={{ title: 'No ad units yet' }}
            />
          </CardContent>
        </Card>
      </div>

      <ConfirmDialog
        open={action === 'approve'}
        onOpenChange={(open) => !open && setAction(null)}
        title={`Approve ${site.domain}?`}
        description="Ads start serving on its active units. The publisher gets an email."
        confirmLabel="Approve"
        onConfirm={() => run('approve', undefined, 'Website approved')}
      />
      <ConfirmDialog
        open={action === 'reject'}
        onOpenChange={(open) => !open && setAction(null)}
        title={`Reject ${site.domain}?`}
        description="The publisher sees the reason and your note, and can ask for another review."
        confirmLabel="Reject"
        destructive
        onConfirm={() =>
          run(
            'reject',
            { reason, ...(note.trim() ? { note: note.trim() } : {}) },
            'Website rejected',
          )
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="reject-reason">Reason</Label>
            <Select value={reason} onValueChange={setReason}>
              <SelectTrigger id="reject-reason">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SITE_REJECTION_REASON_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reject-note">What should they fix? (optional)</Label>
            <Textarea
              id="reject-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={2000}
            />
          </div>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={action === 'block'}
        onOpenChange={(open) => !open && setAction(null)}
        title={`Block ${site.domain}?`}
        description="Ads stop at once and the publisher cannot edit the website. The publisher gets an email with your reason."
        confirmLabel="Block"
        destructive
        confirmDisabled={note.trim().length < 5}
        onConfirm={() => run('block', { reason: note.trim() }, 'Website blocked')}
      >
        <div className="space-y-1.5">
          <Label htmlFor="block-reason">Reason (shown to the publisher)</Label>
          <Textarea
            id="block-reason"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={2000}
          />
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={action === 'unblock'}
        onOpenChange={(open) => !open && setAction(null)}
        title={`Unblock ${site.domain}?`}
        description="It goes back to the status it had before it was blocked."
        confirmLabel="Unblock"
        onConfirm={() => run('unblock', undefined, 'Website unblocked')}
      />
      <ConfirmDialog
        open={action === 'category'}
        onOpenChange={(open) => !open && setAction(null)}
        title="Change topic"
        description="Advertisers choose websites by topic, so use the one that fits most pages."
        confirmLabel="Save"
        confirmDisabled={!primary || primary === secondary}
        onConfirm={() =>
          run(
            'category',
            { primaryCategory: primary, secondaryCategory: secondary },
            'Topic changed',
            'PUT',
          )
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="adminsites-main-topic">Main topic</Label>
            <Combobox
              id="adminsites-main-topic"
              options={options}
              value={primary ?? undefined}
              onChange={(value) => setPrimary(value ?? null)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adminsites-second-topic">Second topic</Label>
            <Combobox
              id="adminsites-second-topic"
              options={options}
              value={secondary ?? undefined}
              onChange={(value) => setSecondary(value ?? null)}
              placeholder="None"
            />
          </div>
        </div>
      </ConfirmDialog>
    </>
  );
}
