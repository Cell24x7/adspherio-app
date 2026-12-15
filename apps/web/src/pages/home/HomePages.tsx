/**
 * Home dashboards (RPT-07, PUB-06, ADM-01): one request per page, refreshed every minute
 * (RPT-05). New accounts also see their next steps.
 */
import type {
  AdminDashboard,
  AdvertiserDashboard,
  DashboardAlert,
  PublisherDashboard,
  SiteInfo,
} from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Info,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Link } from 'react-router';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AreaChart, LineChart } from '@/components/ui/charts';
import { StatCard } from '@/components/ui/stat-card';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { REFRESH_MS, countOf, lastUpdatedText, percentOf, rupeesOf, shortDay } from '@/lib/reports';
import { cn } from '@/lib/utils';
import { vastErrorLabel } from '@/lib/vast';
import { ChannelCards } from '@/pages/reports/AllChannels';

function useDashboard<T>(path: string) {
  return useQuery({
    queryKey: ['dashboard', path],
    queryFn: () => apiRequest<T>(path),
    refetchInterval: REFRESH_MS,
  });
}

function NextSteps({
  steps,
}: {
  steps: { label: string; done?: boolean; soon?: string; to?: string }[];
}) {
  if (steps.every((step) => step.done)) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Next steps</CardTitle>
        <CardDescription>What to do to get going.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-3">
          {steps.map((step) => (
            <li key={step.label} className="flex items-center gap-3 text-sm">
              {step.done ? (
                <CheckCircle2 className="size-5 text-success" />
              ) : (
                <Circle className="size-5 text-muted-foreground" />
              )}
              <span
                className={step.done ? 'text-muted-foreground line-through' : 'text-brand-navy'}
              >
                {step.label}
              </span>
              {step.soon ? <Badge variant="outline">{step.soon}</Badge> : null}
              {step.to && !step.done ? (
                <Link
                  to={step.to}
                  className="ml-auto flex items-center text-xs font-medium text-brand-blue hover:underline"
                >
                  Open <ChevronRight className="size-3" />
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function TwoFactorTip() {
  const me = useCurrentUser();
  if (me.twoFactorEnabled) return null;
  return (
    <Card className="border-brand-blue/30 bg-brand-light-blue">
      <CardContent className="flex flex-col items-start gap-3 pt-6 sm:flex-row sm:items-center">
        <ShieldCheck className="size-6 text-brand-blue" />
        <p className="flex-1 text-sm text-brand-navy">
          Protect your account with two-factor login. Money is involved, so we recommend it.
        </p>
        <Button asChild size="sm">
          <Link to="/settings/security">Turn it on</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

const ALERT_ICON = { info: Info, warning: AlertTriangle, error: XCircle } as const;
const ALERT_STYLE = {
  info: 'border-info/30 bg-info/5',
  warning: 'border-warning/40 bg-warning/5',
  error: 'border-error/40 bg-error/5',
} as const;

function Alerts({ alerts }: { alerts: DashboardAlert[] | undefined }) {
  if (!alerts?.length) return null;
  return (
    <ul className="mb-6 space-y-2" aria-label="Alerts">
      {alerts.map((alert) => {
        const Icon = ALERT_ICON[alert.level];
        return (
          <li
            key={`${alert.kind}:${alert.text}`}
            className={cn(
              'flex items-start gap-3 rounded-card border p-3 text-sm',
              ALERT_STYLE[alert.level],
            )}
          >
            <Icon className="mt-0.5 size-4 shrink-0" />
            <span className="flex-1 text-brand-navy">{alert.text}</span>
            {alert.link ? (
              <Link
                to={alert.link}
                className="shrink-0 font-medium text-brand-blue hover:underline"
              >
                Open
              </Link>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Mounts its children afresh when loading ends. The alerts arrive with the numbers and go above
 * them; with new elements in place of the skeletons nothing on the page moves, so the alerts do
 * not count as a layout shift (CLS).
 */
function Loaded({ loading, children }: { loading: boolean; children: ReactNode }) {
  return (
    <div key={loading ? 'loading' : 'ready'} className="contents">
      {children}
    </div>
  );
}

function Updated({ iso }: { iso: string | null | undefined }) {
  // Keeps its line while loading, so the page does not jump when the time arrives.
  return <p className="mb-4 min-h-4 text-xs text-muted-foreground">{lastUpdatedText(iso)}</p>;
}

const firstName = (name: string) => name.split(' ')[0] ?? name;

// --- RPT-07 ---------------------------------------------------------------------------------

export function AdvertiserHome() {
  const me = useCurrentUser();
  const dash = useDashboard<AdvertiserDashboard>('/advertiser/dashboard');
  const data = dash.data;
  const loading = dash.isPending;
  return (
    <>
      <PageHeader
        title={`Welcome, ${firstName(me.name)}`}
        description="Today's numbers, your wallet and your running campaigns."
        actions={
          <Button asChild>
            <Link to="/advertiser/campaigns/new">New campaign</Link>
          </Button>
        }
      />
      <Updated iso={data?.lastUpdated} />
      <Loaded loading={loading}>
        <Alerts alerts={data?.alerts} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <StatCard
            label="Wallet balance"
            loading={loading}
            value={rupeesOf(data?.walletPaise)}
            hint={
              <Link to="/advertiser/wallet" className="font-medium text-brand-blue hover:underline">
                Add funds
              </Link>
            }
          />
          <StatCard
            label="Spend today"
            loading={loading}
            value={rupeesOf(data?.today.spendPaise)}
          />
          <StatCard
            label="Impressions today"
            loading={loading}
            value={countOf(data?.today.impressions)}
          />
          <StatCard label="Clicks today" loading={loading} value={countOf(data?.today.clicks)} />
          <StatCard
            label="Conversions today"
            loading={loading}
            value={countOf(data?.today.conversions)}
            hint={
              data?.today.conversionValuePaise ? (
                `Value ${rupeesOf(data.today.conversionValuePaise)}`
              ) : (
                <Link
                  to="/advertiser/conversions"
                  className="font-medium text-brand-blue hover:underline"
                >
                  Set up tracking
                </Link>
              )
            }
          />
        </div>
        <div className="mt-6 grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Last 30 days</CardTitle>
              <CardDescription>
                <Link to="/advertiser/reports" className="text-brand-blue hover:underline">
                  Open reports
                </Link>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AreaChart
                data={(data?.last30 ?? []).map((point) => ({
                  x: shortDay(point.date),
                  spend: Math.round(point.spendPaise) / 100,
                }))}
                xKey="x"
                series={[{ key: 'spend', label: 'Spend (₹)' }]}
                formatValue={(value) => `₹${value.toLocaleString('en-IN')}`}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Running campaigns</CardTitle>
              <CardDescription>
                {data?.adsInReview
                  ? `${String(data.adsInReview)} ad${data.adsInReview === 1 ? '' : 's'} waiting for review`
                  : 'Budget used so far'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {(data?.activeCampaigns ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">No campaign is running right now.</p>
              ) : (
                <ul className="space-y-4">
                  {(data?.activeCampaigns ?? []).map((campaign) => {
                    const used = campaign.totalBudgetPaise
                      ? Math.min(
                          100,
                          Math.round((campaign.spentPaise / campaign.totalBudgetPaise) * 100),
                        )
                      : 0;
                    return (
                      <li key={campaign.id} className="text-sm">
                        <Link
                          to={`/advertiser/campaigns/${campaign.id}`}
                          className="font-medium text-brand-navy hover:underline"
                        >
                          {campaign.name}
                        </Link>
                        <div
                          className="mt-1 h-1.5 rounded-full bg-brand-light-blue"
                          role="progressbar"
                          aria-valuenow={used}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`${campaign.name} budget used`}
                        >
                          <div
                            className="h-full rounded-full bg-brand-blue"
                            style={{ width: `${String(used)}%` }}
                          />
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {rupeesOf(campaign.spentPaise)} of {rupeesOf(campaign.totalBudgetPaise)} ·{' '}
                          {rupeesOf(campaign.todaySpentPaise)} today
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
        {/* Same answer as the cards above, so nothing moves once it shows (plan 17 S11). */}
        {data?.channels ? <ChannelCards stats={data.channels} /> : null}
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <NextSteps
            steps={[
              { label: 'Create your account', done: true },
              { label: 'Get approved', done: true },
              {
                label: 'Add funds to your wallet',
                done:
                  (data?.walletPaise ?? 0) > 0 ||
                  (data?.last30 ?? []).some((p) => p.spendPaise > 0),
                to: '/advertiser/wallet',
              },
              {
                label: 'Start your first campaign',
                done:
                  (data?.activeCampaigns.length ?? 0) > 0 ||
                  (data?.last30 ?? []).some((p) => p.impressions > 0),
                to: '/advertiser/campaigns/new',
              },
            ]}
          />
          <TwoFactorTip />
        </div>
      </Loaded>
    </>
  );
}

// --- PUB-06 ---------------------------------------------------------------------------------

export function PublisherHome() {
  const me = useCurrentUser();
  const dash = useDashboard<PublisherDashboard>('/publisher/dashboard');
  const sites = useQuery({
    queryKey: ['publisher', 'sites'],
    queryFn: () => apiRequest<SiteInfo[]>('/publisher/sites'),
  });
  const data = dash.data;
  const loading = dash.isPending;
  const list = sites.data ?? [];
  const approved = list.filter((site) => site.status === 'approved').length;
  return (
    <>
      <PageHeader
        title={`Welcome, ${firstName(me.name)}`}
        description="Estimated earnings, traffic and your best ad units."
      />
      <Updated iso={data?.lastUpdated} />
      <Loaded loading={loading}>
        <Alerts alerts={data?.alerts} />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Earnings today"
            loading={loading}
            value={rupeesOf(data?.earnings.todayPaise)}
            hint="Estimated"
          />
          <StatCard
            label="Yesterday"
            loading={loading}
            value={rupeesOf(data?.earnings.yesterdayPaise)}
          />
          <StatCard
            label="Last 7 days"
            loading={loading}
            value={rupeesOf(data?.earnings.last7Paise)}
          />
          <StatCard
            label="This month"
            loading={loading}
            value={rupeesOf(data?.earnings.monthPaise)}
          />
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard
            label="Impressions (7 days)"
            loading={loading}
            value={countOf(data?.last7.impressions)}
          />
          <StatCard label="Clicks (7 days)" loading={loading} value={countOf(data?.last7.clicks)} />
          <StatCard label="CTR" loading={loading} value={percentOf(data?.last7.ctr)} />
          <StatCard
            label="eCPM"
            loading={loading}
            value={rupeesOf(data?.last7.ecpmPaise)}
            hint="Per 1,000 impressions"
          />
          <StatCard
            label="Fill rate"
            loading={loading}
            value={percentOf(data?.last7.fillRate)}
            hint="Requests with a paid ad"
          />
        </div>
        <div className="mt-6 grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Earnings, last 30 days</CardTitle>
              <CardDescription>
                <Link to="/publisher/reports" className="text-brand-blue hover:underline">
                  Open reports
                </Link>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AreaChart
                data={(data?.last30 ?? []).map((point) => ({
                  x: shortDay(point.date),
                  earnings: Math.round(point.publisherRevenuePaise) / 100,
                }))}
                xKey="x"
                series={[{ key: 'earnings', label: 'Earnings (₹)' }]}
                formatValue={(value) => `₹${value.toLocaleString('en-IN')}`}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Balance</CardTitle>
              <CardDescription>
                Earnings are final after the monthly invalid-traffic review.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                {[
                  ['Pending', data?.balance.pendingPaise],
                  ['Available for payout', data?.balance.availablePaise],
                  ['On hold', data?.balance.onHoldPaise],
                  ['Paid', data?.balance.paidPaise],
                ].map(([label, value]) => (
                  <div key={label as string} className="flex justify-between">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums">
                      {rupeesOf(value as number | undefined)}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        </div>
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <TopList
            title="Top websites (7 days)"
            rows={(data?.topSites ?? []).map((row) => ({
              id: row.id,
              label: row.label,
              sub: `${countOf(row.impressions)} impressions`,
              value: rupeesOf(row.earningsPaise),
            }))}
          />
          <TopList
            title="Top ad units (7 days)"
            rows={(data?.topUnits ?? []).map((row) => ({
              id: row.id,
              label: row.label,
              sub: `${row.site} · ${countOf(row.impressions)} impressions`,
              value: rupeesOf(row.earningsPaise),
            }))}
          />
        </div>
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <NextSteps
            steps={[
              { label: 'Create your account', done: true },
              { label: 'Get approved', done: true },
              { label: 'Add your website', done: list.length > 0, to: '/publisher/sites' },
              {
                label: 'Prove you own it',
                done: list.some((site) => site.verification.verifiedAt),
                to: list[0] ? `/publisher/sites/${list[0].id}` : '/publisher/sites',
              },
              { label: 'Get it approved', done: approved > 0 },
              {
                label: 'Create an ad unit and add the code',
                done: list.some((site) => site.adUnitCount > 0),
                to: '/publisher/install-guide',
              },
              {
                label: 'Add your PAN and payout details (KYC)',
                done: !data?.alerts.some((alert) => alert.kind === 'kyc_needed'),
                to: '/publisher/payouts/kyc',
              },
            ]}
          />
          <TwoFactorTip />
        </div>
      </Loaded>
    </>
  );
}

function TopList({
  title,
  rows,
}: {
  title: string;
  rows: { id: string; label: string; sub: string; value: string }[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No earnings yet. Numbers show up a minute or two after ads are shown.
          </p>
        ) : (
          <ul className="divide-y text-sm">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-medium text-brand-navy">{row.label}</span>
                  <span className="block text-xs text-muted-foreground">{row.sub}</span>
                </span>
                <span className="font-medium tabular-nums">{row.value}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// --- ADM-01 ---------------------------------------------------------------------------------

/**
 * The most frequent VAST error codes players reported in the last 7 days (plan 14 V13). Shown at
 * the bottom of the dashboard and only when there are any, so nothing above it moves.
 */
function VastErrors({ errors }: { errors: AdminDashboard['vastErrors7'] | undefined }) {
  if (!errors?.length) return null;
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Video player errors (7 days)</CardTitle>
        <CardDescription>
          Error codes that publishers’ video players sent for in-stream ads, most frequent first.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">
                Code
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                What it means
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Times
              </th>
            </tr>
          </thead>
          <tbody>
            {errors.map((row) => (
              <tr key={row.code} className="border-b last:border-0">
                <td className="py-2 pr-3 font-mono">{row.code === 'other' ? 'Other' : row.code}</td>
                <td className="py-2 pr-3">{vastErrorLabel(row.code)}</td>
                <td className="py-2 text-right tabular-nums">{countOf(row.count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export function AdminHome() {
  const dash = useDashboard<AdminDashboard>('/admin/dashboard');
  const data = dash.data;
  const loading = dash.isPending;
  const waiting: { label: string; value: number | undefined; to?: string; soon?: string }[] = [
    {
      label: 'Advertisers to approve',
      value: data?.waiting.advertisers,
      to: '/admin/advertisers?status=pending_approval',
    },
    {
      label: 'Publishers to approve',
      value: data?.waiting.publishers,
      to: '/admin/publishers?status=pending_approval',
    },
    { label: 'Websites to approve', value: data?.waiting.sites, to: '/admin/sites' },
    { label: 'Ads to review', value: data?.waiting.ads, to: '/admin/ads' },
    { label: 'Fraud alerts', value: data?.waiting.fraudAlerts, to: '/admin/fraud' },
    { label: 'KYC to review', value: data?.waiting.kyc, to: '/admin/finance?tab=kyc' },
    { label: 'Refund requests', value: data?.waiting.refunds, to: '/admin/finance?tab=refunds' },
    { label: 'Payouts to approve', value: data?.waiting.payouts, to: '/admin/finance?tab=payouts' },
  ];
  return (
    <>
      <PageHeader
        title="Admin dashboard"
        description="Money, activity and everything waiting for you."
      />
      <Updated iso={data?.lastUpdated} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Ad spend today"
          loading={loading}
          value={rupeesOf(data?.today.spendPaise)}
          hint={`This month ${rupeesOf(data?.month.spendPaise)}`}
        />
        <StatCard
          label="Platform revenue today"
          loading={loading}
          value={rupeesOf(data?.today.platformRevenuePaise)}
          hint={`This month ${rupeesOf(data?.month.platformRevenuePaise)}`}
        />
        <StatCard
          label="Publisher earnings today"
          loading={loading}
          value={rupeesOf(data?.today.publisherRevenuePaise)}
          hint={`This month ${rupeesOf(data?.month.publisherRevenuePaise)}`}
        />
        <StatCard
          label="Top-ups today"
          loading={loading}
          value={rupeesOf(data?.today.topupsPaise)}
          hint={`This month ${rupeesOf(data?.month.topupsPaise)}`}
        />
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Running campaigns"
          loading={loading}
          value={countOf(data?.activeCampaigns)}
        />
        <StatCard label="Approved websites" loading={loading} value={countOf(data?.activeSites)} />
        <Link
          to="/admin/fraud"
          className="rounded-card focus-visible:ring-2 focus-visible:ring-ring"
        >
          <StatCard
            label="Invalid traffic (7 days)"
            loading={loading}
            value={percentOf(data?.invalidRate7, 1)}
            hint="Open the fraud dashboard"
          />
        </Link>
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Last 30 days</CardTitle>
            <CardDescription>
              <Link to="/admin/reports" className="text-brand-blue hover:underline">
                Open platform reports
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <LineChart
              data={(data?.last30 ?? []).map((point) => ({
                x: shortDay(point.date),
                spend: Math.round(point.spendPaise) / 100,
                profit: Math.round(point.platformRevenuePaise) / 100,
              }))}
              xKey="x"
              series={[
                { key: 'spend', label: 'Ad spend (₹)' },
                { key: 'profit', label: 'Platform revenue (₹)' },
              ]}
              formatValue={(value) => `₹${value.toLocaleString('en-IN')}`}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Waiting for action</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {waiting.map((item) => (
                <li key={item.label} className="flex items-center justify-between gap-2 py-2">
                  {item.to ? (
                    <Link to={item.to} className="text-brand-navy hover:underline">
                      {item.label}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">{item.label}</span>
                  )}
                  <span className="flex items-center gap-2">
                    {item.soon ? <Badge variant="outline">{item.soon}</Badge> : null}
                    <Badge variant={item.value ? 'accent' : 'outline'}>
                      {loading ? '…' : countOf(item.value ?? 0)}
                    </Badge>
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
      <VastErrors errors={data?.vastErrors7} />
    </>
  );
}
