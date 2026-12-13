/**
 * A/B tests (ABT-04, plan 13 D12, D13): the campaign's "A/B test" tab for advertisers (start
 * form, live results, pause / resume / stop / apply winner, past tests) and the same results read
 * only in the admin campaign detail.
 */
import { zodResolver } from '@hookform/resolvers/zod';
import {
  EXPERIMENT_DEFAULT_MIN_IMPRESSIONS,
  EXPERIMENT_LEADER_HOURS,
  EXPERIMENT_MAX_DAYS,
  EXPERIMENT_MAX_IMPRESSIONS,
  EXPERIMENT_MAX_VARIANTS,
  EXPERIMENT_MIN_CLICKS_FOR_CONVERSION_RATE,
  EXPERIMENT_MIN_IMPRESSIONS,
  EXPERIMENT_NO_SERVABLE_STOP_HOURS,
  EXPERIMENT_VARIANT_LABELS,
  ExperimentGoal,
  createExperimentRequestSchema,
  type AdInfo,
  type CampaignDetail,
  type CreateExperimentRequest,
  type ExperimentDto,
  type ExperimentResultsDto,
} from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Pause, Play, Square, Trophy } from 'lucide-react';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Alert, EmptyState, Skeleton } from '@/components/ui/feedback';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  SubmitButton,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { campaignKeys, useCampaignAds } from '@/lib/campaigns';
import { useConversionGoals } from '@/lib/conversions';
import {
  APPLY_SKIP_LABELS,
  GOAL_INFO,
  STOP_REASON_LABELS,
  adPickReason,
  adSizesKey,
  adStatusKey,
  confidenceText,
  experimentKeys,
  hasTestablePair,
  isOpenExperiment,
  neededConfidenceText,
  rateText,
  resultSentences,
  startFormErrors,
  upliftText,
  useCampaignExperiments,
} from '@/lib/experiments';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const count = new Intl.NumberFormat('en-IN');
const HOUR_MS = 3_600_000;

/** Campaigns that cannot start a test (the API says the same, plan 13 D3). */
const CANNOT_START: Partial<Record<CampaignDetail['status'], string>> = {
  draft: 'Submit the campaign and get at least two ads approved, then start a test here.',
  rejected: 'This campaign has no approved ads, so it cannot run a test.',
  completed: 'This campaign has ended, so it cannot run a new test.',
  stopped: 'This campaign was stopped, so it cannot run a new test.',
};

type ExperimentAction = 'pause' | 'resume' | 'stop' | 'apply';

// ---------------------------------------------------------------------------------------------
// Advertiser: the "A/B test" tab
// ---------------------------------------------------------------------------------------------

