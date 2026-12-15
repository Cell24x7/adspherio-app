/**
 * "Suggest for me" on the targeting step (AIA-03, plan 16 A10, A12): business type, city or
 * pincode and goal go in; the AI picks from the server's choices and explains why, and the server
 * adds its own reach estimate. "Apply" fills the wizard (places, radius, devices, hours, interests,
 * daily budget); nothing is applied or saved by itself, and the advertiser can change anything.
 */
import {
  AI_DEVICE_PRESETS,
  DAY_PART_PRESETS,
  aiTargetingRequestSchema,
  pincodeSchema,
  type AdFormat,
  type AiBudgetLevel,
  type AiGoal,
  type AiStatus,
  type AiTargetingAnswer,
  type AiTargetingRequest,
  type AiTargetingSuggestion,
  type ReachEstimate,
} from '@adspherio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { AiProblem, SuggestionBadge, TestModeBadge } from '@/features/ai/AiBits';
import { AI_GOAL_OPTIONS, aiAvailable, aiKeys, aiLeftText, aiUsedUp } from '@/lib/ai';
import { ApiError, apiRequest } from '@/lib/api/client';
import { rupees } from '@/lib/campaigns';
import { interestNames } from '@/lib/interests';
import { countOf } from '@/lib/reports';

const BUDGET_LEVEL_LABELS: Record<AiBudgetLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

type Field = 'businessType' | 'place';

const span = (range: { low: number; high: number }) =>
  `${countOf(range.low)} – ${countOf(range.high)}`;

const isPincode = (text: string) => /^\d{6}$/.test(text.trim());

function checkInputs(values: Record<Field, string>): Partial<Record<Field, string>> {
  const errors: Partial<Record<Field, string>> = {};
  if (!aiTargetingRequestSchema.shape.businessType.safeParse(values.businessType).success)
    errors.businessType =
      values.businessType.trim().length < 2
        ? 'Describe the business'
        : 'Use at most 100 characters';
  const place = values.place.trim();
  if (!place) errors.place = 'Enter a city or a pincode';
  else if (/^\d+$/.test(place) && !pincodeSchema.safeParse(place).success)
    errors.place = 'A pincode has 6 digits';
  else if (!isPincode(place) && (place.length < 2 || place.length > 80))
    errors.place = 'Enter a city name (2 to 80 letters) or a pincode';
  return errors;
}

function ReachText({ reach }: { reach: ReachEstimate | null }) {
  if (!reach)
    return <p className="text-muted-foreground">The estimate is not available right now.</p>;
  if (!reach.enoughData)
    return (
      <p className="text-muted-foreground">
        Not enough data yet to estimate these choices. The campaign can still run.
      </p>
    );
  return (
    <>
      <p>
        About <strong>{span(reach.peoplePerDay)}</strong> people and{' '}
        <strong>{span(reach.impressionsPerDay)}</strong> impressions a day match these choices.
      </p>
      {reach.expected ? (
        <p>
          With this daily budget, expect about{' '}
          <strong>{span(reach.expected.impressionsPerDay)}</strong> impressions
          {reach.expected.clicksPerDay ? (
            <>
              {' '}
              and <strong>{span(reach.expected.clicksPerDay)}</strong> clicks
            </>
          ) : null}
          {reach.expected.viewsPerDay ? (
            <>
              {' '}
              and <strong>{span(reach.expected.viewsPerDay)}</strong> video views
            </>
          ) : null}{' '}
          a day.
        </p>
      ) : null}
    </>
  );
}

