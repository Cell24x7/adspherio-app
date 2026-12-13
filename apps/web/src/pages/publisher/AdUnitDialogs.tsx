import {
  INSTREAM_RULES,
  MAX_SITE_INTERESTS,
  NATIVE_UNIT_RULES,
  adUnitRequestSchema,
  sanitiseNativeCss,
  type AdUnitInfo,
  type NativeLayout,
} from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink } from 'lucide-react';
import { useMemo, useState, type ComponentProps } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CodeBlock } from '@/components/ui/code-block';
import { MultiSelect } from '@/components/ui/combobox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  SubmitButton,
  useZodForm,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';
import { INTEREST_OPTIONS } from '@/lib/interests';
import { NATIVE_CSS_EXAMPLE } from '@/lib/native';
import { usePublicConfig } from '@/lib/publicConfig';
import { siteUrl } from '@/lib/publicSite';
import {
  INSTREAM_POSITION_LABELS,
  NATIVE_LABEL_TEXT,
  NATIVE_LAYOUT_LABELS,
  NO_FILL_LABELS,
  PLACEMENT_LABELS,
  SIZE_OPTIONS,
  siteKeys,
} from '@/lib/sites';
import { cn } from '@/lib/utils';
import { vastExamples } from '@/lib/vast';
import { NativeUnitPreview } from '@/pages/campaigns/NativePreview';

type UnitForm = z.input<typeof adUnitRequestSchema>;

const FORMAT_CHOICES = [
  { value: 'banner', label: 'Banner (image)' },
  { value: 'native', label: 'Native' },
  { value: 'video', label: 'Video' },
] as const;

const NEW_NATIVE = {
  layout: 'in_feed',
  count: NATIVE_UNIT_RULES.defaultCount,
  label: 'sponsored',
  title: '',
  css: '',
} as const satisfies UnitForm['native'];

const NEW_INSTREAM = {
  placement: 'instream',
  position: 'pre_roll',
  skipAfterSeconds: INSTREAM_RULES.defaultSkipAfterSeconds,
  maxDurationSeconds: INSTREAM_RULES.defaultMaxDurationSeconds,
} as const satisfies UnitForm['video'];

/** The form values of a saved unit (null title and CSS become empty fields). */
function formValuesOf(unit: AdUnitInfo): UnitForm {
  return {
    name: unit.name,
    format: unit.format,
    sizes: unit.sizes,
    placement: unit.placement,
    noFill: {
      behavior: unit.noFill.behavior,
      ...(unit.noFill.fallbackHtml ? { fallbackHtml: unit.noFill.fallbackHtml } : {}),
    },
    interests: unit.interests as UnitForm['interests'],
    ...(unit.native
      ? {
          native: {
            layout: unit.native.layout,
            count: unit.native.count,
            label: unit.native.label,
            title: unit.native.title ?? '',
            css: unit.native.css ?? '',
          },
        }
      : {}),
    ...(unit.format === 'video'
      ? {
          video:
            unit.video?.placement === 'instream'
              ? {
                  placement: 'instream',
                  position: unit.video.position ?? 'pre_roll',
                  skipAfterSeconds: unit.video.skipAfterSeconds,
                  maxDurationSeconds:
                    unit.video.maxDurationSeconds ?? INSTREAM_RULES.defaultMaxDurationSeconds,
                }
              : { placement: 'outstream' },
        }
      : {}),
  };
}

const NEW_UNIT: UnitForm = {
  name: '',
  format: 'banner',
  sizes: ['300x250'],
  placement: 'sidebar',
  noFill: { behavior: 'collapse' },
  interests: [],
};

/** A number field's text → number, or undefined while empty (the API then uses the default). */
const numberOrUndefined = (text: string) => (text.trim() === '' ? undefined : Number(text));

/**
 * A whole-number input that keeps what was typed while it has focus (an emptied field stays empty
 * instead of jumping back to the old value) and passes numbers to the form. Left empty, it shows
 * the form's value (the default) again on blur.
 */