export function CampaignExperiments({ campaign }: { campaign: CampaignDetail }) {
  const client = useQueryClient();
  const experiments = useCampaignExperiments(campaign.id);
  const key = experimentKeys.advertiser(campaign.id);

  const store = (updated: ExperimentDto) => {
    client.setQueryData<ExperimentDto[]>(key, (list) => {
      if (!list) return [updated];
      return list.some((item) => item.id === updated.id)
        ? list.map((item) => (item.id === updated.id ? updated : item))
        : [updated, ...list];
    });
    // Ads may have been paused (apply) and serving changed: refresh the campaign's data.
    void client.invalidateQueries({ queryKey: campaignKeys.one(campaign.id) });
  };

  /** Runs an action; toasts and rethrows on error so a confirm dialog stays open. */
  const act = async (experiment: ExperimentDto, name: ExperimentAction, done: string) => {
    try {
      store(
        await apiRequest<ExperimentDto>(`/advertiser/experiments/${experiment.id}/${name}`, {
          method: 'POST',
        }),
      );
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  const setAutoApply = async (experiment: ExperimentDto, autoApply: boolean) => {
    try {
      store(
        await apiRequest<ExperimentDto>(`/advertiser/experiments/${experiment.id}`, {
          method: 'PATCH',
          body: { autoApply },
        }),
      );
      toast.success(
        autoApply
          ? 'Saved. The other ads are paused when a winner is found.'
          : 'Saved. You choose when to apply the winner.',
      );
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  if (!experiments.data) {
    return experiments.isError ? (
      <Alert tone="error" title={errorMessage(experiments.error)} />
    ) : (
      <Skeleton className="h-64 w-full" />
    );
  }
  const open = experiments.data.find((item) => isOpenExperiment(item.status));
  const past = experiments.data.filter((item) => !isOpenExperiment(item.status));
  const blocked = CANNOT_START[campaign.status];
  const ended = campaign.status === 'completed' || campaign.status === 'stopped';

  return (
    <div className="space-y-4">
      {open ? (
        <OpenExperimentCard
          experiment={open}
          onAction={(name, done) => act(open, name, done)}
          onAutoApply={(value) => setAutoApply(open, value)}
        />
      ) : blocked ? (
        <Card>
          <CardHeader>
            <CardTitle>A/B test</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">{blocked}</p>
          </CardContent>
        </Card>
      ) : (
        <StartExperimentCard
          campaign={campaign}
          defaultName={`A/B test ${(experiments.data.length + 1).toString()}`}
          onStarted={store}
        />
      )}
      <PastExperiments
        experiments={past}
        headingLevel={2}
        onApply={ended ? undefined : (experiment) => act(experiment, 'apply', 'Winner applied')}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Start form
// ---------------------------------------------------------------------------------------------

type StartInput = z.input<typeof createExperimentRequestSchema>;

/** Plain words for an empty or non-number "minimum sample" (the only number field). */
const numberMessage = (issue: { code?: string; expected?: string }) =>
  issue.code === 'invalid_type' && issue.expected === 'number'
    ? 'Enter the number of impressions'
    : undefined;

function StartExperimentCard({
  campaign,
  defaultName,
  onStarted,
}: {
  campaign: CampaignDetail;
  defaultName: string;
  onStarted: (experiment: ExperimentDto) => void;
}) {
  const ads = useCampaignAds(campaign.id);
  const campaignGoalIds = campaign.conversionGoalIds ?? [];
  const goals = useConversionGoals(campaignGoalIds.length > 0);
  const goalOptions = (goals.data ?? [])
    .filter((goal) => goal.status === 'active' && campaignGoalIds.includes(goal.id))
    .map((goal) => ({ value: goal.id, label: goal.name }));
  const goalLabelId = useId();
  const adsHintId = useId();
  const [formError, setFormError] = useState<string | null>(null);

  const form = useForm<StartInput, unknown, CreateExperimentRequest>({
    mode: 'onTouched',
    resolver: zodResolver(
      createExperimentRequestSchema as never,
      {
        error: numberMessage,
      } as never,
    ) as never,
    defaultValues: {
      name: defaultName,
      adIds: [],
      goal: ExperimentGoal.Ctr,
      conversionGoalId: undefined,
      minImpressions: EXPERIMENT_DEFAULT_MIN_IMPRESSIONS,
      autoApply: true,
    },
  });
  const goal = useWatch({ control: form.control, name: 'goal' });
  const list = (ads.data ?? []).filter((ad) => ad.status !== 'archived');
  const enoughAds = hasTestablePair(list, campaign.format);

  const submit = async (values: CreateExperimentRequest) => {
    setFormError(null);
    try {
      const started = await apiRequest<ExperimentDto>(
        `/advertiser/campaigns/${campaign.id}/experiments`,
        { method: 'POST', body: values },
      );
      form.reset(values);
      onStarted(started);
      toast.success('A/B test started. Each person now sees one of the ads.');
    } catch (error) {
      const fields = startFormErrors(
        error,
        (index) => list.find((ad) => ad.id === values.adIds[index])?.name,
      );
      for (const item of fields)
        form.setError(item.field, { type: 'server', message: item.message });
      if (!fields.length) setFormError(errorMessage(error));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Start an A/B test</CardTitle>
        <CardDescription>
          Compare 2 or 3 ads of this campaign. Each person sees one of them, so every ad gets an
          equal share of the traffic. We tell you when one does better.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form form={form} onSubmit={submit}>
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} maxLength={80} className="max-w-md" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="adIds"
            render={({ field }) => {
              const selected = field.value;
              const toggle = (ad: AdInfo, checked: boolean) =>
                field.onChange(
                  checked ? [...selected, ad.id] : selected.filter((id) => id !== ad.id),
                );
              return (
                <fieldset className="space-y-2" aria-describedby={adsHintId}>
                  <legend className="text-sm font-medium text-brand-navy">Ads to compare</legend>
                  <p id={adsHintId} className="text-xs text-muted-foreground">
                    Choose 2 or 3 approved ads of the same size. They become Ad A, B and C in the
                    order you choose them; the others are compared with Ad A.
                  </p>
                  {ads.isPending ? (
                    <Skeleton className="h-24 w-full" />
                  ) : list.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      This campaign has no ads yet. Add them on the Ads tab.
                    </p>
                  ) : (
                    <ul className="divide-y rounded-control border">
                      {list.map((ad) => {
                        const index = selected.indexOf(ad.id);
                        const reason = adPickReason(
                          ad,
                          campaign.format,
                          selected,
                          list,
                          EXPERIMENT_MAX_VARIANTS,
                        );
                        const id = `experiment-ad-${ad.id}`;
                        return (
                          <li key={ad.id} className="flex items-start gap-3 px-3 py-2.5">
                            <Checkbox
                              id={id}
                              className="mt-0.5"
                              checked={index >= 0}
                              disabled={Boolean(reason)}
                              aria-describedby={`${id}-info`}
                              onCheckedChange={(checked) => toggle(ad, checked === true)}
                            />
                            <div className="min-w-0 flex-1">
                              <Label htmlFor={id} className="font-medium">
                                {ad.name}
                              </Label>
                              <p id={`${id}-info`} className="text-xs text-muted-foreground">
                                {ad.format === 'banner'
                                  ? `Sizes ${adSizesKey(ad).replace(/x/g, '×').replace(/,/g, ', ')}`
                                  : 'Video'}
                                {reason ? `. ${reason}` : ''}
                              </p>
                            </div>
                            {index >= 0 ? (
                              <Badge>Ad {EXPERIMENT_VARIANT_LABELS[index]}</Badge>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {ads.isSuccess && !enoughAds ? (
                    <Alert tone="warning" title="Not enough ads to test">
                      A test needs at least 2 approved, running ads of the same size. Add or resume
                      ads on the Ads tab.
                    </Alert>
                  ) : null}
                  <FormMessage />
                </fieldset>
              );
            }}
          />

          <FormField
            control={form.control}
            name="goal"
            render={({ field }) => (
              <FormItem>
                <FormLabel id={goalLabelId}>Goal</FormLabel>
                <FormControl>
                  <RadioGroup
                    aria-labelledby={goalLabelId}
                    className="grid gap-2 sm:grid-cols-3"
                    value={field.value}
                    onValueChange={(value) => {
                      field.onChange(value);
                      form.setValue(
                        'conversionGoalId',
                        value === ExperimentGoal.ConversionRate && goalOptions.length === 1
                          ? goalOptions[0]!.value
                          : undefined,
                      );
                      form.clearErrors('conversionGoalId');
                    }}
                  >
                    {Object.values(ExperimentGoal).map((value) => {
                      const reason =
                        value === ExperimentGoal.ViewRate && campaign.format !== 'video'
                          ? 'Only for video campaigns.'
                          : value === ExperimentGoal.ConversionRate &&
                              goals.isSuccess !== true &&
                              campaignGoalIds.length > 0
                            ? 'Loading your conversion goals…'
                            : value === ExperimentGoal.ConversionRate && goalOptions.length === 0
                              ? 'Add a conversion goal to this campaign first (Overview, Setup).'
                              : null;
                      return (
                        <label
                          key={value}
                          className={cn(
                            'flex items-start gap-3 rounded-control border px-3 py-2.5 text-sm',
                            reason ? 'cursor-not-allowed' : 'cursor-pointer',
                            field.value === value && 'border-primary',
                          )}
                        >
                          <RadioGroupItem
                            value={value}
                            disabled={Boolean(reason)}
                            className="mt-0.5"
                          />
                          <span>
                            <span className="block font-medium text-brand-navy">
                              {GOAL_INFO[value].label}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {reason ?? GOAL_INFO[value].hint}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {goal === ExperimentGoal.ConversionRate ? (
            <FormField
              control={form.control}
              name="conversionGoalId"
              render={({ field }) => (
                <FormItem className="max-w-md">
                  <FormLabel>Conversion goal</FormLabel>
                  <FormControl>
                    <Combobox
                      options={goalOptions}
                      value={field.value}
                      onChange={field.onChange}
                      placeholder="Choose a goal"
                    />
                  </FormControl>
                  <FormDescription>
                    Only the conversion goals of this campaign can be compared.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}

          <FormField
            control={form.control}
            name="minImpressions"
            render={({ field }) => (
              <FormItem className="max-w-md">
                <FormLabel>Minimum impressions per ad</FormLabel>
                <FormControl>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={EXPERIMENT_MIN_IMPRESSIONS}
                    max={EXPERIMENT_MAX_IMPRESSIONS}
                    step={100}
                    name={field.name}
                    ref={field.ref}
                    onBlur={field.onBlur}
                    value={
                      typeof field.value === 'number' && !Number.isNaN(field.value)
                        ? field.value
                        : ''
                    }
                    onChange={(event) =>
                      field.onChange(
                        event.target.value === '' ? Number.NaN : Number(event.target.value),
                      )
                    }
                  />
                </FormControl>
                <FormDescription>
                  We compare the ads once each has this many impressions (
                  {count.format(EXPERIMENT_MIN_IMPRESSIONS)} to{' '}
                  {count.format(EXPERIMENT_MAX_IMPRESSIONS)}). More takes longer but gives a surer
                  answer.
                  {goal === ExperimentGoal.ConversionRate
                    ? ` Conversion rate also needs ${count.format(EXPERIMENT_MIN_CLICKS_FOR_CONVERSION_RATE)} clicks per ad.`
                    : ''}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="autoApply"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-start gap-3">
                  <FormControl>
                    <Switch
                      checked={field.value ?? true}
                      onCheckedChange={field.onChange}
                      className="mt-0.5"
                    />
                  </FormControl>
                  <div className="space-y-0.5">
                    <FormLabel className="font-normal">
                      Pause the other ads when a winner is found
                    </FormLabel>
                    <FormDescription>
                      If this is off, the ads keep running and you choose when to apply the winner.
                    </FormDescription>
                  </div>
                </div>
              </FormItem>
            )}
          />

          {formError ? <Alert tone="error" title={formError} /> : null}
          <SubmitButton pendingLabel="Starting…">
            <FlaskConical /> Start test
          </SubmitButton>
        </Form>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Open test (running or paused)
// ---------------------------------------------------------------------------------------------

function OpenExperimentCard({
  experiment,
  onAction,
  onAutoApply,
}: {
  experiment: ExperimentDto;
  onAction: (name: ExperimentAction, done: string) => Promise<void>;
  onAutoApply: (value: boolean) => Promise<void>;
}) {
  const [confirmStop, setConfirmStop] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = (name: ExperimentAction, done: string) => {
    setBusy(true);
    onAction(name, done)
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  const autoApplyId = useId();
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {experiment.name} <StatusBadge status={experiment.status} />
          </CardTitle>
          <CardDescription>
            <GoalLine experiment={experiment} />
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          {experiment.status === 'running' ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => run('pause', 'A/B test paused. All ads run as usual meanwhile.')}
            >
              <Pause /> Pause test
            </Button>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => run('resume', 'A/B test resumed')}>
              <Play /> Resume test
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmStop(true)}>
            <Square /> Stop test
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <ExperimentLive experiment={experiment} />
        <div className="flex items-start gap-3 border-t pt-4">
          <Switch
            id={autoApplyId}
            checked={experiment.autoApply}
            onCheckedChange={(value) => void onAutoApply(value)}
            aria-describedby={`${autoApplyId}-hint`}
            className="mt-0.5"
          />
          <div className="space-y-0.5">
            <Label htmlFor={autoApplyId} className="font-normal">
              Pause the other ads when a winner is found
            </Label>
            <p id={`${autoApplyId}-hint`} className="text-xs text-muted-foreground">
              If this is off, you choose when to apply the winner.
            </p>
          </div>
        </div>
      </CardContent>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Stop this A/B test?"
        description="Stopping is final. All ads of the campaign run as usual again, and no winner is picked."
        confirmLabel="Stop test"
        destructive
        onConfirm={() => onAction('stop', 'A/B test stopped')}
      />
    </Card>
  );
}

/** "Goal: Click rate (CTR). Started …. Each ad needs …" */
function GoalLine({ experiment }: { experiment: ExperimentDto }) {
  const readOnly = useContext(ReadOnlyContext);
  const goals = useConversionGoals(Boolean(experiment.conversionGoalId) && !readOnly);
  const goalName = goals.data?.find((goal) => goal.id === experiment.conversionGoalId)?.name;
  return (
    <>
      Goal: {GOAL_INFO[experiment.goal].label}
      {goalName ? ` (${goalName})` : ''}. Started {formatDateTime(experiment.startedAt)}
      {experiment.endedAt ? `, ended ${formatDateTime(experiment.endedAt)}` : ''}. Each ad needs{' '}
      {count.format(experiment.minImpressions)} impressions.
    </>
  );
}

/**
 * Admin pages render the same parts but must not call advertiser endpoints (conversion goal
 * names).
 */
const ReadOnlyContext = createContext(false);

/** Live numbers of an open test: progress, sentence, table and when they were computed. */
function ExperimentLive({ experiment }: { experiment: ExperimentDto }) {
  const live = experiment.live;
  if (!live) {
    return <p className="min-h-24 text-sm text-muted-foreground">The numbers are not ready yet.</p>;
  }
  return (
    <div className="space-y-4">
      {experiment.noServableSince ? (
        <Alert tone="warning" title="None of the ads in this test can be shown">
          Since {formatDateTime(experiment.noServableSince)} the campaign has not been delivering.
          Resume or fix an ad in the test, or stop the test. Otherwise it stops on{' '}
          {formatDateTime(
            new Date(
              new Date(experiment.noServableSince).getTime() +
                EXPERIMENT_NO_SERVABLE_STOP_HOURS * HOUR_MS,
            ).toISOString(),
          )}
          .
        </Alert>
      ) : null}
      {experiment.trafficReversedAt ? (
        <TrafficReversedNote at={experiment.trafficReversedAt} />
      ) : null}
      {experiment.status === 'paused' ? (
        <Alert tone="info" title="Paused">
          The campaign shows all its ads as usual, and these numbers do not grow. Resume the test to
          continue.
        </Alert>
      ) : null}
      {experiment.epoch > 1 ? (
        <p className="text-sm text-muted-foreground">
          An ad in the test changed on {formatDateTime(experiment.epochStartedAt)}, so the test
          started counting again from then.
        </p>
      ) : null}
      {live.minimumReached ? null : (
        <SampleProgress
          progress={live.progress}
          minImpressions={experiment.minImpressions}
          conversion={experiment.goal === ExperimentGoal.ConversionRate}
        />
      )}
      <LiveVerdict experiment={experiment} live={live} />
      <ResultsTable experiment={experiment} results={live} />
      <p className="text-xs text-muted-foreground">
        Numbers updated {formatDateTime(live.at)}. They refresh every minute.
      </p>
    </div>
  );
}

function SampleProgress({
  progress,
  minImpressions,
  conversion,
}: {
  progress: number;
  minImpressions: number;
  conversion: boolean;
}) {
  const labelId = useId();
  const percent = Math.max(0, Math.min(100, Math.floor(progress * 100)));
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between gap-2 text-sm">
        <span id={labelId} className="font-medium text-brand-navy">
          Progress to the minimum sample
        </span>
        <span aria-hidden="true">{percent.toString()}%</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent.toString()}% of the minimum sample`}
        className="h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: `${percent.toString()}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Each ad needs {count.format(minImpressions)} impressions
        {conversion
          ? ` and ${count.format(EXPERIMENT_MIN_CLICKS_FOR_CONVERSION_RATE)} clicks`
          : ''}{' '}
        before we compare them. The bar follows the ad with the fewest.
      </p>
    </div>
  );
}

/** The plain sentences and what happens next. */
function LiveVerdict({
  experiment,
  live,
}: {
  experiment: ExperimentDto;
  live: ExperimentResultsDto;
}) {
  if (!live.minimumReached) {
    return (
      <Verdict title="Not enough data yet">
        We show which ad does better once every ad has the minimum sample.
      </Verdict>
    );
  }
  const sentences = resultSentences(experiment.goal, live);
  const needed = neededConfidenceText(live.alpha);
  let next: string;
  if (live.leaderSignificant && experiment.leader) {
    const winsAt = new Date(
      new Date(experiment.leader.since).getTime() + EXPERIMENT_LEADER_HOURS * HOUR_MS,
    ).toISOString();
    const label = labelOf(experiment, experiment.leader.adId);
    next = `If Ad ${label} stays ahead until ${formatDateTime(winsAt)}, it wins${
      experiment.autoApply ? ' and the other ads are paused' : ''
    }.`;
  } else if (live.leaderSignificant) {
    next = `We check every hour. An ad wins after it stays ahead for ${EXPERIMENT_LEADER_HOURS.toString()} hours in a row.`;
  } else {
    next = `No ad is clearly better yet: we need to be at least ${needed} sure. The test ends without a winner after ${EXPERIMENT_MAX_DAYS.toString()} days.`;
  }
  return (
    <Verdict title={sentences.length ? undefined : 'The ads are doing the same so far'}>
      {sentences.map((sentence) => (
        <p key={sentence} className="font-medium text-brand-navy">
          {sentence}
        </p>
      ))}
      <p>{next}</p>
    </Verdict>
  );
}

function Verdict({ title, children }: { title?: string | undefined; children: ReactNode }) {
  return (
    <div className="min-h-16 space-y-1 rounded-control border bg-page px-4 py-3 text-sm">
      {title ? <p className="font-semibold text-brand-navy">{title}</p> : null}
      {children}
    </div>
  );
}

/** Traffic of the test was later found invalid: the numbers changed after the fact. */
function TrafficReversedNote({ at }: { at: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      On {formatDateTime(at)} some traffic of this test was found invalid and taken out of the
      numbers, so they may have changed.
    </p>
  );
}

const labelOf = (experiment: ExperimentDto, adId: string | null) =>
  experiment.variants.find((variant) => variant.adId === adId)?.label ?? '?';

/** Per-ad numbers (D12, D13). Used for live numbers and for the stored final result. */
function ResultsTable({
  experiment,
  results,
  winnerAdId,
}: {
  experiment: ExperimentDto;
  results: ExperimentResultsDto;
  winnerAdId?: string | null;
}) {
  const info = GOAL_INFO[experiment.goal];
  const showTrials = experiment.goal !== ExperimentGoal.Ctr;
  const comparisonOf = (adId: string) =>
    results.comparisons.find((comparison) => comparison.adId === adId);
  const confidence = (adId: string): string => {
    if (!results.minimumReached) return 'Not enough data yet';
    if (adId === winnerAdId) return 'Winner';
    if (adId === results.leaderAdId) return 'Leader';
    const percent = comparisonOf(adId)?.confidencePercent;
    return percent === null || percent === undefined ? '—' : confidenceText(percent);
  };
  return (
    <div className="space-y-1.5">
      <div className="overflow-x-auto rounded-control border">
        <table className="w-full text-sm">
          <caption className="sr-only">Numbers for each ad in {experiment.name}</caption>
          <thead className="border-b bg-page text-left text-xs font-semibold text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2">
                Ad
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Impressions
              </th>
              {showTrials ? (
                <th scope="col" className="px-3 py-2 text-right">
                  {info.trials}
                </th>
              ) : null}
              <th scope="col" className="px-3 py-2 text-right">
                {info.successes}
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                {info.label}
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                vs Ad A
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Confidence
              </th>
            </tr>
          </thead>
          <tbody>
            {results.variants.map((row) => {
              const variant = experiment.variants.find((item) => item.adId === row.adId);
              const statusKey = variant
                ? adStatusKey({ ...variant, status: variant.adStatus })
                : null;
              return (
                <tr key={row.adId} className="border-b last:border-0">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    <span className="font-semibold text-brand-navy">Ad {row.label}</span>{' '}
                    <span className="text-muted-foreground">{variant?.adName ?? 'Deleted ad'}</span>
                    {statusKey && statusKey !== 'approved' ? (
                      <StatusBadge status={statusKey} className="ml-2" />
                    ) : null}
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {count.format(row.impressions)}
                  </td>
                  {showTrials ? (
                    <td className="px-3 py-2 text-right tabular-nums">
                      {count.format(row.trials)}
                    </td>
                  ) : null}
                  <td className="px-3 py-2 text-right tabular-nums">
                    {count.format(row.successes)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{rateText(row.rate)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{upliftText(row.upliftVsA)}</td>
                  <td className="px-3 py-2 text-right">
                    {row.adId === winnerAdId ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-brand-navy">
                        <Trophy className="size-4" aria-hidden="true" /> Winner
                      </span>
                    ) : (
                      confidence(row.adId)
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        {info.label}: {info.hint.toLowerCase()}. Confidence: how sure we are that the leading ad
        does better than that ad.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Finished tests
// ---------------------------------------------------------------------------------------------

function PastExperiments({
  experiments,
  headingLevel,
  onApply,
}: {
  experiments: ExperimentDto[];
  headingLevel: 2 | 3;
  /** Advertiser only: "Apply winner" when auto-apply was off. */
  onApply?: ((experiment: ExperimentDto) => Promise<void>) | undefined;
}) {
  if (!experiments.length) return null;
  const list = (
    <ul className="space-y-2">
      {experiments.map((experiment, index) => (
        <li key={experiment.id}>
          <details open={index === 0} className="group rounded-control border">
            <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-3 text-sm">
              <span className="font-medium text-brand-navy">{experiment.name}</span>
              <StatusBadge status={experiment.status} />
              <span className="text-muted-foreground">
                {formatDateTime(experiment.startedAt)} to {formatDateTime(experiment.endedAt)}
              </span>
            </summary>
            <div className="space-y-4 border-t px-4 py-4">
              <FinishedResult experiment={experiment} onApply={onApply} />
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
  if (headingLevel === 3) {
    return (
      <section className="space-y-2">
        <h3 className="font-heading text-base font-semibold text-brand-navy">Past tests</h3>
        {list}
      </section>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Past tests</CardTitle>
      </CardHeader>
      <CardContent>{list}</CardContent>
    </Card>
  );
}

function FinishedResult({
  experiment,
  onApply,
}: {
  experiment: ExperimentDto;
  onApply?: ((experiment: ExperimentDto) => Promise<void>) | undefined;
}) {
  const [confirm, setConfirm] = useState(false);
  const result = experiment.result;
  const winner = result?.winnerAdId ?? null;
  const winnerLabel = labelOf(experiment, winner);
  const losers = experiment.variants
    .filter((variant) => variant.adId !== winner)
    .map((variant) => `Ad ${variant.label}`)
    .join(' and ');
  return (
    <>
      <p className="text-sm text-muted-foreground">
        <GoalLine experiment={experiment} />
      </p>
      {experiment.status === 'winner_found' && result ? (
        <Alert tone="success" title={`Ad ${winnerLabel} won`}>
          {resultSentences(experiment.goal, result).map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
          <p className="mt-1">
            {experiment.appliedAt
              ? `${losers} ${experiment.variants.length > 2 ? 'were' : 'was'} paused on ${formatDateTime(experiment.appliedAt)}.`
              : `${losers} still ${experiment.variants.length > 2 ? 'run' : 'runs'}. Apply the winner to pause ${experiment.variants.length > 2 ? 'them' : 'it'}.`}
          </p>
          {!experiment.appliedAt && experiment.applySkipReason ? (
            <p className="mt-1">{APPLY_SKIP_LABELS[experiment.applySkipReason]}</p>
          ) : null}
          {!experiment.appliedAt && onApply ? (
            <Button size="sm" className="mt-2" onClick={() => setConfirm(true)}>
              <Trophy /> Apply winner
            </Button>
          ) : null}
        </Alert>
      ) : null}
      {experiment.trafficReversedAt ? (
        <TrafficReversedNote at={experiment.trafficReversedAt} />
      ) : null}
      {experiment.status === 'no_winner' ? (
        <Alert tone="info" title="No clear winner">
          No ad did clearly better within {EXPERIMENT_MAX_DAYS.toString()} days. All ads keep
          running as usual.
        </Alert>
      ) : null}
      {experiment.status === 'stopped' ? (
        <Alert tone="info" title="Stopped">
          {experiment.stopReason ? STOP_REASON_LABELS[experiment.stopReason] : ''} All ads of the
          campaign run as usual.
        </Alert>
      ) : null}
      {result ? (
        <>
          <ResultsTable experiment={experiment} results={result} winnerAdId={winner} />
          <p className="text-xs text-muted-foreground">
            The numbers used, from {formatDateTime(result.at)}.
          </p>
        </>
      ) : null}
      {onApply ? (
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title="Apply the winner?"
          description={`${losers} will be paused, so only Ad ${winnerLabel} runs. You can resume them later on the Ads tab.`}
          confirmLabel="Apply winner"
          onConfirm={() => onApply(experiment)}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Admin: read only
// ---------------------------------------------------------------------------------------------

/** Admin campaign detail: the campaign's A/B tests, read only (D12). */
export function AdminCampaignExperiments({ campaignId }: { campaignId: string }) {
  const experiments = useCampaignExperiments(campaignId, true);
  const open = experiments.data?.find((item) => isOpenExperiment(item.status));
  const past = experiments.data?.filter((item) => !isOpenExperiment(item.status)) ?? [];
  return (
    <ReadOnlyContext.Provider value>
      <Card>
        <CardHeader>
          <CardTitle>A/B tests</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!experiments.data ? (
            experiments.isError ? (
              <Alert tone="error" title={errorMessage(experiments.error)} />
            ) : (
              <Skeleton className="h-24 w-full" />
            )
          ) : experiments.data.length === 0 ? (
            <EmptyState title="No A/B tests" className="py-6" />
          ) : (
            <>
              {open ? (
                <section className="space-y-3">
                  <h3 className="flex flex-wrap items-center gap-2 font-heading text-base font-semibold text-brand-navy">
                    {open.name} <StatusBadge status={open.status} />
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    <GoalLine experiment={open} /> Pause the other ads when a winner is found:{' '}
                    {open.autoApply ? 'yes' : 'no'}.
                  </p>
                  <ExperimentLive experiment={open} />
                </section>
              ) : null}
              <PastExperiments experiments={past} headingLevel={3} />
            </>
          )}
        </CardContent>
      </Card>
    </ReadOnlyContext.Provider>
  );
}
