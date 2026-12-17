/**
 * Instagram, Facebook and Google campaigns (M15, plan 17 S6–S8, Batch 3): the channel choice,
 * the channel fields, the location step, the service fee split, the summary, the channel card of
 * the campaign page and its results. Only shown when the API says social ads are on.
 */
import {
  type CampaignDetail,
  type CampaignWizardStep,
  type GoogleCampaignType,
  type KeywordMatchType,
  type MetaCallToAction,
  type MetaObjective,
  type MetaPlacement,
  type SocialChannel,
  type SocialStatus,
} from '@adspherio/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { MultiSelect } from '@/components/ui/combobox';
import { presetRange } from '@/components/ui/date-range-picker';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { TARGET_LANGUAGE_OPTIONS, describeGeo, rupees } from '@/lib/campaigns';
import { formatDateTime } from '@/lib/format';
import { countOf, lastUpdatedText, percentOf, rowLabel, rupeesOf, useReport } from '@/lib/reports';
import {
  CAMPAIGN_CHANNEL_CHOICES,
  CHANNEL_STATUS_LABELS,
  GENDER_CHOICES,
  GOOGLE_TYPE_LABELS,
  MATCH_TYPE_LABELS,
  META_CTA_LABELS,
  META_OBJECTIVE_LABELS,
  META_PLACEMENTS,
  META_PLACEMENT_LABELS,
  REVIEW_STATUS_LABELS,
  REVIEW_STATUS_TONES,
  channelChangeNote,
  channelConnected,
  describeGenders,
  feePercentText,
  feeSplit,
  genderChoiceOf,
  gendersOf,
  socialChannelLabel,
  type CampaignChannelChoice,
  type GenderChoice,
} from '@/lib/social';
import { lines, type GoogleDraft, type MetaDraft, type SocialErrors } from '@/lib/socialForms';
import { cn } from '@/lib/utils';

import { GeoEditor, type TargetingValue } from './TargetingEditor';

export function ChannelBadge({ channel }: { channel: SocialChannel }) {
  return <Badge variant="accent">{socialChannelLabel(channel)}</Badge>;
}

function FieldError({ id, errors, path }: { id: string; errors: SocialErrors; path: string }) {
  return errors[path] ? (
    <p id={id} className="text-sm text-destructive">
      {errors[path]}
    </p>
  ) : null;
}

/** aria props for a field with a hint and maybe an error. */
const described = (errors: SocialErrors, path: string, errorId: string, hintId?: string) => {
  const ids = [hintId, errors[path] ? errorId : null].filter(Boolean).join(' ');
  return {
    'aria-invalid': errors[path] ? true : undefined,
    'aria-describedby': ids || undefined,
  };
};

const selectClass =
  'h-9 w-full rounded-control border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-60';

// ---------------------------------------------------------------------------------------------
// Channel choice (start of the wizard)
// ---------------------------------------------------------------------------------------------

