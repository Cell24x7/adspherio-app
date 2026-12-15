/**
 * Admin "AI assistant" page (plan 16 A7, A8, A11, A12): the switch and the limits (saved into the
 * business settings), usage by day and feature, this month's spend against the budget, what
 * happened to the requests, and how often reviewers agreed with the AI notes, by week.
 */
import {
  istDayKey,
  type AiAgreementWeek,
  type AiResult,
  type AiSettingsInfo,
  type AiSettingsRequest,
  type AiUsageReport,
  type AiUsageRow,
} from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BarChart, LineChart } from '@/components/ui/charts';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Alert, Skeleton } from '@/components/ui/feedback';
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
import { Switch } from '@/components/ui/switch';
import { TestModeBadge } from '@/features/ai/AiBits';
import { PageHeader } from '@/layouts/PanelLayout';
import {
  AI_FEATURE_LABELS,
  AI_RESULT_LABELS,
  aiKeys,
  centsFromDollarText,
  dollarTextFromCents,
  percentFromBps,
  spentBps,
  usdFromCents,
  usdFromMicros,
} from '@/lib/ai';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/format';
import { countOf, shortDay } from '@/lib/reports';
import { cn } from '@/lib/utils';

const DAY_MS = 86_400_000;
const RESULTS: AiResult[] = ['ok', 'refused', 'invalid', 'error', 'limited'];
const AGREEMENT_WEEKS = 12;

/** The last `days` India days, today included. */
function rangeOf(days: number): { from: string; to: string } {
  const now = Date.now();
  return {
    from: istDayKey(new Date(now - (days - 1) * DAY_MS)),
    to: istDayKey(new Date(now)),
  };
}

/** Whole-number share in basis points, for "12.5%". */
const shareBps = (part: number, whole: number) =>
  whole > 0 ? Math.round((part * 10_000) / whole) : null;

// ---------------------------------------------------------------------------------------------
// Switch and limits
// ---------------------------------------------------------------------------------------------

type SettingsField =
  | 'aiDailyRequestsPerAccount'
  | 'aiMonthlyBudgetUsdCents'
  | 'aiAccountMonthlyShareBps'
  | 'aiDailyReviewsPerAccount';
const SETTINGS_FIELDS: readonly string[] = [
  'aiDailyRequestsPerAccount',
  'aiMonthlyBudgetUsdCents',
  'aiAccountMonthlyShareBps',
  'aiDailyReviewsPerAccount',
];

/** "20" or "12.5" (per cent, up to 2 decimals) → basis points; null when not a share. */
function bpsFromPercentText(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const bps = Math.round(Number(value) * 100);
  return bps <= 10_000 ? bps : null;
}

const wholeCount = (text: string) => (/^\d{1,5}$/.test(text.trim()) ? Number(text.trim()) : null);

