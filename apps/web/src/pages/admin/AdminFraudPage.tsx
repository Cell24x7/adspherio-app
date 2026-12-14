import type { FraudOverview, TrafficRow } from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LineChart } from '@/components/ui/charts';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatCard } from '@/components/ui/stat-card';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { reasonLabel } from '@/lib/fraud';
import { formatDateTime } from '@/lib/format';
import { REFRESH_MS, countOf, percentOf, rupeesOf, shortDay } from '@/lib/reports';

type SiteRow = FraudOverview['sites'][number];
type PublisherRow = FraudOverview['publishers'][number];
type Action =
  | { kind: 'block'; site: SiteRow }
  | { kind: 'reverse'; site: SiteRow }
  | { kind: 'hold'; publisher: PublisherRow }
  | null;

const ALERT_LABEL: Record<string, string> = {
  ivt_spike: 'Invalid traffic spike',
  ctr_anomaly: 'Unusual click rate',
  click_spike: 'Click spike',
  ip_concentration: 'Traffic from few IPs',
  domain_mismatch: 'Ads on another domain',
};

const metric = (value: unknown) =>
  typeof value === 'number'
    ? value.toLocaleString('en-IN')
    : typeof value === 'string'
      ? value
      : '';

const rateBadge = (row: TrafficRow) => {
  const rate = row.invalidRate ?? 0;
  return (
    <Badge variant={rate >= 0.3 ? 'error' : rate >= 0.1 ? 'warning' : 'outline'}>
      {percentOf(row.invalidRate, 1)}
    </Badge>
  );
};

/**
 * Fraud dashboard (FRD-06): invalid traffic per site and publisher, a trend, the most suspicious
 * IPs (hashed), open alerts, and the actions: block site, reverse charges, hold earnings,
 * suspend publisher, block IPs. Every action is audit logged.
 */