function Suggestion({
  answer,
  totalBudgetPaise,
  onApply,
}: {
  answer: AiTargetingAnswer;
  totalBudgetPaise: number | null;
  onApply: (suggestion: AiTargetingSuggestion) => void;
}) {
  const suggestion = answer.suggestion;
  if (answer.result === 'no_suggestion' || !suggestion)
    return (
      <Alert tone="warning" title="No suggestion this time">
        {answer.message ?? 'Try again, or choose the targeting yourself.'}
      </Alert>
    );
  const device = AI_DEVICE_PRESETS.find((preset) => preset.key === suggestion.devicePreset);
  const hours = DAY_PART_PRESETS.find((preset) => preset.key === suggestion.hoursPreset);
  const others = answer.budgetOptions.filter((option) => option.level !== suggestion.budgetLevel);
  const overTotal = totalBudgetPaise !== null && suggestion.dailyBudgetPaise > totalBudgetPaise;
  return (
    <div className="space-y-4 rounded-control border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold text-brand-navy">Suggested targeting</h4>
        <SuggestionBadge />
        {answer.testMode ? <TestModeBadge /> : null}
      </div>
      {answer.testMode && answer.message ? (
        <p className="text-sm text-muted-foreground">{answer.message}</p>
      ) : null}
      <div className="space-y-1 text-sm">
        <p className="text-xs font-medium text-muted-foreground">Why the AI picked these</p>
        <p>{suggestion.explanation}</p>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Where</dt>
          <dd>{suggestion.geoInclude.map((rule) => rule.label).join(', ')}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Devices</dt>
          <dd>{device?.label ?? 'All devices'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Days and hours (India time)</dt>
          <dd>{hours?.label ?? 'All day, every day'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Interests</dt>
          <dd>{interestNames(suggestion.interests, 'Pages about any topic')}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted-foreground">Daily budget</dt>
          <dd>
            <strong>{rupees(suggestion.dailyBudgetPaise)}</strong> a day (
            {BUDGET_LEVEL_LABELS[suggestion.budgetLevel].toLowerCase()})
            {others.length ? (
              <span className="block text-xs text-muted-foreground">
                Other levels:{' '}
                {others
                  .map(
                    (option) =>
                      `${BUDGET_LEVEL_LABELS[option.level].toLowerCase()} ${rupees(option.dailyBudgetPaise)}`,
                  )
                  .join(', ')}
              </span>
            ) : null}
            {overTotal ? (
              <span className="block text-xs text-warning">
                This is more than your total budget ({rupees(totalBudgetPaise)}). Lower it after
                applying, or raise the total on the Budget step.
              </span>
            ) : null}
          </dd>
        </div>
      </dl>
      <div className="space-y-1 rounded-control bg-page p-3 text-sm">
        <p className="text-xs font-medium text-muted-foreground">
          Estimated reach (worked out by Adspherio, not by the AI)
        </p>
        <ReachText reach={answer.reach} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => onApply(suggestion)}>
          Apply
        </Button>
        <p className="text-xs text-muted-foreground">
          Fills the choices below. You can change anything; nothing is saved until you click Save
          and continue.
        </p>
      </div>
    </div>
  );
}

export function AiTargetingPanel({
  format,
  totalBudgetPaise,
  status,
  statusLoading,
  onApply,
}: {
  format: AdFormat;
  totalBudgetPaise: number | null;
  status: AiStatus | undefined;
  statusLoading: boolean;
  onApply: (suggestion: AiTargetingSuggestion) => void;
}) {
  const client = useQueryClient();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<Field, string>>({ businessType: '', place: '' });
  const [goal, setGoal] = useState<AiGoal>('visits');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const suggest = useMutation({
    mutationFn: (body: AiTargetingRequest) =>
      apiRequest<AiTargetingAnswer>('/advertiser/ai/targeting', { method: 'POST', body }),
    meta: { silent: true },
    onError: (error) => {
      if (error instanceof ApiError && error.details.length)
        setErrors(
          Object.fromEntries(
            error.details.flatMap((detail) =>
              detail.path === 'businessType'
                ? [['businessType', detail.message]]
                : detail.path === 'city' || detail.path === 'pincode'
                  ? [['place', detail.message]]
                  : [],
            ),
          ),
        );
    },
    onSettled: () => void client.invalidateQueries({ queryKey: aiKeys.status }),
  });
  const available = aiAvailable(status);
  const usedUp = aiUsedUp(status);

  function submit() {
    const found = checkInputs(values);
    setErrors(found);
    if (Object.keys(found).length) return;
    const place = values.place.trim();
    suggest.mutate({
      businessType: values.businessType.trim(),
      goal,
      format,
      ...(isPincode(place) ? { pincode: place } : { city: place }),
    });
  }

  const set = (field: Field) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [field]: event.target.value }));
  const describedBy = (field: Field, hint?: string) =>
    [hint, errors[field] ? `ai-targeting-${field}-error` : null].filter(Boolean).join(' ') ||
    undefined;
  const fieldError = (field: Field) =>
    errors[field] ? (
      <p id={`ai-targeting-${field}-error`} className="text-sm text-destructive">
        {errors[field]}
      </p>
    ) : null;

  return (
    <section
      aria-labelledby="ai-targeting-heading"
      className="space-y-4 rounded-control border border-dashed bg-muted/20 p-4"
    >
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 id="ai-targeting-heading" className="flex items-center gap-1.5 text-base">
            <Sparkles className="size-4 text-brand-blue" aria-hidden /> Not sure what to choose?
          </h3>
          <p className="text-sm text-muted-foreground">
            {available || statusLoading
              ? 'AI can suggest places, devices, hours, interests and a daily budget. You decide what to keep.'
              : 'AI suggestions are not available right now. Choose the targeting below yourself.'}
          </p>
        </div>
        {available || statusLoading ? (
          <Button
            type="button"
            variant="outline"
            disabled={!available}
            aria-expanded={open}
            aria-controls={formId}
            onClick={() => setOpen((current) => !current)}
          >
            {open ? 'Hide suggestions' : 'Suggest for me'}
          </Button>
        ) : null}
      </div>
      {open && available ? (
        <div id={formId} className="space-y-4">
          <form
            className="space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ai-targeting-business">Type of business</Label>
                <Input
                  id="ai-targeting-business"
                  value={values.businessType}
                  onChange={set('businessType')}
                  maxLength={100}
                  placeholder="For example: bakery, coaching class, clothes shop"
                  aria-invalid={errors.businessType ? true : undefined}
                  aria-describedby={describedBy('businessType')}
                />
                {fieldError('businessType')}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ai-targeting-place">City or pincode</Label>
                <Input
                  id="ai-targeting-place"
                  value={values.place}
                  onChange={set('place')}
                  maxLength={80}
                  placeholder="For example: Pune or 411001"
                  aria-invalid={errors.place ? true : undefined}
                  aria-describedby={describedBy('place', 'ai-targeting-place-hint')}
                />
                <p id="ai-targeting-place-hint" className="text-xs text-muted-foreground">
                  Where your customers are.
                </p>
                {fieldError('place')}
              </div>
            </div>
            <div className="space-y-2">
              <Label id="ai-targeting-goal-label">What do you want most?</Label>
              <RadioGroup
                aria-labelledby="ai-targeting-goal-label"
                value={goal}
                onValueChange={(value: AiGoal) => setGoal(value)}
                className="grid gap-2 sm:grid-cols-2"
              >
                {AI_GOAL_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    className="flex cursor-pointer items-start gap-2 rounded-control border bg-card p-3 text-sm"
                  >
                    <RadioGroupItem value={option.value} className="mt-0.5" />
                    <span>
                      <span className="font-medium">{option.label}</span>
                      <span className="block text-xs text-muted-foreground">{option.hint}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </div>
            {usedUp && status ? (
              <Alert tone="warning" title="Limit reached">
                You have used today’s {status.dailyLimit.toString()} AI suggestions. Try again
                tomorrow, or choose the targeting yourself.
              </Alert>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={suggest.isPending || usedUp}>
                {suggest.isPending ? 'Working it out…' : 'Get suggestions'}
              </Button>
              {status ? (
                <span className="text-xs text-muted-foreground">{aiLeftText(status)}</span>
              ) : null}
              {status?.testMode ? <TestModeBadge /> : null}
            </div>
          </form>
          <div aria-live="polite" aria-busy={suggest.isPending} className="min-h-6">
            {suggest.isPending ? (
              <p className="text-sm text-muted-foreground">
                Working out a suggestion… this can take a little while.
              </p>
            ) : suggest.isError ? (
              <AiProblem
                error={suggest.error}
                fallback="You can still choose the targeting yourself."
              />
            ) : suggest.data ? (
              <Suggestion
                answer={suggest.data}
                totalBudgetPaise={totalBudgetPaise}
                onApply={onApply}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