function SettingsForm({ settings }: { settings: AiSettingsInfo }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(settings.aiEnabled);
  const [daily, setDaily] = useState(settings.aiDailyRequestsPerAccount.toString());
  const [budget, setBudget] = useState(dollarTextFromCents(settings.aiMonthlyBudgetUsdCents));
  const [share, setShare] = useState((settings.aiAccountMonthlyShareBps / 100).toString());
  const [reviews, setReviews] = useState(settings.aiDailyReviewsPerAccount.toString());
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Partial<Record<SettingsField, string>>>({});
  const save = useMutation({
    mutationFn: (body: AiSettingsRequest) =>
      apiRequest<AiSettingsInfo>('/admin/ai/settings', { method: 'PUT', body }),
    meta: { silent: true },
    onSuccess: () => {
      toast.success('AI settings saved');
      void client.invalidateQueries({ queryKey: aiKeys.admin });
      // The AI values live in the business settings: its version changed too.
      void client.invalidateQueries({ queryKey: ['admin', 'settings'] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        toast.error('Someone else saved the settings meanwhile. The latest values are shown now.');
        void client.invalidateQueries({ queryKey: aiKeys.settings });
        return;
      }
      if (error instanceof ApiError && error.details.length) {
        setErrors(
          Object.fromEntries(
            error.details
              .map((detail) => [detail.path.replace(/^values\./, ''), detail.message] as const)
              .filter(([path]) => SETTINGS_FIELDS.includes(path)),
          ),
        );
      }
      toast.error(errorMessage(error));
    },
  });

  function submit() {
    const next: Partial<Record<SettingsField, string>> = {};
    const dailyValue = wholeCount(daily);
    if (dailyValue === null || dailyValue > 10_000)
      next.aiDailyRequestsPerAccount = 'Enter a whole number from 0 to 10,000';
    const cents = centsFromDollarText(budget);
    if (cents === null || cents > 100_000_000)
      next.aiMonthlyBudgetUsdCents = 'Enter an amount in dollars, for example 50 or 49.99';
    const shareBps = bpsFromPercentText(share);
    if (shareBps === null)
      next.aiAccountMonthlyShareBps = 'Enter a share from 0 to 100, for example 20';
    const reviewsValue = wholeCount(reviews);
    if (reviewsValue === null || reviewsValue > 10_000)
      next.aiDailyReviewsPerAccount = 'Enter a whole number from 0 to 10,000';
    setErrors(next);
    if (
      Object.keys(next).length ||
      dailyValue === null ||
      cents === null ||
      shareBps === null ||
      reviewsValue === null
    )
      return;
    save.mutate({
      version: settings.version,
      aiEnabled: enabled,
      aiDailyRequestsPerAccount: dailyValue,
      aiMonthlyBudgetUsdCents: cents,
      aiAccountMonthlyShareBps: shareBps,
      aiDailyReviewsPerAccount: reviewsValue,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  }

  const errorText = (field: SettingsField) =>
    errors[field] ? (
      <p id={`${field}-error`} className="text-sm text-destructive">
        {errors[field]}
      </p>
    ) : null;
  const describedBy = (field: SettingsField, hint: string) =>
    errors[field] ? `${hint} ${field}-error` : hint;

  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex items-start justify-between gap-4 rounded-control border p-3">
        <div className="space-y-0.5">
          <Label htmlFor="ai-enabled">AI suggestions</Label>
          <p id="ai-enabled-hint" className="text-xs text-muted-foreground">
            Off: advertisers do not see “Write with AI” or “Suggest for me”, and new ads get no AI
            note. Usage and earlier notes stay.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium" aria-hidden>
            {enabled ? 'On' : 'Off'}
          </span>
          <Switch
            id="ai-enabled"
            aria-describedby="ai-enabled-hint"
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="ai-daily">Requests per advertiser per day</Label>
          <Input
            id="ai-daily"
            inputMode="numeric"
            value={daily}
            onChange={(event) => setDaily(event.target.value)}
            aria-invalid={errors.aiDailyRequestsPerAccount ? true : undefined}
            aria-describedby={describedBy('aiDailyRequestsPerAccount', 'ai-daily-hint')}
          />
          <p id="ai-daily-hint" className="text-xs text-muted-foreground">
            Ad text and targeting requests together, per India day. 0 = none.
          </p>
          {errorText('aiDailyRequestsPerAccount')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ai-budget">Monthly budget (US dollars)</Label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
              $
            </span>
            <Input
              id="ai-budget"
              inputMode="decimal"
              className="pl-7 tabular-nums"
              value={budget}
              onChange={(event) => setBudget(event.target.value)}
              aria-invalid={errors.aiMonthlyBudgetUsdCents ? true : undefined}
              aria-describedby={describedBy('aiMonthlyBudgetUsdCents', 'ai-budget-hint')}
            />
          </div>
          <p id="ai-budget-hint" className="text-xs text-muted-foreground">
            The platform’s AI spend per India month. When it is reached, advertisers’ requests stop
            until the next month.
          </p>
          {errorText('aiMonthlyBudgetUsdCents')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ai-share">Most one advertiser may use per month (% of the budget)</Label>
          <div className="relative">
            <Input
              id="ai-share"
              inputMode="decimal"
              className="pr-7 tabular-nums"
              value={share}
              onChange={(event) => setShare(event.target.value)}
              aria-invalid={errors.aiAccountMonthlyShareBps ? true : undefined}
              aria-describedby={describedBy('aiAccountMonthlyShareBps', 'ai-share-hint')}
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
              %
            </span>
          </div>
          <p id="ai-share-hint" className="text-xs text-muted-foreground">
            Their suggestions and the AI notes on their ads together. When it is reached, that
            advertiser’s AI stops until the next month.
          </p>
          {errorText('aiAccountMonthlyShareBps')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ai-reviews">AI review notes per advertiser per day</Label>
          <Input
            id="ai-reviews"
            inputMode="numeric"
            value={reviews}
            onChange={(event) => setReviews(event.target.value)}
            aria-invalid={errors.aiDailyReviewsPerAccount ? true : undefined}
            aria-describedby={describedBy('aiDailyReviewsPerAccount', 'ai-reviews-hint')}
          />
          <p id="ai-reviews-hint" className="text-xs text-muted-foreground">
            Notes on their ads waiting for review, per India day. More ads go to review without a
            note. 0 = none.
          </p>
          {errorText('aiDailyReviewsPerAccount')}
        </div>
      </div>
      {settings.canRaiseBudget ? null : (
        <p className="text-xs text-muted-foreground">
          Only the super admin can raise the monthly budget or the share per advertiser. You can
          lower them.
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="ai-note">
          Note for the history <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id="ai-note"
          value={note}
          maxLength={500}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Month's spend
// ---------------------------------------------------------------------------------------------

function MonthSpend({ month }: { month: AiUsageReport['month'] }) {
  const bps = spentBps(month.spentUsdMicros, month.budgetUsdCents);
  const reached = bps === null || bps >= 10_000;
  const near = !reached && bps >= 8_000;
  const label = new Date(`${month.month}-01T00:00:00`).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
  return (
    <div className="space-y-2 text-sm">
      <p>
        <strong className="font-heading text-2xl text-brand-navy">
          {usdFromMicros(month.spentUsdMicros)}
        </strong>{' '}
        of {usdFromCents(month.budgetUsdCents)} spent in {label} ({percentFromBps(bps)})
      </p>
      <div
        role="progressbar"
        aria-label="Spend against the monthly budget"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={bps === null ? 100 : Math.min(100, Math.floor(bps / 100))}
        aria-valuetext={`${percentFromBps(bps)} of the budget`}
        className="h-2.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            'h-full rounded-full',
            reached ? 'bg-error' : near ? 'bg-warning' : 'bg-primary',
          )}
          style={{ width: `${String(bps === null ? 100 : Math.min(100, bps / 100))}%` }}
        />
      </div>
      {reached ? (
        <p className="font-medium text-error">
          Budget reached: advertisers’ AI requests are stopped until next month. Raise the budget to
          start them again.
        </p>
      ) : near ? (
        <p className="font-medium text-warning">Close to the budget (80% or more used).</p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------

export function AdminAiPage() {
  const [days, setDays] = useState('30');
  const [range, setRange] = useState(() => rangeOf(30));
  const settings = useQuery({
    queryKey: aiKeys.settings,
    queryFn: () => apiRequest<AiSettingsInfo>('/admin/ai/settings'),
  });
  const usage = useQuery({
    queryKey: aiKeys.usage(range),
    queryFn: () => apiRequest<AiUsageReport>('/admin/ai/usage', { query: range }),
  });
  const agreement = useQuery({
    queryKey: aiKeys.agreement(AGREEMENT_WEEKS),
    queryFn: () =>
      apiRequest<AiAgreementWeek[]>('/admin/ai/agreement', {
        query: { weeks: AGREEMENT_WEEKS },
      }),
  });
  const report = usage.data;
  const rows = useMemo(() => report?.rows ?? [], [report]);

  const byDay = useMemo(() => {
    const map = new Map<
      string,
      { x: string; ad_text: number; targeting: number; review: number }
    >();
    for (const row of rows) {
      const entry = map.get(row.date) ?? {
        x: shortDay(row.date),
        ad_text: 0,
        targeting: 0,
        review: 0,
      };
      entry[row.feature] += row.requests;
      map.set(row.date, entry);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, entry]) => entry);
  }, [rows]);
  const results = useMemo(
    () =>
      Object.fromEntries(
        RESULTS.map((result) => [result, rows.reduce((sum, row) => sum + row[result], 0)]),
      ) as Record<AiResult, number>,
    [rows],
  );
  const total = report?.totals.requests ?? 0;
  const weeks = agreement.data ?? [];
  const decided = weeks.reduce((sum, week) => sum + week.decisions, 0);
  const agreed = weeks.reduce((sum, week) => sum + week.agreed, 0);

  const usageColumns: Column<AiUsageRow>[] = [
    { key: 'date', header: 'Day', cell: (row) => formatDate(`${row.date}T12:00:00+05:30`) },
    { key: 'feature', header: 'Feature', cell: (row) => AI_FEATURE_LABELS[row.feature] },
    { key: 'requests', header: 'Requests', align: 'right', cell: (row) => countOf(row.requests) },
    { key: 'ok', header: 'Answered', align: 'right', cell: (row) => countOf(row.ok) },
    {
      key: 'problems',
      header: 'Declined / unusable / errors',
      align: 'right',
      cell: (row) => `${countOf(row.refused)} / ${countOf(row.invalid)} / ${countOf(row.error)}`,
    },
    { key: 'limited', header: 'Limited', align: 'right', cell: (row) => countOf(row.limited) },
    {
      key: 'tokens',
      header: 'Tokens in / out',
      align: 'right',
      cell: (row) =>
        `${countOf(row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens)} / ${countOf(row.outputTokens)}`,
    },
    {
      key: 'cost',
      header: 'Cost',
      align: 'right',
      cell: (row) => usdFromMicros(row.costUsdMicros),
    },
  ];
  const weekColumns: Column<AiAgreementWeek>[] = [
    {
      key: 'week',
      header: 'Week from',
      cell: (row) => formatDate(`${row.weekStart}T12:00:00+05:30`),
    },
    {
      key: 'decisions',
      header: 'Decisions',
      align: 'right',
      cell: (row) => countOf(row.decisions),
    },
    { key: 'agreed', header: 'Agreed', align: 'right', cell: (row) => countOf(row.agreed) },
    {
      key: 'rate',
      header: 'Agreement',
      align: 'right',
      cell: (row) => (row.agreedBps === null ? 'No decisions' : percentFromBps(row.agreedBps)),
    },
  ];

  return (
    <>
      <PageHeader
        title="AI assistant"
        description="Ad text and targeting suggestions for advertisers, and notes on ads in review. Every AI answer is a suggestion: people decide."
        actions={
          <Select
            value={days}
            onValueChange={(value) => {
              setDays(value);
              setRange(rangeOf(Number(value)));
            }}
          >
            <SelectTrigger className="w-40" aria-label="Period">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <div className="mb-4 flex min-h-6 flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {settings.data ? (
          <>
            {settings.data.testMode ? <TestModeBadge /> : <Badge variant="success">Live</Badge>}
            <span>
              Model: <span className="font-mono text-xs">{settings.data.model}</span>
            </span>
            {settings.data.testMode ? (
              <span>No API key is set: answers are fixed samples and cost nothing.</span>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Switch and limits</CardTitle>
            <CardDescription>
              Saved in the business settings, with their history. Changes apply within a minute.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {settings.data ? (
              <SettingsForm key={settings.data.version} settings={settings.data} />
            ) : settings.isError ? (
              <Alert tone="error">{errorMessage(settings.error)}</Alert>
            ) : (
              <Skeleton className="h-64 w-full" />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>This month’s spend</CardTitle>
            <CardDescription>All AI requests together, against the monthly budget.</CardDescription>
          </CardHeader>
          <CardContent className="min-h-28">
            {report ? (
              <MonthSpend month={report.month} />
            ) : usage.isError ? (
              <Alert tone="error">{errorMessage(usage.error)}</Alert>
            ) : (
              <Skeleton className="h-20 w-full" />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Requests" loading={usage.isPending} value={countOf(total)} />
        <StatCard
          label="Cost"
          loading={usage.isPending}
          value={report ? usdFromMicros(report.totals.costUsdMicros) : '—'}
        />
        <StatCard
          label="Answered"
          loading={usage.isPending}
          value={percentFromBps(shareBps(results.ok, total))}
          hint="Of all requests"
        />
        <StatCard
          label="Reviewer agreement"
          loading={agreement.isPending}
          value={percentFromBps(shareBps(agreed, decided))}
          hint={`Last ${AGREEMENT_WEEKS.toString()} weeks, ${countOf(decided)} decisions`}
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Requests by day</CardTitle>
            <CardDescription>By feature. The table below has the same numbers.</CardDescription>
          </CardHeader>
          <CardContent>
            {usage.isPending ? (
              <Skeleton className="h-[280px] w-full" />
            ) : (
              <BarChart
                data={byDay}
                xKey="x"
                series={[
                  { key: 'ad_text', label: AI_FEATURE_LABELS.ad_text },
                  { key: 'targeting', label: AI_FEATURE_LABELS.targeting },
                  { key: 'review', label: AI_FEATURE_LABELS.review },
                ]}
                empty={
                  <p className="flex h-[280px] items-center justify-center text-sm text-muted-foreground">
                    No AI requests in this period.
                  </p>
                }
              />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>What happened</CardTitle>
            <CardDescription>Every request in the period, by result.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm" aria-busy={usage.isPending}>
              {RESULTS.map((result) => (
                <li key={result} className="flex items-center justify-between gap-3">
                  <span>{AI_RESULT_LABELS[result]}</span>
                  <span className="tabular-nums">
                    <strong>{usage.isPending ? '—' : countOf(results[result])}</strong>{' '}
                    <span className="text-muted-foreground">
                      ({percentFromBps(shareBps(results[result], total))})
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">
              Declined: the AI said no. Unusable: the answer was cut off or failed our checks.
              Limited: stopped by the daily cap or the monthly budget before calling the AI.
            </p>
          </CardContent>
        </Card>
      </div>

      <section className="mt-6 space-y-3" aria-labelledby="ai-usage-heading">
        <h2 id="ai-usage-heading" className="text-lg">
          Usage by day and feature
        </h2>
        <DataTable
          columns={usageColumns}
          rows={[...rows].reverse()}
          rowKey={(row) => `${row.date}-${row.feature}`}
          loading={usage.isPending}
          empty={{ title: 'No AI requests in this period' }}
        />
      </section>

      <section className="mt-6 grid gap-4 lg:grid-cols-2" aria-labelledby="ai-agreement-heading">
        <Card>
          <CardHeader>
            <CardTitle id="ai-agreement-heading">Reviewer agreement by week</CardTitle>
            <CardDescription>
              How often the reviewer’s decision matched the AI note: approved and “looks OK”, or
              rejected and “needs attention”. Test-mode notes are left out.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {agreement.isPending ? (
              <Skeleton className="h-[240px] w-full" />
            ) : (
              <LineChart
                height={240}
                data={weeks
                  .filter((week) => week.agreedBps !== null)
                  .map((week) => ({
                    x: shortDay(week.weekStart),
                    rate: (week.agreedBps ?? 0) / 100,
                  }))}
                xKey="x"
                series={[{ key: 'rate', label: 'Agreement %' }]}
                formatValue={(value) => `${value.toString()}%`}
                empty={
                  <p className="flex h-[240px] items-center justify-center text-sm text-muted-foreground">
                    No review decisions with an AI note yet.
                  </p>
                }
              />
            )}
          </CardContent>
        </Card>
        <DataTable
          columns={weekColumns}
          rows={[...weeks].reverse()}
          rowKey={(row) => row.weekStart}
          loading={agreement.isPending}
          empty={{ title: 'No weeks yet' }}
        />
      </section>
    </>
  );
}