function NumberInput({
  value,
  onChange,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'> & {
  value: number | null | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const shown = value === null || value === undefined ? '' : String(value);
  const [text, setText] = useState(shown);
  const [focused, setFocused] = useState(false);
  return (
    <Input
      {...props}
      type="number"
      inputMode="numeric"
      value={focused ? text : shown}
      onFocus={() => {
        setText(shown);
        setFocused(true);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      onChange={(event) => {
        setText(event.target.value);
        onChange(numberOrUndefined(event.target.value));
      }}
    />
  );
}

/** PUB-04: create or edit an ad unit. After creating, the code dialog opens. */
export function AdUnitFormDialog({
  siteId,
  unit,
  open,
  onOpenChange,
  onCreated,
}: {
  siteId: string;
  /** Edit this unit; create a new one when missing. */
  unit?: AdUnitInfo | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (unit: AdUnitInfo) => void;
}) {
  const client = useQueryClient();
  const form = useZodForm(adUnitRequestSchema, {
    values: unit ? formValuesOf(unit) : NEW_UNIT,
  });
  const format = form.watch('format');
  const noFill = form.watch('noFill.behavior');
  // Plan 14 S7: native units cannot be made while native ads are switched off. Saved units (and a
  // choice already made before the setting arrived) stay as they are; the API refuses new ones.
  const { nativeAdsEnabled } = usePublicConfig();
  const nativeOff = !unit && !nativeAdsEnabled;
  const formats = FORMAT_CHOICES.filter(
    (choice) => choice.value !== 'native' || !nativeOff || format === 'native',
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'max-h-[92vh] overflow-y-auto',
          format === 'native' ? 'max-w-2xl' : 'max-w-lg',
        )}
      >
        <DialogHeader>
          <DialogTitle>{unit ? 'Edit ad unit' : 'New ad unit'}</DialogTitle>
          <DialogDescription>
            One unit is one place on your pages where an ad shows. Changes apply to the code you
            already added; you do not need to copy it again.
          </DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              const saved = await apiRequest<AdUnitInfo>(
                unit ? `/publisher/units/${unit.id}` : `/publisher/sites/${siteId}/units`,
                { method: unit ? 'PUT' : 'POST', body: values },
              );
              await client.invalidateQueries({ queryKey: siteKeys.one(siteId) });
              await client.invalidateQueries({ queryKey: siteKeys.all });
              toast.success(unit ? 'Ad unit saved' : 'Ad unit created');
              onOpenChange(false);
              if (!unit) onCreated?.(saved);
            } catch (error) {
              if (
                !applyFieldErrors(error, form.setError, [
                  'name',
                  'format',
                  'sizes',
                  'placement',
                  'noFill.fallbackHtml',
                  'interests',
                  'native',
                  'video',
                ])
              )
                throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} placeholder="For example: Sidebar top" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="format"
            render={({ field }) => (
              <FormItem>
                <FormLabel id="unit-format-label">Format</FormLabel>
                <FormControl>
                  <RadioGroup
                    aria-labelledby="unit-format-label"
                    className={cn(
                      'grid gap-2',
                      formats.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
                    )}
                    value={field.value}
                    disabled={Boolean(unit)}
                    onValueChange={(value: UnitForm['format']) => {
                      field.onChange(value);
                      form.setValue('sizes', value === 'banner' ? ['300x250'] : []);
                      form.setValue('native', value === 'native' ? { ...NEW_NATIVE } : undefined);
                      form.setValue(
                        'video',
                        value === 'video' ? { placement: 'outstream' } : undefined,
                      );
                    }}
                  >
                    {formats.map((choice) => (
                      <label
                        key={choice.value}
                        className="flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm"
                      >
                        <RadioGroupItem value={choice.value} />
                        {choice.label}
                      </label>
                    ))}
                  </RadioGroup>
                </FormControl>
                {unit || nativeOff ? (
                  <FormDescription>
                    {unit
                      ? 'The format cannot change later.'
                      : 'Native ads are switched off for now, so new units can be banner or video.'}
                  </FormDescription>
                ) : null}
                <FormMessage />
              </FormItem>
            )}
          />
          {format === 'banner' ? (
            <FormField
              control={form.control}
              name="sizes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Sizes</FormLabel>
                  <FormControl>
                    <MultiSelect
                      options={SIZE_OPTIONS}
                      value={field.value ?? []}
                      onChange={field.onChange}
                      max={10}
                      placeholder="Choose sizes"
                    />
                  </FormControl>
                  <FormDescription>
                    Choose more than one to let the unit pick the size that fits the space.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}
          {format === 'native' ? <NativeUnitFields /> : null}
          {format === 'video' ? <VideoUnitFields editing={Boolean(unit)} /> : null}
          <FormField
            control={form.control}
            name="placement"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Where on the page</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {Object.entries(PLACEMENT_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormDescription>Only used to group your reports.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="interests"
            render={({ field }) => (
              <FormItem>
                <FormLabel optional>Interests of this ad space</FormLabel>
                <FormControl>
                  <MultiSelect
                    options={INTEREST_OPTIONS}
                    value={field.value ?? []}
                    onChange={field.onChange}
                    max={MAX_SITE_INTERESTS}
                    placeholder="Same as the website"
                    searchPlaceholder="Search interests (English or Hindi)"
                  />
                </FormControl>
                <FormDescription>
                  Empty = the website’s interests (or automatic). Choose up to{' '}
                  {MAX_SITE_INTERESTS.toString()} only if this space always shows one kind of
                  content.
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="noFill.behavior"
            render={({ field }) => (
              <FormItem>
                <FormLabel>When there is no ad</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {Object.entries(NO_FILL_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          {noFill === 'fallback_html' ? (
            <FormField
              control={form.control}
              name="noFill.fallbackHtml"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Your HTML</FormLabel>
                  <FormControl>
                    <Textarea
                      {...field}
                      value={field.value ?? ''}
                      className="font-mono text-xs"
                      rows={4}
                      maxLength={10_000}
                    />
                  </FormControl>
                  <FormDescription>
                    Shown in a sandboxed frame, so scripts cannot run.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <SubmitButton>{unit ? 'Save' : 'Create unit'}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** One radio choice with a line of explanation. */
function ChoiceCard({
  value,
  label,
  description,
  disabled,
}: {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2 rounded-control border p-3 text-sm',
        disabled && 'cursor-not-allowed opacity-60',
      )}
    >
      <RadioGroupItem value={value} disabled={disabled} className="mt-0.5" />
      <span>
        <span className="font-medium">{label}</span>
        {description ? (
          <span className="block text-xs text-muted-foreground">{description}</span>
        ) : null}
      </span>
    </label>
  );
}

/**
 * Native unit settings (NAT-02, plan 14 N7, N8): layout, number of ads, label, title and CSS. The
 * CSS is checked with the same parser as the API while typing; the preview uses only clean CSS.
 */
function NativeUnitFields() {
  const form = useFormContextOfUnit();
  const native = useWatch({ control: form.control, name: 'native' });
  const layout = native?.layout ?? 'in_feed';
  const count = native?.count ?? NATIVE_UNIT_RULES.defaultCount;
  const label = native?.label ?? 'sponsored';
  const title = native?.title ?? '';
  const css = native?.css ?? '';
  const checked = useMemo(() => sanitiseNativeCss(css), [css]);
  const cssErrors = checked.errors;
  return (
    <div className="space-y-5 rounded-control border p-4">
      <FormField
        control={form.control}
        name="native.layout"
        render={({ field }) => (
          <FormItem>
            <FormLabel id="unit-native-layout-label">Layout</FormLabel>
            <FormControl>
              <RadioGroup
                aria-labelledby="unit-native-layout-label"
                className="grid gap-2 sm:grid-cols-3"
                value={field.value}
                onValueChange={(next: NativeLayout) => {
                  field.onChange(next);
                  // A row of recommended ads starts with 4; the others with 1.
                  const current = form.getValues('native.count');
                  if (
                    next === 'content_recommendation' &&
                    current === NATIVE_UNIT_RULES.defaultCount
                  )
                    form.setValue('native.count', NATIVE_UNIT_RULES.defaultRecommendationCount);
                  if (
                    next !== 'content_recommendation' &&
                    current === NATIVE_UNIT_RULES.defaultRecommendationCount
                  )
                    form.setValue('native.count', NATIVE_UNIT_RULES.defaultCount);
                }}
              >
                {(Object.keys(NATIVE_LAYOUT_LABELS) as NativeLayout[]).map((value) => (
                  <ChoiceCard
                    key={value}
                    value={value}
                    label={NATIVE_LAYOUT_LABELS[value].label}
                    description={NATIVE_LAYOUT_LABELS[value].description}
                  />
                ))}
              </RadioGroup>
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="native.count"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Number of ads</FormLabel>
              <Select
                value={String(field.value ?? NATIVE_UNIT_RULES.defaultCount)}
                onValueChange={(value) => field.onChange(Number(value))}
              >
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {[1, 2, 3, 4].map((value) => (
                    <SelectItem key={value} value={String(value)}>
                      {value === 1 ? '1 ad' : `${value.toString()} ads`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormDescription>Fewer show when fewer ads fit your website.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="native.label"
          render={({ field }) => (
            <FormItem>
              <FormLabel id="unit-native-label-label">Label on every ad</FormLabel>
              <FormControl>
                <RadioGroup
                  aria-labelledby="unit-native-label-label"
                  className="flex gap-4 pt-2"
                  value={field.value}
                  onValueChange={field.onChange}
                >
                  {(['sponsored', 'ad'] as const).map((value) => (
                    <label key={value} className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value={value} />
                      {NATIVE_LABEL_TEXT[value]}
                    </label>
                  ))}
                </RadioGroup>
              </FormControl>
              <FormDescription>Always shown, and cannot be hidden with CSS.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
      <FormField
        control={form.control}
        name="native.title"
        render={({ field }) => (
          <FormItem>
            <FormLabel optional>Title above the ads</FormLabel>
            <FormControl>
              <Input
                {...field}
                value={field.value ?? ''}
                placeholder="For example: From around the web"
              />
            </FormControl>
            <FormDescription>
              Suits a row of recommended ads. {title.length.toString()} of{' '}
              {NATIVE_UNIT_RULES.titleMax.toString()} characters.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="native.css"
        render={({ field, fieldState }) => {
          const describedBy = [
            'unit-native-css-hint',
            cssErrors.length ? 'unit-native-css-errors' : null,
            fieldState.error && !cssErrors.length ? 'unit-native-css-server' : null,
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <div className="space-y-1.5">
              <Label htmlFor="unit-native-css">
                Your CSS <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Textarea
                id="unit-native-css"
                ref={field.ref}
                name={field.name}
                value={field.value ?? ''}
                onChange={field.onChange}
                onBlur={field.onBlur}
                rows={5}
                spellCheck={false}
                className="font-mono text-xs"
                aria-invalid={cssErrors.length || fieldState.error ? true : undefined}
                aria-describedby={describedBy}
                placeholder={NATIVE_CSS_EXAMPLE}
              />
              <p id="unit-native-css-hint" className="text-xs text-muted-foreground">
                Optional: to match your page. Use .adsp-unit, .adsp-card, .adsp-img, .adsp-title,
                .adsp-body, .adsp-brand, .adsp-cta and .adsp-heading with colours, borders, spacing
                and fonts. Up to {NATIVE_UNIT_RULES.cssMax.toLocaleString('en-IN')} characters.
              </p>
              <div aria-live="polite">
                {cssErrors.length ? (
                  <ul
                    id="unit-native-css-errors"
                    className="list-disc space-y-0.5 pl-5 text-xs font-medium text-destructive"
                  >
                    {cssErrors.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                ) : css.trim() ? (
                  <p className="flex items-center gap-1 text-xs text-foreground">
                    <CheckCircle2 aria-hidden="true" className="size-3.5 text-success" /> The CSS is
                    allowed.
                  </p>
                ) : null}
              </div>
              {fieldState.error && !cssErrors.length ? (
                <p
                  id="unit-native-css-server"
                  role="alert"
                  className="text-xs font-medium text-destructive"
                >
                  {fieldState.error.message}
                </p>
              ) : null}
            </div>
          );
        }}
      />
      <section className="space-y-1.5" aria-labelledby="unit-native-preview-heading">
        <h3 id="unit-native-preview-heading" className="text-sm font-medium">
          Preview with sample ads
        </h3>
        <NativeUnitPreview
          layout={layout}
          count={count}
          label={label}
          title={title.trim() || null}
          css={cssErrors.length ? null : checked.css}
        />
        {cssErrors.length ? (
          <p className="text-xs text-muted-foreground">
            Shown without your CSS until the problems above are fixed.
          </p>
        ) : null}
      </section>
    </div>
  );
}

/**
 * Video unit settings (VST-01, plan 14 V1): in the page (outstream) or in your own player
 * (in-stream), chosen when the unit is made. In-stream units have a position, a skip time and the
 * longest ad.
 */
function VideoUnitFields({ editing }: { editing: boolean }) {
  const form = useFormContextOfUnit();
  const placement = useWatch({ control: form.control, name: 'video.placement' }) ?? 'outstream';
  // Plan 14 S7: no new in-stream units while in-stream video is switched off.
  const { instreamVideoEnabled } = usePublicConfig();
  const instreamOff = !editing && !instreamVideoEnabled && placement !== 'instream';
  return (
    <div className="space-y-5 rounded-control border p-4">
      <FormField
        control={form.control}
        name="video.placement"
        render={({ field }) => (
          <FormItem>
            <FormLabel id="unit-video-placement-label">Where does the video play?</FormLabel>
            <FormControl>
              <RadioGroup
                aria-labelledby="unit-video-placement-label"
                className="grid gap-2 sm:grid-cols-2"
                value={field.value}
                disabled={editing}
                onValueChange={(value) =>
                  form.setValue(
                    'video',
                    value === 'instream' ? { ...NEW_INSTREAM } : { placement: 'outstream' },
                  )
                }
              >
                <ChoiceCard
                  value="outstream"
                  label="In the page"
                  description="Our player shows the video in an ad space (outstream)."
                  disabled={editing}
                />
                <ChoiceCard
                  value="instream"
                  label="In my own video player"
                  description="Before or during your videos, through a VAST tag (in-stream)."
                  disabled={editing || instreamOff}
                />
              </RadioGroup>
            </FormControl>
            <FormDescription>
              {editing
                ? 'This cannot change. Make a new unit to play video the other way.'
                : instreamOff
                  ? 'Video in your own player is switched off for now, so new video units play in the page. This cannot change after the unit is made.'
                  : 'This cannot change after the unit is made.'}
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      {placement === 'instream' ? (
        <>
          <FormField
            control={form.control}
            name="video.position"
            render={({ field }) => (
              <FormItem>
                <FormLabel id="unit-video-position-label">When the ad plays</FormLabel>
                <FormControl>
                  <RadioGroup
                    aria-labelledby="unit-video-position-label"
                    className="grid gap-2 sm:grid-cols-2"
                    value={field.value ?? 'pre_roll'}
                    onValueChange={field.onChange}
                  >
                    {(['pre_roll', 'mid_roll'] as const).map((value) => (
                      <ChoiceCard
                        key={value}
                        value={value}
                        label={INSTREAM_POSITION_LABELS[value]}
                      />
                    ))}
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="video.skipAfterSeconds"
              render={({ field }) => {
                const skippable = field.value !== null;
                return (
                  <FormItem>
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <Checkbox
                        checked={skippable}
                        onCheckedChange={(on) =>
                          field.onChange(
                            on === true ? INSTREAM_RULES.defaultSkipAfterSeconds : null,
                          )
                        }
                      />
                      Viewers can skip the ad
                    </label>
                    {skippable ? (
                      <>
                        <FormLabel>Skip button after (seconds)</FormLabel>
                        <FormControl>
                          <NumberInput
                            min={INSTREAM_RULES.minSkipAfterSeconds}
                            max={INSTREAM_RULES.maxSkipAfterSeconds}
                            value={field.value}
                            onBlur={field.onBlur}
                            onChange={field.onChange}
                          />
                        </FormControl>
                        <FormDescription>
                          {INSTREAM_RULES.minSkipAfterSeconds.toString()}–
                          {INSTREAM_RULES.maxSkipAfterSeconds.toString()} seconds.
                        </FormDescription>
                      </>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                );
              }}
            />
            <FormField
              control={form.control}
              name="video.maxDurationSeconds"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Longest ad (seconds)</FormLabel>
                  <FormControl>
                    <NumberInput
                      min={INSTREAM_RULES.minMaxDurationSeconds}
                      max={INSTREAM_RULES.maxMaxDurationSeconds}
                      value={field.value}
                      onBlur={field.onBlur}
                      onChange={field.onChange}
                    />
                  </FormControl>
                  <FormDescription>
                    {INSTREAM_RULES.minMaxDurationSeconds.toString()}–
                    {INSTREAM_RULES.maxMaxDurationSeconds.toString()} seconds (empty = 30). Only
                    16:9 videos up to this length play.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

/** The unit form from context (the fields above live inside `<Form>`). */
function useFormContextOfUnit() {
  return useFormContext<UnitForm>();
}

/** In-stream units: the VAST tag URL and player examples (VST-02, plan 14 V20). */
export function VastCode({ unit, vastUrl }: { unit: AdUnitInfo; vastUrl: string }) {
  const examples = vastExamples(vastUrl, unit.video?.position ?? 'pre_roll');
  return (
    <div className="min-w-0 space-y-4">
      <p className="text-sm">
        Your video player asks this address for an ad. Add the address of the page with the video as{' '}
        <code>&amp;url=</code> and a new number as <code>&amp;cb=</code> for every ad break; the
        examples below do both.
      </p>
      <CodeBlock label="VAST tag URL" code={vastUrl} copyLabel="Copy the VAST tag URL" />
      <CodeBlock
        label="Test tag: a 10-second test video, never counted or paid"
        code={`${vastUrl}&test=1`}
        copyLabel="Copy the test tag URL"
      />
      <Tabs defaultValue={examples[0]!.key}>
        <TabsList className="h-auto flex-wrap justify-start">
          {examples.map((example) => (
            <TabsTrigger key={example.key} value={example.key}>
              {example.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {examples.map((example) => (
          <TabsContent key={example.key} value={example.key} className="space-y-2">
            <p className="text-sm text-muted-foreground">{example.intro}</p>
            <CodeBlock
              label={`${example.label} example`}
              code={example.code}
              copyLabel={`Copy the ${example.label} example`}
            />
          </TabsContent>
        ))}
      </Tabs>
      <Alert tone="info" title="Good to know">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Ask for the tag at each break: the links in an answer work for{' '}
            {(INSTREAM_RULES.vastTokenTtlSeconds / 60).toString()} minutes.
          </li>
          <li>Only 16:9 ads up to the unit’s longest length play.</li>
          <li>An in-stream ad counts as viewable after it has played for 2 seconds.</li>
        </ul>
        <a
          className="mt-2 inline-flex items-center gap-1 font-medium text-brand-blue underline"
          href={siteUrl('/help/vast-setup')}
          target="_blank"
          rel="noreferrer"
        >
          How to set up in-stream video <ExternalLink className="size-3" />
        </a>
      </Alert>
    </div>
  );
}

/** The two snippets to paste, and the test link (PUB-04, TAG-08); the VAST tag for in-stream. */
export function UnitCode({ unit }: { unit: AdUnitInfo }) {
  const code = unit.code;
  // App units (plan 15 U8): the SDK snippets. The full app code dialog comes with the app screens.
  if (code.kind === 'app')
    return (
      <div className="min-w-0 space-y-4">
        <CodeBlock label="Android: Gradle" code={code.gradle} />
        <CodeBlock label="Android: Kotlin (start)" code={code.kotlinInit} />
        <CodeBlock label={`Android: Kotlin (${unit.name})`} code={code.kotlinUnit} />
        <CodeBlock label="iOS: Swift Package Manager" code={code.spm} />
        <CodeBlock label="iOS: CocoaPods" code={code.podfile} />
        <CodeBlock label="iOS: Swift (start)" code={code.swiftInit} />
        <CodeBlock label={`iOS: Swift (${unit.name})`} code={code.swiftUnit} />
      </div>
    );
  if (code.vastUrl) return <VastCode unit={unit} vastUrl={code.vastUrl} />;
  return (
    <div className="min-w-0 space-y-4">
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-brand-navy">1. Once per page, inside &lt;head&gt;</p>
        <CodeBlock label="Site script" code={code.siteScript} />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-brand-navy">2. Where the ad should show</p>
        <CodeBlock label={`Ad unit: ${unit.name}`} code={code.unitDiv} />
      </div>
      <Alert tone="info" title="Test it">
        Open{' '}
        <a
          className="font-medium text-brand-blue underline"
          href={code.testUrl}
          target="_blank"
          rel="noreferrer"
        >
          {code.testUrl} <ExternalLink className="inline size-3" />
        </a>{' '}
        to see a test ad. Test views are not counted or paid. Problems?{' '}
        <Link className="font-medium text-brand-blue underline" to="/publisher/install-guide">
          Read the install guide
        </Link>
        .
      </Alert>
    </div>
  );
}

export function UnitCodeDialog({
  unit,
  onOpenChange,
}: {
  unit: AdUnitInfo | null;
  onOpenChange: (open: boolean) => void;
}) {
  const instream = unit?.code.kind === 'web' && Boolean(unit.code.vastUrl);
  return (
    <Dialog open={Boolean(unit)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {instream ? 'Add the VAST tag to your video player' : 'Add the code to your website'}
          </DialogTitle>
          <DialogDescription>
            {instream
              ? 'Copy the tag into your player. Ads start playing once the website is approved.'
              : 'Copy both parts. Ads start showing once the website is approved.'}
          </DialogDescription>
        </DialogHeader>
        {unit ? <UnitCode unit={unit} /> : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