export function CampaignChannelField({
  value,
  onChange,
  status,
}: {
  value: CampaignChannelChoice;
  onChange: (value: CampaignChannelChoice) => void;
  status: SocialStatus | undefined;
}) {
  const off = CAMPAIGN_CHANNEL_CHOICES.filter(
    (choice) => choice.value !== 'adspherio' && !channelConnected(status, choice.value),
  );
  return (
    <div className="space-y-2">
      <Label id="campaign-channel-label">Where should the campaign run?</Label>
      <RadioGroup
        aria-labelledby="campaign-channel-label"
        aria-describedby={off.length ? 'campaign-channel-off' : undefined}
        value={value}
        onValueChange={(next: CampaignChannelChoice) => onChange(next)}
        className="grid gap-2 md:grid-cols-3"
      >
        {CAMPAIGN_CHANNEL_CHOICES.map((choice) => {
          const disabled = off.some((item) => item.value === choice.value);
          return (
            <label
              key={choice.value}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-control border p-3 text-sm',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <RadioGroupItem value={choice.value} disabled={disabled} className="mt-0.5" />
              <span>
                <span className="font-medium">{choice.label}</span>
                <span className="block text-xs text-muted-foreground">{choice.description}</span>
              </span>
            </label>
          );
        })}
      </RadioGroup>
      {off.length ? (
        <p id="campaign-channel-off" className="text-xs text-muted-foreground">
          {off.map((choice) => choice.label).join(' and ')} {off.length === 1 ? 'is' : 'are'} not
          available yet.
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Meta fields
// ---------------------------------------------------------------------------------------------

export function MetaFields({
  value,
  onChange,
  errors,
  textLocked,
  objectiveLocked,
}: {
  value: MetaDraft;
  onChange: (value: MetaDraft) => void;
  errors: SocialErrors;
  /** The ad text is fixed once our review has seen it. */
  textLocked?: boolean;
  /** The objective is fixed once the campaign runs on the channel. */
  objectiveLocked?: boolean;
}) {
  const set = (patch: Partial<MetaDraft>) => onChange({ ...value, ...patch });
  const togglePlacement = (placement: MetaPlacement) =>
    set({
      placements: value.placements.includes(placement)
        ? value.placements.filter((item) => item !== placement)
        : [...value.placements, placement],
    });
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Label id="meta-objective-label">Goal</Label>
        <RadioGroup
          aria-labelledby="meta-objective-label"
          aria-describedby={objectiveLocked ? 'meta-objective-locked' : undefined}
          value={value.objective}
          disabled={objectiveLocked}
          onValueChange={(objective: MetaObjective) => set({ objective })}
          className="grid gap-2 md:grid-cols-3"
        >
          {(Object.keys(META_OBJECTIVE_LABELS) as MetaObjective[]).map((objective) => (
            <label key={objective} className="flex items-start gap-2 rounded-control border p-3">
              <RadioGroupItem value={objective} className="mt-0.5" />
              <span className="text-sm">
                <span className="font-medium">{META_OBJECTIVE_LABELS[objective].label}</span>
                <span className="block text-xs text-muted-foreground">
                  {META_OBJECTIVE_LABELS[objective].description}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {objectiveLocked ? (
          <p id="meta-objective-locked" className="text-xs text-muted-foreground">
            The goal cannot change once the campaign runs.
          </p>
        ) : null}
      </div>

      <fieldset className="space-y-2" aria-describedby="meta-placements-hint">
        <legend className="text-sm font-medium">Where the ads show</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {META_PLACEMENTS.map((placement) => (
            <label
              key={placement}
              className="flex items-center gap-2 rounded-control border p-3 text-sm"
            >
              <Checkbox
                checked={value.placements.includes(placement)}
                onCheckedChange={() => togglePlacement(placement)}
                aria-invalid={errors['meta.placements'] ? true : undefined}
              />
              {META_PLACEMENT_LABELS[placement]}
            </label>
          ))}
        </div>
        <p id="meta-placements-hint" className="text-xs text-muted-foreground">
          Choose at least one. More places reach more people for the same budget.
        </p>
        <FieldError id="meta-placements-error" errors={errors} path="meta.placements" />
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="meta-age-min">Youngest age</Label>
          <Input
            id="meta-age-min"
            inputMode="numeric"
            value={value.ageMin}
            onChange={(event) => set({ ageMin: event.target.value })}
            {...described(errors, 'meta.ageMin', 'meta-age-min-error')}
          />
          <FieldError id="meta-age-min-error" errors={errors} path="meta.ageMin" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="meta-age-max">Oldest age</Label>
          <Input
            id="meta-age-max"
            inputMode="numeric"
            value={value.ageMax}
            onChange={(event) => set({ ageMax: event.target.value })}
            {...described(errors, 'meta.ageMax', 'meta-age-max-error', 'meta-age-hint')}
          />
          <p id="meta-age-hint" className="text-xs text-muted-foreground">
            18 to 65. 65 also reaches older people.
          </p>
          <FieldError id="meta-age-max-error" errors={errors} path="meta.ageMax" />
        </div>
        <div className="space-y-2">
          <Label id="meta-gender-label">Who</Label>
          <RadioGroup
            aria-labelledby="meta-gender-label"
            value={genderChoiceOf(value.genders)}
            onValueChange={(choice: GenderChoice) => set({ genders: gendersOf(choice) })}
            className="flex flex-wrap gap-4"
          >
            {GENDER_CHOICES.map((choice) => (
              <label key={choice.value} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={choice.value} />
                {choice.label}
              </label>
            ))}
          </RadioGroup>
        </div>
      </div>

      <div className="space-y-4">
        {textLocked ? (
          <p id="meta-text-locked" className="text-xs text-muted-foreground">
            The ad text is fixed after review. Duplicate the campaign to change it.
          </p>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="meta-primary-text">Text above the image or video</Label>
          <Textarea
            id="meta-primary-text"
            rows={3}
            maxLength={500}
            disabled={textLocked}
            value={value.primaryText}
            onChange={(event) => set({ primaryText: event.target.value })}
            {...described(
              errors,
              'meta.primaryText',
              'meta-primary-text-error',
              textLocked ? 'meta-text-locked' : undefined,
            )}
          />
          <FieldError id="meta-primary-text-error" errors={errors} path="meta.primaryText" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="meta-headline">Headline</Label>
            <Input
              id="meta-headline"
              maxLength={100}
              disabled={textLocked}
              value={value.headline}
              onChange={(event) => set({ headline: event.target.value })}
              {...described(errors, 'meta.headline', 'meta-headline-error')}
            />
            <FieldError id="meta-headline-error" errors={errors} path="meta.headline" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="meta-cta">Button</Label>
            <select
              id="meta-cta"
              className={selectClass}
              disabled={textLocked}
              value={value.callToAction}
              onChange={(event) => set({ callToAction: event.target.value as MetaCallToAction })}
            >
              {(Object.keys(META_CTA_LABELS) as MetaCallToAction[]).map((cta) => (
                <option key={cta} value={cta}>
                  {META_CTA_LABELS[cta]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Google fields
// ---------------------------------------------------------------------------------------------

/** Search and display: video is not offered (the Google Ads API cannot create it). */
const GOOGLE_TYPES: GoogleCampaignType[] = ['search', 'display'];

export function GoogleFields({
  value,
  onChange,
  errors,
  typeLocked,
  textLocked,
}: {
  value: GoogleDraft;
  onChange: (value: GoogleDraft) => void;
  errors: SocialErrors;
  typeLocked?: boolean;
  textLocked?: boolean;
}) {
  const set = (patch: Partial<GoogleDraft>) => onChange({ ...value, ...patch });
  const types = GOOGLE_TYPES.includes(value.campaignType)
    ? GOOGLE_TYPES
    : [...GOOGLE_TYPES, value.campaignType];
  const headlineCount = lines(value.headlinesText).length;
  const descriptionCount = lines(value.descriptionsText).length;
  const keywordCount = lines(value.keywordsText).length;
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Label id="google-type-label">Campaign type</Label>
        <RadioGroup
          aria-labelledby="google-type-label"
          aria-describedby={typeLocked ? 'google-type-locked' : undefined}
          value={value.campaignType}
          disabled={typeLocked}
          onValueChange={(campaignType: GoogleCampaignType) => set({ campaignType })}
          className="grid gap-2 md:grid-cols-2"
        >
          {types.map((type) => (
            <label key={type} className="flex items-start gap-2 rounded-control border p-3">
              <RadioGroupItem value={type} className="mt-0.5" />
              <span className="text-sm">
                <span className="font-medium">{GOOGLE_TYPE_LABELS[type].label}</span>
                <span className="block text-xs text-muted-foreground">
                  {GOOGLE_TYPE_LABELS[type].description}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {typeLocked ? (
          <p id="google-type-locked" className="text-xs text-muted-foreground">
            The type cannot change. Make a new campaign for another type.
          </p>
        ) : null}
      </div>

      {value.campaignType === 'search' ? (
        <>
          <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
            <div className="space-y-1.5">
              <Label htmlFor="google-keywords">Keywords</Label>
              <Textarea
                id="google-keywords"
                rows={5}
                value={value.keywordsText}
                onChange={(event) => set({ keywordsText: event.target.value })}
                placeholder={'sweet shop pune\ndiwali sweets'}
                {...described(
                  errors,
                  'google.keywords',
                  'google-keywords-error',
                  'google-keywords-hint',
                )}
              />
              <p id="google-keywords-hint" className="text-xs text-muted-foreground">
                One per line: what people type into Google. {keywordCount} added.
              </p>
              <FieldError id="google-keywords-error" errors={errors} path="google.keywords" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="google-match-type">How closely searches must match</Label>
              <select
                id="google-match-type"
                className={selectClass}
                aria-describedby="google-match-type-hint"
                value={value.matchType}
                onChange={(event) => set({ matchType: event.target.value as KeywordMatchType })}
              >
                {(Object.keys(MATCH_TYPE_LABELS) as KeywordMatchType[]).map((type) => (
                  <option key={type} value={type}>
                    {MATCH_TYPE_LABELS[type].label}
                  </option>
                ))}
              </select>
              <p id="google-match-type-hint" className="text-xs text-muted-foreground">
                {MATCH_TYPE_LABELS[value.matchType].description}.
              </p>
            </div>
          </div>
          {textLocked ? (
            <p id="google-text-locked" className="text-xs text-muted-foreground">
              The ad text is fixed after review. Duplicate the campaign to change it.
            </p>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="google-headlines">Headlines</Label>
              <Textarea
                id="google-headlines"
                rows={5}
                disabled={textLocked}
                value={value.headlinesText}
                onChange={(event) => set({ headlinesText: event.target.value })}
                {...described(
                  errors,
                  'google.headlines',
                  'google-headlines-error',
                  'google-headlines-hint',
                )}
              />
              <p id="google-headlines-hint" className="text-xs text-muted-foreground">
                One per line, 3 to 15, each up to 30 characters. Google mixes them. {headlineCount}{' '}
                added.
              </p>
              <FieldError id="google-headlines-error" errors={errors} path="google.headlines" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="google-descriptions">Descriptions</Label>
              <Textarea
                id="google-descriptions"
                rows={5}
                disabled={textLocked}
                value={value.descriptionsText}
                onChange={(event) => set({ descriptionsText: event.target.value })}
                {...described(
                  errors,
                  'google.descriptions',
                  'google-descriptions-error',
                  'google-descriptions-hint',
                )}
              />
              <p id="google-descriptions-hint" className="text-xs text-muted-foreground">
                One per line, 2 to 4, each up to 90 characters. {descriptionCount} added.
              </p>
              <FieldError
                id="google-descriptions-error"
                errors={errors}
                path="google.descriptions"
              />
            </div>
          </div>
          <div className="max-w-xl space-y-1.5">
            <Label htmlFor="google-final-url">Landing page</Label>
            <Input
              id="google-final-url"
              type="url"
              disabled={textLocked}
              value={value.finalUrl}
              placeholder="https://"
              onChange={(event) => set({ finalUrl: event.target.value })}
              {...described(errors, 'google.finalUrl', 'google-final-url-error')}
            />
            <FieldError id="google-final-url-error" errors={errors} path="google.finalUrl" />
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <Label id="google-gender-label">Who</Label>
          <RadioGroup
            aria-labelledby="google-gender-label"
            value={genderChoiceOf(value.genders)}
            onValueChange={(choice: GenderChoice) => set({ genders: gendersOf(choice) })}
            className="flex flex-wrap gap-4"
          >
            {GENDER_CHOICES.map((choice) => (
              <label key={choice.value} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={choice.value} />
                {choice.label}
              </label>
            ))}
          </RadioGroup>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Location step (S6: location and languages map to the channel's targeting)
// ---------------------------------------------------------------------------------------------

export function SocialTargetingFields({
  value,
  onChange,
  channel,
}: {
  value: TargetingValue;
  onChange: (value: TargetingValue) => void;
  channel: SocialChannel;
}) {
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h3 className="text-base">Location</h3>
        <GeoEditor
          include={value.geoInclude}
          exclude={value.geoExclude}
          onChange={(geoInclude, geoExclude) => onChange({ ...value, geoInclude, geoExclude })}
        />
      </section>
      <section className="space-y-1.5">
        <Label htmlFor="social-languages">Languages</Label>
        <MultiSelect
          id="social-languages"
          aria-describedby="social-languages-hint"
          options={TARGET_LANGUAGE_OPTIONS}
          value={value.languages}
          onChange={(languages) => onChange({ ...value, languages })}
          placeholder="Every language"
        />
        <p id="social-languages-hint" className="text-xs text-muted-foreground">
          {channel === 'google'
            ? 'Google shows the ads to people who use Google in these languages.'
            : 'Instagram and Facebook show the ads to people who use the app in these languages.'}
        </p>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Service fee (S9)
// ---------------------------------------------------------------------------------------------

/** "Of your ₹1,000 a day, ₹869.56 goes to Google and ₹130.44 is Adspherio's fee (15%)." */
export function SocialFeeSplit({
  dailyBudgetPaise,
  feeBps,
  channel,
  id,
}: {
  dailyBudgetPaise: number | null;
  feeBps: number | null;
  channel: SocialChannel;
  id?: string;
}) {
  // Kept the same height while the amount is typed, so the page does not jump.
  return (
    <p id={id} className="min-h-10 text-sm text-brand-navy" aria-live="polite">
      {feeBps === null ? null : dailyBudgetPaise ? (
        <>
          Of your {rupees(dailyBudgetPaise)} a day,{' '}
          <strong>{rupees(feeSplit(dailyBudgetPaise, feeBps).channelPaise)}</strong> goes to{' '}
          {socialChannelLabel(channel)} and{' '}
          <strong>{rupees(feeSplit(dailyBudgetPaise, feeBps).feePaise)}</strong> is Adspherio’s
          service fee ({feePercentText(feeBps)}). Both are taken from your wallet as the ads run.
        </>
      ) : (
        <>
          Adspherio’s service fee is {feePercentText(feeBps)}: the rest of your budget goes to{' '}
          {socialChannelLabel(channel)}.
        </>
      )}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------
// Summary (wizard review, campaign page, admin)
// ---------------------------------------------------------------------------------------------

function SummaryRow({
  label,
  children,
  onEdit,
}: {
  label: string;
  children: ReactNode;
  onEdit?: (() => void) | undefined;
}) {
  return (
    <div className="grid gap-1 border-b py-3 last:border-b-0 sm:grid-cols-[180px_1fr_auto] sm:items-start">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
      {onEdit ? (
        <Button size="sm" variant="ghost" onClick={onEdit}>
          Edit
        </Button>
      ) : (
        <span />
      )}
    </div>
  );
}

const ist = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : null;

export function SocialCampaignSummary({
  campaign,
  onEdit,
  feeBps,
}: {
  campaign: CampaignDetail;
  onEdit?: ((step: CampaignWizardStep) => void) | undefined;
  /** The current fee, for campaigns not launched yet (they keep the fee they launch with). */
  feeBps?: number | null | undefined;
}) {
  const social = campaign.social!;
  const edit = (step: CampaignWizardStep) => (onEdit ? () => onEdit(step) : undefined);
  const fee = social.feeBps ?? feeBps ?? null;
  const meta = social.meta;
  const google = social.google;
  const search = google?.campaignType === 'search';
  const languages = campaign.targeting.languages
    .map((code) => TARGET_LANGUAGE_OPTIONS.find((option) => option.value === code)?.label ?? code)
    .join(', ');
  return (
    <dl>
      <SummaryRow label="Runs on" onEdit={edit('basics')}>
        {socialChannelLabel(social.channel)}
        {meta ? ` · ${META_OBJECTIVE_LABELS[meta.objective].label}` : ''}
        {google ? ` · ${GOOGLE_TYPE_LABELS[google.campaignType].label}` : ''}
      </SummaryRow>
      {meta ? (
        <>
          <SummaryRow label="Where" onEdit={edit('basics')}>
            {meta.placements.map((placement) => META_PLACEMENT_LABELS[placement]).join(', ')}
          </SummaryRow>
          <SummaryRow label="Audience" onEdit={edit('basics')}>
            Ages {meta.ageMin}–{meta.ageMax}
            {meta.ageMax === 65 ? '+' : ''} · {describeGenders(meta.genders)}
          </SummaryRow>
          <SummaryRow label="Ad text" onEdit={edit('basics')}>
            <span className="font-medium">{meta.headline}</span>
            <span className="block text-muted-foreground">{meta.primaryText}</span>
            <span className="block text-xs text-muted-foreground">
              Button: {META_CTA_LABELS[meta.callToAction]}
            </span>
          </SummaryRow>
        </>
      ) : null}
      {google && search ? (
        <>
          <SummaryRow label="Keywords" onEdit={edit('basics')}>
            {google.keywords.length} keyword{google.keywords.length === 1 ? '' : 's'}
            {google.keywords.length
              ? ` (${MATCH_TYPE_LABELS[google.keywords[0]!.matchType].label.toLowerCase()}): ${google.keywords
                  .slice(0, 8)
                  .map((keyword) => keyword.text)
                  .join(', ')}${google.keywords.length > 8 ? ', …' : ''}`
              : ''}
          </SummaryRow>
          <SummaryRow label="Search ad" onEdit={edit('basics')}>
            <span className="block">{google.headlines.join(' | ')}</span>
            <span className="block text-muted-foreground">{google.descriptions.join(' ')}</span>
            {google.finalUrl ? (
              <span className="block text-xs break-all text-muted-foreground">
                {google.finalUrl}
              </span>
            ) : null}
          </SummaryRow>
        </>
      ) : null}
      {google && !search ? (
        <SummaryRow label="Audience" onEdit={edit('basics')}>
          {describeGenders(google.genders)}
        </SummaryRow>
      ) : null}
      {!search ? (
        <SummaryRow label="Ads" onEdit={edit('ads')}>
          {campaign.ads.total} ad{campaign.ads.total === 1 ? '' : 's'}
        </SummaryRow>
      ) : null}
      <SummaryRow label="Budget" onEdit={edit('budget')}>
        {rupees(campaign.totalBudgetPaise)} total · {rupees(campaign.dailyBudgetPaise)} a day
        {fee !== null && campaign.dailyBudgetPaise ? (
          <span className="block text-xs text-muted-foreground">
            {rupees(feeSplit(campaign.dailyBudgetPaise, fee).channelPaise)} a day to{' '}
            {socialChannelLabel(social.channel)} and{' '}
            {rupees(feeSplit(campaign.dailyBudgetPaise, fee).feePaise)} service fee (
            {feePercentText(fee)})
          </span>
        ) : null}
      </SummaryRow>
      <SummaryRow label="Dates (India time)" onEdit={edit('budget')}>
        {ist(campaign.startAt) ?? '—'} → {ist(campaign.endAt) ?? 'until the budget is used'}
      </SummaryRow>
      <SummaryRow label="Location" onEdit={edit('targeting')}>
        {describeGeo(campaign.targeting.geoInclude, campaign.targeting.geoExclude)}
      </SummaryRow>
      <SummaryRow label="Languages" onEdit={edit('targeting')}>
        {languages || 'All languages'}
      </SummaryRow>
    </dl>
  );
}

// ---------------------------------------------------------------------------------------------
// Campaign page: the channel's own state (S7, S8)
// ---------------------------------------------------------------------------------------------

export function SocialChannelCard({ campaign }: { campaign: CampaignDetail }) {
  const social = campaign.social!;
  const name = socialChannelLabel(social.channel);
  const note = channelChangeNote(campaign);
  return (
    <Card>
      <CardHeader>
        <CardTitle>On {name}</CardTitle>
        <CardDescription>
          Our team checks the ad first, then {name} reviews it too. Changes you make here are sent
          to {name} at once.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {note ? (
          <Alert tone="warning" title={`Changed in ${name}`}>
            {note}
          </Alert>
        ) : null}
        {social.review.status === 'rejected' ? (
          <Alert tone="error" title={`${name} did not approve the ad`}>
            {social.review.reason ?? 'No reason was given.'} Change the ad and send it again, or
            contact support.
          </Alert>
        ) : null}
        {social.textReviewPending ? (
          <Alert tone="info" title="New keywords wait for our review">
            {name} keeps showing the ads for the keywords we approved until we check the new ones,
            usually within a working day.
          </Alert>
        ) : null}
        {social.syncPending ? (
          <Alert tone="info" title="Waiting to send a change">
            {name} could not take the latest change yet. We try again every 15 minutes; nothing for
            you to do.
          </Alert>
        ) : null}
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-control border p-3">
            <dt className="text-xs text-muted-foreground">State on {name}</dt>
            <dd className="mt-1 font-medium text-brand-navy">
              {CHANNEL_STATUS_LABELS[social.channelStatus]}
            </dd>
          </div>
          <div className="rounded-control border p-3">
            <dt className="text-xs text-muted-foreground">{name} review</dt>
            <dd className="mt-1">
              <Badge variant={REVIEW_STATUS_TONES[social.review.status]}>
                {REVIEW_STATUS_LABELS[social.review.status]}
              </Badge>
              {social.review.at ? (
                <span className="mt-1 block text-xs text-muted-foreground">
                  {formatDateTime(social.review.at)}
                </span>
              ) : null}
            </dd>
          </div>
          <div className="rounded-control border p-3">
            <dt className="text-xs text-muted-foreground">Last checked with {name}</dt>
            <dd className="mt-1 font-medium text-brand-navy">
              {social.lastSyncAt ? formatDateTime(social.lastSyncAt) : 'Not yet'}
            </dd>
          </div>
          <div className="rounded-control border p-3">
            <dt className="text-xs text-muted-foreground">Service fee</dt>
            <dd className="mt-1 font-medium text-brand-navy">
              {social.feeBps === null ? 'Set at launch' : feePercentText(social.feeBps)}
              {social.channelDailyBudgetPaise !== null ? (
                <span className="block text-xs font-normal text-muted-foreground">
                  {rupees(social.channelDailyBudgetPaise)} a day to {name}
                </span>
              ) : null}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

/** The last 30 days of a social campaign by placement (Instagram, Facebook, Google; S11). */
export function SocialResults({ campaign }: { campaign: CampaignDetail }) {
  const range = presetRange('last30');
  const report = useReport({ ...range, groupBy: 'channel', campaignId: campaign.id, limit: 50 });
  const totals = report.data?.totals;
  const tiles = [
    { label: 'Impressions', value: countOf(totals?.impressions) },
    { label: 'Clicks', value: countOf(totals?.clicks) },
    { label: 'CTR', value: percentOf(totals?.ctr) },
    { label: 'Spend with fee', value: rupeesOf(totals?.spendPaise) },
    { label: 'Conversions', value: countOf(totals?.conversions) },
  ];
  const rows = report.data?.rows ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Last 30 days</CardTitle>
        <CardDescription>
          {lastUpdatedText(report.data?.lastUpdated)} ·{' '}
          {socialChannelLabel(campaign.social!.channel)} numbers arrive about once an hour ·{' '}
          <Link
            to={`/advertiser/reports?campaignId=${campaign.id}&groupBy=channel`}
            className="text-brand-blue hover:underline"
          >
            Full report
          </Link>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {tiles.map((tile) => (
            <div key={tile.label} className="rounded-control border p-3">
              <dt className="text-xs text-muted-foreground">{tile.label}</dt>
              <dd className="mt-1 text-lg font-semibold text-brand-navy">
                {report.isPending ? '…' : tile.value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="min-h-16">
          {rows.length ? (
            <table className="w-full text-sm">
              <caption className="sr-only">Results by placement</caption>
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-2 font-medium">
                    Shown on
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Impressions
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Clicks
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Spend with fee
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="border-b last:border-b-0">
                    <th scope="row" className="py-2 text-left font-medium text-brand-navy">
                      {rowLabel('channel', row)}
                    </th>
                    <td className="py-2 text-right tabular-nums">{countOf(row.impressions)}</td>
                    <td className="py-2 text-right tabular-nums">{countOf(row.clicks)}</td>
                    <td className="py-2 text-right tabular-nums">{rupeesOf(row.spendPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : report.isPending ? null : (
            <p className="py-4 text-center text-sm text-muted-foreground">
              No results yet in the last 30 days.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