export function AdminFraudPage() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [days, setDays] = useState('7');
  const [action, setAction] = useState<Action>(null);
  const [reason, setReason] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const overview = useQuery({
    queryKey: ['admin', 'fraud', 'overview', days],
    queryFn: () => apiRequest<FraudOverview>('/admin/fraud/overview', { query: { days } }),
    refetchInterval: REFRESH_MS,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'fraud'] });
  const data = overview.data;

  const open = (next: Action) => {
    setReason('');
    const now = new Date();
    const toLocal = (date: Date) =>
      new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    setFrom(toLocal(new Date(now.getTime() - 24 * 3_600_000)));
    setTo(toLocal(now));
    setAction(next);
  };

  const run = async () => {
    if (!action) return;
    try {
      if (action.kind === 'block') {
        await apiRequest(`/admin/sites/${action.site.id}/block`, {
          method: 'POST',
          body: { reason },
        });
        toast.success(`${action.site.label} is blocked: it gets no more ads.`);
      } else if (action.kind === 'reverse') {
        const result = await apiRequest<{ events: number; creditedPaise: number }>(
          '/admin/fraud/reversals',
          {
            method: 'POST',
            body: {
              siteId: action.site.id,
              from: new Date(from).toISOString(),
              to: new Date(to).toISOString(),
              reason,
            },
          },
        );
        toast.success(
          `${countOf(result.events)} events reversed; ${rupeesOf(result.creditedPaise)} credited back to advertisers.`,
        );
      } else {
        const hold = !action.publisher.earningsHold;
        await apiRequest(`/admin/fraud/publishers/${action.publisher.id}/earnings-hold`, {
          method: 'POST',
          body: hold ? { hold, reason } : { hold },
        });
        toast.success(hold ? 'Earnings are on hold.' : 'Earnings are released.');
      }
      setAction(null);
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const updateAlert = async (id: string, status: 'acknowledged' | 'resolved' | 'dismissed') => {
    try {
      await apiRequest(`/admin/fraud/alerts/${id}`, { method: 'POST', body: { status } });
      toast.success('Alert updated');
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const siteColumns: Column<SiteRow>[] = [
    {
      key: 'site',
      header: 'Website',
      cell: (row) => <span className="font-medium text-brand-navy">{row.label}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => (
        <Badge variant={row.status === 'blocked' ? 'error' : 'outline'}>
          {row.status.replace('_', ' ')}
        </Badge>
      ),
    },
    {
      key: 'impressions',
      header: 'Valid impressions',
      align: 'right',
      cell: (row) => countOf(row.impressions),
    },
    {
      key: 'invalid',
      header: 'Invalid',
      align: 'right',
      cell: (row) => countOf(row.invalidImpressions + row.invalidClicks),
    },
    { key: 'rate', header: 'Invalid share', align: 'right', cell: rateBadge },
  ];
  const publisherColumns: Column<PublisherRow>[] = [
    {
      key: 'publisher',
      header: 'Publisher',
      cell: (row) => (
        <Link
          to={`/admin/users/${row.id}`}
          className="font-medium text-brand-blue hover:underline"
          onClick={(event) => event.stopPropagation()}
        >
          {row.label}
        </Link>
      ),
    },
    {
      key: 'impressions',
      header: 'Valid impressions',
      align: 'right',
      cell: (row) => countOf(row.impressions),
    },
    { key: 'rate', header: 'Invalid share', align: 'right', cell: rateBadge },
    {
      key: 'hold',
      header: 'Earnings',
      cell: (row) =>
        row.earningsHold ? (
          <Badge variant="warning">On hold</Badge>
        ) : (
          <Badge variant="outline">Normal</Badge>
        ),
    },
  ];

  const title =
    action?.kind === 'block'
      ? `Block ${action.site.label}?`
      : action?.kind === 'reverse'
        ? `Reverse charges on ${action.site.label}`
        : action?.kind === 'hold'
          ? action.publisher.earningsHold
            ? `Release ${action.publisher.label}'s earnings?`
            : `Hold ${action.publisher.label}'s earnings`
          : '';
  const needsReason = !(action?.kind === 'hold' && action.publisher.earningsHold);

  return (
    <>
      <PageHeader
        title="Fraud"
        description="Invalid traffic is never billed. Look into sites with a high share, then block, reverse or hold."
        actions={
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger className="w-40" aria-label="Period">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">Last 24 hours</SelectItem>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Valid impressions"
          loading={overview.isPending}
          value={countOf(data?.totals.impressions)}
        />
        <StatCard
          label="Invalid impressions"
          loading={overview.isPending}
          value={countOf(data?.totals.invalidImpressions)}
        />
        <StatCard
          label="Invalid clicks"
          loading={overview.isPending}
          value={countOf(data?.totals.invalidClicks)}
        />
        <StatCard
          label="Invalid share"
          loading={overview.isPending}
          value={percentOf(data?.totals.invalidRate, 1)}
          hint="Of all impressions"
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Invalid share by day</CardTitle>
          </CardHeader>
          <CardContent>
            <LineChart
              data={(data?.trend ?? []).map((row) => ({
                x: shortDay(row.date),
                rate: row.invalidRate === null ? 0 : Math.round(row.invalidRate * 1_000) / 10,
              }))}
              xKey="x"
              series={[{ key: 'rate', label: 'Invalid %' }]}
              formatValue={(value) => `${value.toString()}%`}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Open alerts</CardTitle>
            <CardDescription>
              Raised every hour for unusual click rates and invalid traffic spikes.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {(data?.alerts ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No open alerts.</p>
            ) : (
              <ul className="divide-y">
                {(data?.alerts ?? []).map((alert) => (
                  <li key={alert.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <Badge variant={alert.severity === 'high' ? 'error' : 'warning'}>
                      {ALERT_LABEL[alert.type] ?? alert.type}
                    </Badge>
                    <span className="font-medium">{alert.site ?? 'Platform'}</span>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(alert.createdAt)}
                      {alert.metrics.invalidPercent !== undefined
                        ? ` · ${metric(alert.metrics.invalidPercent)}% invalid`
                        : ''}
                      {alert.metrics.ctrPercent !== undefined
                        ? ` · CTR ${metric(alert.metrics.ctrPercent)}%`
                        : ''}
                    </span>
                    <span className="ml-auto flex gap-1">
                      {alert.status === 'open' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void updateAlert(alert.id, 'acknowledged')}
                        >
                          Looking into it
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void updateAlert(alert.id, 'resolved')}
                      >
                        Resolved
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void updateAlert(alert.id, 'dismissed')}
                      >
                        Dismiss
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <h2 className="mt-8 mb-3 text-lg">Websites with the most invalid traffic</h2>
      <DataTable
        columns={siteColumns}
        rows={data?.sites}
        rowKey={(row) => row.id}
        loading={overview.isFetching}
        rowActions={[
          { label: 'Reverse charges…', onSelect: (row) => open({ kind: 'reverse', site: row }) },
          {
            label: 'Block site…',
            destructive: true,
            onSelect: (row) => open({ kind: 'block', site: row }),
            hidden: (row) => row.status === 'blocked',
          },
          { label: 'Open site', onSelect: (row) => void navigate(`/admin/sites/${row.id}`) },
        ]}
        empty={{
          title: 'Nothing suspicious',
          description: 'No website has invalid traffic in this period.',
        }}
      />

      <h2 className="mt-8 mb-3 text-lg">Publishers</h2>
      <DataTable
        columns={publisherColumns}
        rows={data?.publishers}
        rowKey={(row) => row.id}
        loading={overview.isFetching}
        rowActions={[
          {
            label: 'Hold earnings…',
            onSelect: (row) => open({ kind: 'hold', publisher: row }),
            hidden: (row) => Boolean(row.earningsHold),
          },
          {
            label: 'Release earnings',
            onSelect: (row) => open({ kind: 'hold', publisher: row }),
            hidden: (row) => !row.earningsHold,
          },
          {
            label: 'Suspend publisher…',
            destructive: true,
            onSelect: (row) => void navigate(`/admin/users/${row.id}`),
          },
        ]}
        empty={{ title: 'Nothing suspicious' }}
      />

      <Card className="mt-8">
        <CardHeader>
          <CardTitle>Most invalid traffic by IP (last 24 hours)</CardTitle>
          <CardDescription>
            IPs are stored only as keyed hashes. To block an address or range, add it on the{' '}
            <Link to="/admin/blocklist" className="text-brand-blue hover:underline">
              blocklist
            </Link>
            ; cloud data-centre ranges are blocked already.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(data?.suspiciousIps ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No invalid traffic in the last 24 hours.
            </p>
          ) : (
            <ul className="divide-y text-sm">
              {(data?.suspiciousIps ?? []).map((ip) => (
                <li key={ip.ipHash} className="flex flex-wrap items-center gap-3 py-2">
                  <code className="text-xs">{ip.ipHash}…</code>
                  <span>{countOf(ip.invalidEvents)} invalid events</span>
                  <span className="text-muted-foreground">
                    on {ip.sites} site{ip.sites === 1 ? '' : 's'}
                  </span>
                  <span className="flex flex-wrap gap-1">
                    {ip.reasons.map((item) => (
                      <Badge key={item} variant="outline">
                        {reasonLabel(item)}
                      </Badge>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={action !== null} onOpenChange={(next) => !next && setAction(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {action?.kind === 'block'
                ? 'The site gets no more ads at once. The publisher is told the reason.'
                : action?.kind === 'reverse'
                  ? 'Billed events in this time range are marked invalid. Advertisers get the money back, and estimated publisher earnings are reduced.'
                  : action?.kind === 'hold' && !action.publisher.earningsHold
                    ? 'No payout is made while earnings are on hold. Ads keep running.'
                    : 'Payouts can be made again.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {action?.kind === 'reverse' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="rev-from">From</Label>
                  <Input
                    id="rev-from"
                    type="datetime-local"
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rev-to">To</Label>
                  <Input
                    id="rev-to"
                    type="datetime-local"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                  />
                </div>
              </div>
            ) : null}
            {needsReason ? (
              <div className="space-y-1.5">
                <Label htmlFor="fraud-reason">Reason</Label>
                <Textarea
                  id="fraud-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={3}
                />
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAction(null)}>
              Cancel
            </Button>
            <Button
              variant={action?.kind === 'block' ? 'destructive' : 'default'}
              disabled={needsReason && reason.trim().length < (action?.kind === 'reverse' ? 10 : 5)}
              onClick={() => void run()}
            >
              {action?.kind === 'block'
                ? 'Block site'
                : action?.kind === 'reverse'
                  ? 'Reverse charges'
                  : action?.kind === 'hold' && action.publisher.earningsHold
                    ? 'Release'
                    : 'Hold earnings'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
