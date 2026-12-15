import {
  AD_REJECTION_REASON_LABELS,
  CAMPAIGN_WIZARD_STEPS,
  describeDayParts,
  geoRuleKey,
  suggestedBidPaise,
  type AdFormat,
  type AdInfo,
  type AiTargetingSuggestion,
  type CampaignDetail,
  type CampaignInfo,
  type CampaignWizardStep,
  type PricingModel,
  type SocialChannel,
  type WalletSummary,
} from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Pencil, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { MultiSelect } from '@/components/ui/combobox';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { RupeeInput } from '@/components/ui/rupee-input';
import { StatusBadge } from '@/components/ui/status-badge';
import { Stepper } from '@/components/ui/stepper';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import {
  FORMAT_DESCRIPTIONS,
  FORMAT_LABELS,
  placementTypeLabel,
  VIDEO_PLACEMENT_CHOICES,
  PRICING_BY_FORMAT,
  PRICING_LABELS,
  bidText,
  campaignKeys,
  describeGeo,
  describeVideoPlacements,
  floorFor,
  fromIstInput,
  offeredFormats,
  rupees,
  toIstInput,
  useCampaign,
  useCampaignAds,
  useCampaignLimits,
  videoPlacementChoice,
  videoPlacementsOf,
  type VideoPlacementChoice,
} from '@/lib/campaigns';
import {
  CHANNEL_CHOICES,
  channelChoiceOf,
  channelsOf,
  describeChannels,
  type ChannelChoice,
} from '@/lib/apps';
import { goalIdsOf } from '@/lib/conversions';
import { usePublicConfig } from '@/lib/publicConfig';
import { useAiStatus } from '@/lib/ai';
import { interestNames, interestTargetingOn } from '@/lib/interests';
import { adStatusKey } from '@/lib/experiments';
import {
  socialAvailable,
  socialChannelLabel,
  useSocialStatus,
  type CampaignChannelChoice,
} from '@/lib/social';
import {
  apiFieldErrors,
  googleDraftFrom,
  metaDraftFrom,
  settingsBody,
  type SocialErrors,
} from '@/lib/socialForms';
import { categoryName, useCategories } from '@/lib/sites';
import { cn } from '@/lib/utils';

import { AdEditor } from './AdEditor';
import { CreativePreview } from './AdPreview';
import { AiTargetingPanel } from './AiTargetingPanel';
import { ConversionGoalNames, ConversionGoalsField } from './ConversionGoalsField';
import { SitePicker } from './SitePicker';
import {
  CampaignChannelField,
  GoogleFields,
  MetaFields,
  SocialCampaignSummary,
  SocialFeeSplit,
  SocialTargetingFields,
} from './SocialCampaign';
import { ReachEstimatePanel } from './ReachEstimatePanel';
import { EMPTY_TARGETING, TargetingEditor, type TargetingValue } from './TargetingEditor';

const STEP_LABELS: Record<CampaignWizardStep, string> = {
  basics: 'Basics',
  ads: 'Ads',
  budget: 'Budget',
  placement: 'Placement',
  targeting: 'Targeting',
  review: 'Review',
};

/**
 * The steps of a campaign. Instagram, Facebook and Google campaigns (plan 17 S6) have no
 * placement step and their targeting step is the location; a Google search campaign has no ads
 * (its ad is the text in the first step).
 */
function wizardStepsFor(
  channel: CampaignChannelChoice,
  googleSearch = false,
): CampaignWizardStep[] {
  if (channel === 'adspherio') return [...CAMPAIGN_WIZARD_STEPS];
  return CAMPAIGN_WIZARD_STEPS.filter(
    (step) => step !== 'placement' && !(googleSearch && step === 'ads'),
  );
}

const stepItems = (steps: CampaignWizardStep[], social: boolean) =>
  steps.map((key) => ({
    key,
    label: social && key === 'targeting' ? 'Location' : STEP_LABELS[key],
  }));

/** The saved furthest step after finishing `current`: moves on only from the furthest one. */
const advance = (
  saved: CampaignWizardStep,
  current: CampaignWizardStep,
  next: CampaignWizardStep,
) => (saved === current ? next : saved);

/** Server field errors as a readable list. */
function ServerErrors({ error, onFields }: { error: unknown; onFields?: boolean }) {
  if (!error) return null;
  // Details already shown next to their fields are not repeated here.
  const details = error instanceof ApiError && !onFields ? error.details : [];
  return (
    <Alert tone="error" title={errorMessage(error)}>
      {details.length ? (
        <ul className="list-disc pl-5">
          {details.map((detail) => (
            <li key={`${detail.path}-${detail.message}`}>{detail.message}</li>
          ))}
        </ul>
      ) : null}
    </Alert>
  );
}

function StepCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </CardHeader>
      <CardContent className="space-y-6">
        {children}
        <div className="flex flex-wrap justify-between gap-2 border-t pt-4">{footer}</div>
      </CardContent>
    </Card>
  );
}

/** Step 1 of a new campaign: the channel (when social ads are on), then the basics. */
function NewCampaign() {
  const status = useSocialStatus();
  const [channel, setChannel] = useState<CampaignChannelChoice>('adspherio');
  // Wait for the answer, so the channel choice never pops in above the form.
  if (status.isPending) return <PageSpinner />;
  const available = socialAvailable(status.data);
  const social = available && channel !== 'adspherio';
  return (
    <>
      <PageHeader title="New campaign" description="Saved as a draft at every step." />
      <Stepper
        steps={stepItems(wizardStepsFor(social ? channel : 'adspherio'), social)}
        current={0}
      />
      <div className="mt-6 space-y-6">
        {available ? (
          <Card>
            <CardContent className="pt-6">
              <CampaignChannelField value={channel} onChange={setChannel} status={status.data} />
            </CardContent>
          </Card>
        ) : null}
        {social ? <SocialBasicsStep key={channel} channel={channel} /> : <BasicsStep />}
      </div>
    </>
  );
}

/** CMP-02: new campaign (step 1) and the setup of a draft (steps 2–6). */
export function CampaignWizardPage() {
  const { campaignId } = useParams();
  const [params, setParams] = useSearchParams();
  const campaign = useCampaign(campaignId);
  if (!campaignId) return <NewCampaign />;
  if (!campaign.data) return <PageSpinner />;
  if (campaign.data.status !== 'draft')
    return <Navigate to={`/advertiser/campaigns/${campaignId}`} replace />;
  const social = campaign.data.social ?? null;
  const steps = social
    ? wizardStepsFor(social.channel, social.google?.campaignType === 'search')
    : wizardStepsFor('adspherio');
  const fromQuery = params.get('step') as CampaignWizardStep | null;
  const saved = steps.includes(campaign.data.wizardStep) ? campaign.data.wizardStep : steps[0]!;
  const step = fromQuery && steps.includes(fromQuery) ? fromQuery : saved;
  const index = steps.indexOf(step);
  const furthest = steps.indexOf(saved);
  const go = (next: CampaignWizardStep) => setParams({ step: next });
  const nextOf = (current: CampaignWizardStep) =>
    steps[Math.min(steps.indexOf(current) + 1, steps.length - 1)]!;
  const backOf = (current: CampaignWizardStep) => steps[Math.max(steps.indexOf(current) - 1, 0)]!;
  return (
    <>
      <PageHeader
        title={campaign.data.name}
        description="Draft: saved at every step. You can leave and continue later."
        actions={
          <Button variant="outline" asChild>
            <Link to="/advertiser/campaigns">Save and exit</Link>
          </Button>
        }
      />
      <Stepper
        steps={stepItems(steps, Boolean(social))}
        current={index}
        onStepClick={(target) => {
          if (target <= Math.max(furthest, index)) go(steps[target]!);
        }}
      />
      <div className="mt-6">
        {step === 'basics' && social ? (
          <SocialBasicsStep
            channel={social.channel}
            campaign={campaign.data}
            next={nextOf('basics')}
            onDone={() => go(nextOf('basics'))}
          />
        ) : null}
        {step === 'basics' && !social ? (
          <BasicsStep campaign={campaign.data} onDone={() => go('ads')} />
        ) : null}
        {step === 'ads' ? (
          <AdsStep
            campaign={campaign.data}
            next={nextOf('ads')}
            onBack={() => go(backOf('ads'))}
            onDone={() => go(nextOf('ads'))}
          />
        ) : null}
        {step === 'budget' ? (
          <BudgetStep
            campaign={campaign.data}
            next={nextOf('budget')}
            onBack={() => go(backOf('budget'))}
            onDone={() => go(nextOf('budget'))}
          />
        ) : null}
        {step === 'placement' ? (
          <PlacementStep
            campaign={campaign.data}
            onBack={() => go('budget')}
            onDone={() => go('targeting')}
          />
        ) : null}
        {step === 'targeting' && social ? (
          <SocialTargetingStep
            campaign={campaign.data}
            channel={social.channel}
            onBack={() => go(backOf('targeting'))}
            onDone={() => go('review')}
          />
        ) : null}
        {step === 'targeting' && !social ? (
          <TargetingStep
            campaign={campaign.data}
            onBack={() => go('placement')}
            onDone={() => go('review')}
          />
        ) : null}
        {step === 'review' ? (
          <ReviewStep campaign={campaign.data} onEdit={go} onBack={() => go(backOf('review'))} />
        ) : null}
      </div>
    </>
  );
}

/** Saves wizard steps; returns the updated campaign. */
function useSaveSteps(campaignId: string) {
  const client = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  async function save(body: object): Promise<CampaignDetail | null> {
    setSaving(true);
    setError(null);
    try {
      const updated = await apiRequest<CampaignDetail>(`/advertiser/campaigns/${campaignId}`, {
        method: 'PATCH',
        body,
      });
      client.setQueryData(campaignKeys.one(campaignId), updated);
      await client.invalidateQueries({
        queryKey: campaignKeys.all,
        exact: false,
        refetchType: 'none',
      });
      return updated;
    } catch (caught) {
      setError(caught);
      return null;
    } finally {
      setSaving(false);
    }
  }
  return { save, error, saving };
}

// ---------------------------------------------------------------------------------------------
// Step 1: basics
// ---------------------------------------------------------------------------------------------

export function BasicsFields({
  value,
  onChange,
  locked,
}: {
  value: { name: string; format: AdFormat; pricingModel: PricingModel; bidPaise: number | null };
  onChange: (value: {
    name: string;
    format: AdFormat;
    pricingModel: PricingModel;
    bidPaise: number | null;
  }) => void;
  /** Format and pricing cannot change (submitted, or ads exist). */
  locked?: boolean;
}) {
  const limits = useCampaignLimits().data;
  const floor = floorFor(limits, value.format, value.pricingModel);
  const suggested = suggestedBidPaise(floor);
  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <Label htmlFor="campaign-name">Campaign name</Label>
        <Input
          id="campaign-name"
          value={value.name}
          maxLength={120}
          onChange={(event) => onChange({ ...value, name: event.target.value })}
          placeholder="Diwali sale 2026"
        />
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="space-y-2">
          <Label id="campaign-format-label">Ad format</Label>
          <RadioGroup
            aria-labelledby="campaign-format-label"
            value={value.format}
            disabled={locked}
            onValueChange={(format: AdFormat) =>
              onChange({ ...value, format, pricingModel: PRICING_BY_FORMAT[format][0]! })
            }
          >
            {offeredFormats(limits, value.format).map((format) => (
              <label
                key={format}
                className="flex items-start gap-2 rounded-control border p-3 text-sm"
              >
                <RadioGroupItem value={format} className="mt-0.5" />
                <span>
                  <span className="font-medium">{FORMAT_LABELS[format]}</span>
                  <span className="block text-xs text-muted-foreground">
                    {FORMAT_DESCRIPTIONS[format]}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </div>
        <div className="space-y-2">
          <Label id="campaign-pricing-label">You pay</Label>
          <RadioGroup
            aria-labelledby="campaign-pricing-label"
            value={value.pricingModel}
            disabled={locked}
            onValueChange={(pricingModel: PricingModel) => onChange({ ...value, pricingModel })}
          >
            {PRICING_BY_FORMAT[value.format].map((model) => (
              <label
                key={model}
                className="flex items-start gap-2 rounded-control border p-3 text-sm"
              >
                <RadioGroupItem value={model} className="mt-0.5" />
                <span>
                  <span className="font-medium">{PRICING_LABELS[model].short}</span>
                  <span className="block text-xs text-muted-foreground">
                    {model === 'cpv' && limits
                      ? `Per video watched for ${limits.cpvViewSeconds.toString()} seconds (or to the end)`
                      : PRICING_LABELS[model].long}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
          {locked ? (
            <p className="text-xs text-muted-foreground">
              Format and pricing are fixed once ads are added. Duplicate the campaign to change
              them.
            </p>
          ) : null}
        </div>
      </div>
      <div className="max-w-sm space-y-1.5">
        <Label htmlFor="campaign-bid">Your bid ({PRICING_LABELS[value.pricingModel].unit})</Label>
        <RupeeInput
          id="campaign-bid"
          value={value.bidPaise}
          onChange={(bidPaise) => onChange({ ...value, bidPaise })}
        />
        <p className="text-xs text-muted-foreground">
          Minimum {rupees(floor)}. Suggested {rupees(suggested)}: higher bids win more ad spaces.{' '}
          <button
            type="button"
            className="text-primary underline"
            onClick={() => onChange({ ...value, bidPaise: suggested })}
          >
            Use suggested
          </button>
        </p>
      </div>
    </div>
  );
}

function BasicsStep({ campaign, onDone }: { campaign?: CampaignDetail; onDone?: () => void }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const ads = useCampaignAds(campaign?.id);
  const [value, setValue] = useState({
    name: campaign?.name ?? '',
    format: campaign?.format ?? 'banner',
    pricingModel: campaign?.pricingModel ?? 'cpm',
    bidPaise: campaign?.bidPaise ?? null,
  });
  const steps = useSaveSteps(campaign?.id ?? '');
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  async function next() {
    if (value.name.trim().length < 3 || !value.bidPaise) {
      setError(new Error('Enter a campaign name and a bid'));
      return;
    }
    const basics = { ...value, name: value.name.trim(), bidPaise: value.bidPaise };
    if (campaign) {
      if (
        await steps.save({
          basics,
          wizardStep: campaign.wizardStep === 'basics' ? 'ads' : campaign.wizardStep,
        })
      )
        onDone?.();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await apiRequest<CampaignDetail>('/advertiser/campaigns', {
        method: 'POST',
        body: basics,
      });
      await client.invalidateQueries({ queryKey: campaignKeys.all });
      void navigate(`/advertiser/campaigns/${created.id}/setup?step=ads`);
    } catch (caught) {
      setError(caught);
    } finally {
      setSaving(false);
    }
  }
  return (
    <StepCard
      title="Basics"
      description="Choose the format and how you pay. The bid is the most you pay; you often pay less."
      footer={
        <>
          <Button variant="outline" asChild>
            <Link to="/advertiser/campaigns">Cancel</Link>
          </Button>
          <Button onClick={() => void next()} disabled={saving || steps.saving}>
            Save and continue
          </Button>
        </>
      }
    >
      <BasicsFields value={value} onChange={setValue} locked={Boolean(ads.data?.length)} />
      <ServerErrors error={error ?? steps.error} />
    </StepCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 1 of Instagram, Facebook and Google campaigns (plan 17 S6)
// ---------------------------------------------------------------------------------------------

export function SocialBasicsStep({
  channel,
  campaign,
  next,
  onDone,
}: {
  channel: SocialChannel;
  /** A draft being edited; empty = a new campaign. */
  campaign?: CampaignDetail;
  next?: CampaignWizardStep;
  onDone?: () => void;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [name, setName] = useState(campaign?.name ?? '');
  const [format, setFormat] = useState<'banner' | 'video'>(
    campaign?.format === 'video' ? 'video' : 'banner',
  );
  const [meta, setMeta] = useState(() => metaDraftFrom(campaign?.social?.meta));
  const [google, setGoogle] = useState(() => googleDraftFrom(campaign?.social?.google));
  const [errors, setErrors] = useState<SocialErrors>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    const checked = settingsBody(channel, meta, google);
    const fieldErrors: SocialErrors = { ...checked.errors };
    if (name.trim().length < 3) fieldErrors.name = 'Enter a campaign name of at least 3 characters';
    setErrors(fieldErrors);
    setError(null);
    if (!checked.body || Object.keys(fieldErrors).length) return;
    const body = checked.body;
    setSaving(true);
    try {
      if (!campaign) {
        const created = await apiRequest<CampaignInfo>('/advertiser/social/campaigns', {
          method: 'POST',
          body:
            'meta' in body
              ? { channel: 'meta', name: name.trim(), format, meta: body.meta }
              : { channel: 'google', name: name.trim(), google: body.google },
        });
        await client.invalidateQueries({ queryKey: campaignKeys.all });
        // The API sets the next step (ads, or the budget of a search campaign).
        void navigate(`/advertiser/campaigns/${created.id}/setup`);
        return;
      }
      let updated = await apiRequest<CampaignDetail>(
        `/advertiser/social/campaigns/${campaign.id}/settings`,
        { method: 'PUT', body },
      );
      // The name and the wizard step go through the usual update (the bid is not used).
      const renamed = name.trim() !== campaign.name;
      const moveOn = next !== undefined && campaign.wizardStep === 'basics';
      if (renamed || moveOn)
        updated = await apiRequest<CampaignDetail>(`/advertiser/campaigns/${campaign.id}`, {
          method: 'PATCH',
          body: {
            ...(renamed
              ? {
                  basics: {
                    name: name.trim(),
                    format: campaign.format,
                    pricingModel: campaign.pricingModel,
                    bidPaise: campaign.bidPaise ?? 1,
                  },
                }
              : {}),
            ...(moveOn ? { wizardStep: next } : {}),
          },
        });
      client.setQueryData(campaignKeys.one(campaign.id), updated);
      await client.invalidateQueries({
        queryKey: campaignKeys.all,
        exact: false,
        refetchType: 'none',
      });
      onDone?.();
    } catch (caught) {
      setErrors(apiFieldErrors(caught));
      setError(caught);
    } finally {
      setSaving(false);
    }
  }

  const label = socialChannelLabel(channel);
  return (
    <StepCard
      title={`${label} campaign`}
      description={
        channel === 'meta'
          ? 'Choose the goal, where the ads show and who sees them, and write the ad text.'
          : 'Choose the type. Search campaigns need keywords and the text of the ad.'
      }
      footer={
        <>
          <Button variant="outline" asChild>
            <Link to="/advertiser/campaigns">Cancel</Link>
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {saving ? 'Saving…' : 'Save and continue'}
          </Button>
        </>
      }
    >
      <div className="space-y-1.5">
        <Label htmlFor="social-campaign-name">Campaign name</Label>
        <Input
          id="social-campaign-name"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          placeholder="Diwali sale 2026"
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={errors.name ? 'social-campaign-name-error' : undefined}
        />
        {errors.name ? (
          <p id="social-campaign-name-error" className="text-sm text-destructive">
            {errors.name}
          </p>
        ) : null}
      </div>
      {channel === 'meta' ? (
        <>
          <div className="space-y-2">
            <Label id="social-format-label">Ad type</Label>
            <RadioGroup
              aria-labelledby="social-format-label"
              aria-describedby={campaign ? 'social-format-locked' : undefined}
              value={format}
              disabled={Boolean(campaign)}
              onValueChange={(value: 'banner' | 'video') => setFormat(value)}
              className="grid gap-2 sm:grid-cols-2"
            >
              <label className="flex items-start gap-2 rounded-control border p-3 text-sm">
                <RadioGroupItem value="banner" className="mt-0.5" />
                <span className="font-medium">Image</span>
              </label>
              <label className="flex items-start gap-2 rounded-control border p-3 text-sm">
                <RadioGroupItem value="video" className="mt-0.5" />
                <span className="font-medium">Video</span>
              </label>
            </RadioGroup>
            {campaign ? (
              <p id="social-format-locked" className="text-xs text-muted-foreground">
                The ad type is fixed. Make a new campaign to use the other type.
              </p>
            ) : null}
          </div>
          <MetaFields value={meta} onChange={setMeta} errors={errors} />
        </>
      ) : (
        <GoogleFields
          value={google}
          onChange={setGoogle}
          errors={errors}
          typeLocked={Boolean(campaign)}
        />
      )}
      <ServerErrors error={error} onFields={Object.keys(errors).length > 0} />
    </StepCard>
  );
}

/** The location step of a social campaign: location and languages only (plan 17 S6). */
function SocialTargetingStep({
  campaign,
  channel,
  onBack,
  onDone,
}: {
  campaign: CampaignDetail;
  channel: SocialChannel;
  onBack: () => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState(() => targetingFrom(campaign));
  const steps = useSaveSteps(campaign.id);
  return (
    <StepCard
      title="Location and languages"
      description={`Leave them empty to reach all of India. ${socialChannelLabel(channel)} finds the people inside these places.`}
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            disabled={steps.saving}
            onClick={() =>
              void (async () => {
                if (
                  await steps.save({
                    targeting: value,
                    wizardStep: advance(campaign.wizardStep, 'targeting', 'review'),
                  })
                )
                  onDone();
              })()
            }
          >
            Save and continue
          </Button>
        </>
      }
    >
      <SocialTargetingFields value={value} onChange={setValue} channel={channel} />
      <ServerErrors error={steps.error} />
    </StepCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 2: ads
// ---------------------------------------------------------------------------------------------

export function AdCard({
  ad,
  onEdit,
  actions,
}: {
  ad: AdInfo;
  onEdit?: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-3 rounded-card border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-brand-navy">{ad.name}</p>
          <p className="text-xs text-muted-foreground">
            {ad.format === 'banner'
              ? ad.banners
                  .map((banner) => `${banner.width.toString()}×${banner.height.toString()}`)
                  .join(', ')
              : FORMAT_LABELS[ad.format]}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={adStatusKey(ad)} />
          {ad.adminHold && adStatusKey(ad) !== 'paused_by_admin' ? (
            <StatusBadge status="paused_by_admin" />
          ) : null}
          {onEdit ? (
            <Button size="sm" variant="outline" onClick={onEdit}>
              <Pencil /> Edit
            </Button>
          ) : null}
          {actions}
        </div>
      </div>
      {ad.status === 'rejected' && ad.review ? (
        <Alert tone="error" title="Not approved">
          {ad.review.reason ? AD_REJECTION_REASON_LABELS[ad.review.reason] : ''}
          {ad.review.note ? `: ${ad.review.note}` : ''}
        </Alert>
      ) : null}
      {ad.pendingChange ? (
        <Alert tone="info" title="Change waiting for review">
          The approved version below keeps running until the change is approved.
        </Alert>
      ) : null}
      {ad.adminHold ? (
        <Alert
          tone="warning"
          title={ad.adminHold.action === 'pause' ? 'Paused by Adspherio' : 'Removed by Adspherio'}
        >
          {ad.adminHold.reason}
        </Alert>
      ) : null}
      <CreativePreview creative={ad} />
    </div>
  );
}

function AdsStep({
  campaign,
  next,
  onBack,
  onDone,
}: {
  campaign: CampaignDetail;
  next: CampaignWizardStep;
  onBack: () => void;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const socialChannel = campaign.social?.channel;
  const ads = useCampaignAds(campaign.id);
  const [editing, setEditing] = useState<AdInfo | 'new' | null>(null);
  const steps = useSaveSteps(campaign.id);
  const list = ads.data ?? [];
  async function remove(ad: AdInfo) {
    try {
      await apiRequest(`/advertiser/ads/${ad.id}/archive`, { method: 'POST' });
      await client.invalidateQueries({ queryKey: campaignKeys.ads(campaign.id) });
      toast.success(`${ad.name} removed`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }
  return (
    <StepCard
      title="Ads"
      description={
        socialChannel
          ? `Add one or more ${campaign.format === 'video' ? 'video' : 'image'} ads. Our team checks them first, then ${socialChannelLabel(socialChannel)} reviews them too.`
          : `Add one or more ${campaign.format} ads. They take turns, so you can see which works best.`
      }
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            disabled={list.length === 0 || steps.saving}
            onClick={() =>
              void (async () => {
                if (await steps.save({ wizardStep: advance(campaign.wizardStep, 'ads', next) }))
                  onDone();
              })()
            }
          >
            Save and continue
          </Button>
        </>
      }
    >
      {list.length === 0 && !ads.isPending ? (
        <div className="flex flex-col items-center gap-3 rounded-card border border-dashed p-8 text-center">
          <ImagePlus className="size-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">No ads yet.</p>
        </div>
      ) : null}
      <div className="space-y-4">
        {list.map((ad) => (
          <AdCard
            key={ad.id}
            ad={ad}
            onEdit={() => setEditing(ad)}
            actions={
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${ad.name}`}
                onClick={() => void remove(ad)}
              >
                <Trash2 />
              </Button>
            }
          />
        ))}
      </div>
      <Button variant="outline" onClick={() => setEditing('new')}>
        <ImagePlus /> Add {campaign.format} ad
      </Button>
      <ServerErrors error={steps.error} />
      <AdEditor
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        campaignId={campaign.id}
        format={campaign.format}
        channels={socialChannel ? undefined : campaign.placement.channels}
        socialChannel={socialChannel}
        ad={editing === 'new' || editing === null ? undefined : editing}
      />
    </StepCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 3: budget and schedule
// ---------------------------------------------------------------------------------------------

export interface BudgetValue {
  totalBudgetPaise: number | null;
  dailyBudgetPaise: number | null;
  pacing: 'even' | 'asap';
  startAt: string;
  endAt: string;
}

export function budgetFrom(campaign: CampaignDetail): BudgetValue {
  const soon = new Date(Date.now() + 60 * 60_000);
  soon.setMinutes(0, 0, 0);
  return {
    totalBudgetPaise: campaign.totalBudgetPaise,
    dailyBudgetPaise: campaign.dailyBudgetPaise,
    pacing: campaign.pacing,
    startAt: toIstInput(campaign.startAt ?? soon.toISOString()),
    endAt: toIstInput(campaign.endAt),
  };
}

export function budgetBody(value: BudgetValue) {
  return {
    totalBudgetPaise: value.totalBudgetPaise ?? 0,
    dailyBudgetPaise: value.dailyBudgetPaise ?? 0,
    pacing: value.pacing,
    startAt: fromIstInput(value.startAt) ?? new Date().toISOString(),
    endAt: fromIstInput(value.endAt),
  };
}

export function BudgetFields({
  value,
  onChange,
  startLocked,
  spentPaise = 0,
  hidePacing,
}: {
  value: BudgetValue;
  onChange: (value: BudgetValue) => void;
  startLocked?: boolean;
  spentPaise?: number;
  /** Instagram, Facebook and Google pace the budget themselves (plan 17 S6). */
  hidePacing?: boolean;
}) {
  const limits = useCampaignLimits().data;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="total-budget">Total budget</Label>
          <RupeeInput
            id="total-budget"
            value={value.totalBudgetPaise}
            onChange={(totalBudgetPaise) => onChange({ ...value, totalBudgetPaise })}
          />
          <p className="text-xs text-muted-foreground">
            {limits ? `At least ${rupees(limits.minCampaignBudgetPaise)}.` : null}
            {spentPaise ? ` Already spent: ${rupees(spentPaise)}.` : null}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="daily-budget">Daily budget</Label>
          <RupeeInput
            id="daily-budget"
            value={value.dailyBudgetPaise}
            onChange={(dailyBudgetPaise) => onChange({ ...value, dailyBudgetPaise })}
          />
          <p className="text-xs text-muted-foreground">
            {limits ? `At least ${rupees(limits.minDailyBudgetPaise)}. ` : null}Resets at midnight
            (India time).
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="start-at">Start (India time)</Label>
          <Input
            id="start-at"
            type="datetime-local"
            value={value.startAt}
            disabled={startLocked}
            onChange={(event) => onChange({ ...value, startAt: event.target.value })}
          />
          {startLocked ? (
            <p className="text-xs text-muted-foreground">The campaign has started.</p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="end-at">
            End (India time) <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id="end-at"
            type="datetime-local"
            value={value.endAt}
            onChange={(event) => onChange({ ...value, endAt: event.target.value })}
          />
          <p className="text-xs text-muted-foreground">Empty = runs until the budget is used.</p>
        </div>
      </div>
      {hidePacing ? null : (
        <div className="space-y-2">
          <Label id="budget-pacing-label">Delivery</Label>
          <RadioGroup
            aria-labelledby="budget-pacing-label"
            value={value.pacing}
            onValueChange={(pacing: 'even' | 'asap') => onChange({ ...value, pacing })}
            className="grid gap-2 sm:grid-cols-2"
          >
            <label className="flex items-start gap-2 rounded-control border p-3 text-sm">
              <RadioGroupItem value="even" className="mt-0.5" />
              <span>
                <span className="font-medium">Even through the day</span>
                <span className="block text-xs text-muted-foreground">Recommended</span>
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-control border p-3 text-sm">
              <RadioGroupItem value="asap" className="mt-0.5" />
              <span>
                <span className="font-medium">As fast as possible</span>
                <span className="block text-xs text-muted-foreground">
                  The daily budget may run out early in the day
                </span>
              </span>
            </label>
          </RadioGroup>
        </div>
      )}
    </div>
  );
}

function BudgetStep({
  campaign,
  next,
  onBack,
  onDone,
}: {
  campaign: CampaignDetail;
  next: CampaignWizardStep;
  onBack: () => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState(() => budgetFrom(campaign));
  const steps = useSaveSteps(campaign.id);
  const social = campaign.social ?? null;
  const status = useSocialStatus(Boolean(social));
  return (
    <StepCard
      title="Budget and schedule"
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            disabled={steps.saving}
            onClick={() =>
              void (async () => {
                if (
                  await steps.save({
                    budget: budgetBody(value),
                    wizardStep: advance(campaign.wizardStep, 'budget', next),
                  })
                )
                  onDone();
              })()
            }
          >
            Save and continue
          </Button>
        </>
      }
    >
      <BudgetFields value={value} onChange={setValue} hidePacing={Boolean(social)} />
      {social ? (
        <SocialFeeSplit
          dailyBudgetPaise={value.dailyBudgetPaise}
          feeBps={social.feeBps ?? status.data?.feeBps ?? null}
          channel={social.channel}
        />
      ) : null}
      <ServerErrors error={steps.error} />
    </StepCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 4: placement
// ---------------------------------------------------------------------------------------------

export type PlacementValue = CampaignDetail['placement'];

/**
 * "Where should the video play?" for video campaigns (plan 14 V2). While in-stream video is
 * switched off (S7), it cannot be newly added; a campaign that already has it keeps it.
 */
export function VideoPlacementField({
  value,
  saved,
  onChange,
}: {
  value: PlacementValue['videoPlacements'];
  /** What the campaign has saved now (in-stream stays allowed when it is already there). */
  saved: PlacementValue['videoPlacements'];
  onChange: (value: PlacementValue['videoPlacements']) => void;
}) {
  const limits = useCampaignLimits().data;
  const instreamOff = limits?.instreamVideoEnabled === false && !saved.includes('instream');
  return (
    <div className="space-y-2">
      <Label id="video-placement-label">Where should the video play?</Label>
      <RadioGroup
        aria-labelledby="video-placement-label"
        aria-describedby={instreamOff ? 'video-placement-off' : undefined}
        value={videoPlacementChoice(value)}
        onValueChange={(choice: VideoPlacementChoice) => onChange(videoPlacementsOf(choice))}
        className="grid gap-2 md:grid-cols-3"
      >
        {VIDEO_PLACEMENT_CHOICES.map((choice) => {
          const disabled = instreamOff && choice.value !== 'outstream';
          return (
            <label
              key={choice.value}
              className={cn(
                'flex items-start gap-2 rounded-control border p-3 text-sm',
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
      {instreamOff ? (
        <p id="video-placement-off" className="text-xs text-muted-foreground">
          Video in publishers’ players is switched off for now, so the video plays in pages only.
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Where should ads show?" (plan 15 R18): websites, apps or both. New campaigns start with both;
 * campaigns saved before apps came stay on websites until the advertiser changes it. It can change
 * on a running campaign without a new review.
 */
export function ChannelField({
  value,
  saved,
  onChange,
}: {
  value: PlacementValue['channels'];
  /** What the campaign has saved now (for the note about older campaigns). */
  saved: PlacementValue['channels'];
  onChange: (value: PlacementValue['channels']) => void;
}) {
  const { appsEnabled } = usePublicConfig();
  const websitesOnly = channelChoiceOf(saved) === 'web';
  const hints = [
    websitesOnly ? 'channel-websites-only' : null,
    appsEnabled ? null : 'channel-apps-soon',
  ].filter(Boolean);
  return (
    <div className="space-y-2">
      <Label id="channel-label">Where should ads show?</Label>
      <RadioGroup
        aria-labelledby="channel-label"
        aria-describedby={hints.length ? hints.join(' ') : undefined}
        value={channelChoiceOf(value)}
        onValueChange={(choice: ChannelChoice) => onChange(channelsOf(choice))}
        className="grid gap-2 md:grid-cols-3"
      >
        {CHANNEL_CHOICES.map((choice) => (
          <label
            key={choice.value}
            className="flex cursor-pointer items-start gap-2 rounded-control border p-3 text-sm"
          >
            <RadioGroupItem value={choice.value} className="mt-0.5" />
            <span>
              <span className="font-medium">{choice.label}</span>
              <span className="block text-xs text-muted-foreground">{choice.description}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {websitesOnly ? (
        <p id="channel-websites-only" className="text-xs text-muted-foreground">
          Saved now: websites only. Campaigns made before apps were added show on websites only
          until you change this. You can change it at any time, without a new review.
        </p>
      ) : null}
      {appsEnabled ? null : (
        <p id="channel-apps-soon" className="text-xs text-muted-foreground">
          Ads in apps start once publishers’ apps go live.
        </p>
      )}
    </div>
  );
}

export function PlacementFields({
  value,
  onChange,
  format,
  saved,
}: {
  value: PlacementValue;
  onChange: (value: PlacementValue) => void;
  /** The campaign's format: video campaigns also choose where the video plays. */
  format?: AdFormat;
  /** The saved placement, for the in-stream switch (see VideoPlacementField). */
  saved?: PlacementValue;
}) {
  const categories = useCategories();
  const options = (categories.data ?? []).map((category) => ({
    value: category.slug,
    label: category.name,
  }));
  const apps = value.channels.includes('app');
  const web = value.channels.includes('web');
  const where = apps ? (web ? 'websites and apps' : 'apps') : 'websites';
  return (
    <div className="space-y-6">
      <ChannelField
        value={value.channels}
        saved={(saved ?? value).channels}
        onChange={(channels) => onChange({ ...value, channels })}
      />
      {format === 'video' ? (
        <VideoPlacementField
          value={value.videoPlacements}
          saved={(saved ?? value).videoPlacements}
          onChange={(videoPlacements) => onChange({ ...value, videoPlacements })}
        />
      ) : null}
      <div className="space-y-2">
        <Label id="placement-type-label">Which {where}</Label>
        <RadioGroup
          aria-labelledby="placement-type-label"
          value={value.type}
          onValueChange={(type: PlacementValue['type']) => onChange({ ...value, type })}
          className="grid gap-2 md:grid-cols-3"
        >
          {(['all', 'categories', 'sites'] as const).map((type) => (
            <label key={type} className="flex items-start gap-2 rounded-control border p-3 text-sm">
              <RadioGroupItem value={type} className="mt-0.5" />
              <span className="font-medium">{placementTypeLabel(type, value.channels)}</span>
            </label>
          ))}
        </RadioGroup>
      </div>
      {value.type === 'categories' ? (
        <div className="space-y-1.5">
          <Label htmlFor="campaignwizard-website-categories">
            {apps && !web ? 'App categories' : apps ? 'Categories' : 'Website categories'}
          </Label>
          <MultiSelect
            id="campaignwizard-website-categories"
            options={options}
            value={value.categorySlugs}
            onChange={(categorySlugs) => onChange({ ...value, categorySlugs })}
            placeholder="Choose categories"
          />
        </div>
      ) : null}
      {value.type === 'sites' ? (
        <SitePicker
          value={value.siteIds}
          channels={value.channels}
          onChange={(siteIds) => onChange({ ...value, siteIds })}
        />
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor="campaignwizard-never-show-on-websites-about">
          Never show on {where} about
        </Label>
        <MultiSelect
          id="campaignwizard-never-show-on-websites-about"
          options={options}
          value={value.excludedCategorySlugs}
          onChange={(excludedCategorySlugs) => onChange({ ...value, excludedCategorySlugs })}
          placeholder="No exclusions"
        />
        <p className="text-xs text-muted-foreground">
          Brand safety: your ads skip {where} in these categories.
        </p>
      </div>
    </div>
  );
}

function PlacementStep({
  campaign,
  onBack,
  onDone,
}: {
  campaign: CampaignDetail;
  onBack: () => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState(campaign.placement);
  const steps = useSaveSteps(campaign.id);
  return (
    <StepCard
      title="Where ads show"
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            disabled={steps.saving}
            onClick={() =>
              void (async () => {
                if (
                  await steps.save({
                    placement: value,
                    wizardStep:
                      campaign.wizardStep === 'placement' ? 'targeting' : campaign.wizardStep,
                  })
                )
                  onDone();
              })()
            }
          >
            Save and continue
          </Button>
        </>
      }
    >
      <PlacementFields
        value={value}
        onChange={setValue}
        format={campaign.format}
        saved={campaign.placement}
      />
      <ServerErrors error={steps.error} />
    </StepCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 5: targeting
// ---------------------------------------------------------------------------------------------

export const targetingFrom = (campaign: CampaignDetail): TargetingValue => ({
  ...EMPTY_TARGETING,
  ...campaign.targeting,
});

function TargetingStep({
  campaign,
  onBack,
  onDone,
}: {
  campaign: CampaignDetail;
  onBack: () => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState(() => targetingFrom(campaign));
  const [goalIds, setGoalIds] = useState(() => goalIdsOf(campaign));
  const steps = useSaveSteps(campaign.id);
  const aiStatus = useAiStatus();
  const limits = useCampaignLimits().data;
  /** A daily budget from an applied AI suggestion; null = keep the campaign's own. */
  const [dailyBudgetPaise, setDailyBudgetPaise] = useState<number | null>(null);
  /** Remounts the editor after "Apply", so its own state (the hours grid) shows the new values. */
  const [applied, setApplied] = useState(0);
  const budgetChanged = dailyBudgetPaise !== null && dailyBudgetPaise !== campaign.dailyBudgetPaise;

  function applySuggestion(suggestion: AiTargetingSuggestion) {
    const include = new Set(suggestion.geoInclude.map(geoRuleKey));
    setValue((current) => ({
      ...current,
      geoInclude: suggestion.geoInclude,
      geoExclude: current.geoExclude.filter((rule) => !include.has(geoRuleKey(rule))),
      devices: suggestion.devices,
      dayParts: suggestion.dayParts,
      interests: interestTargetingOn(limits) ? suggestion.interests : current.interests,
    }));
    setDailyBudgetPaise(suggestion.dailyBudgetPaise);
    setApplied((count) => count + 1);
    toast.success('Suggestion applied. Check the choices below and change anything you like.');
  }

  return (
    <StepCard
      title="Who sees the ads"
      description="Leave anything empty to reach everyone."
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button
            disabled={steps.saving}
            onClick={() =>
              void (async () => {
                if (
                  await steps.save({
                    targeting: value,
                    conversionGoalIds: goalIds,
                    ...(budgetChanged
                      ? { budget: budgetBody({ ...budgetFrom(campaign), dailyBudgetPaise }) }
                      : {}),
                    wizardStep:
                      campaign.wizardStep === 'targeting' ? 'review' : campaign.wizardStep,
                  })
                )
                  onDone();
              })()
            }
          >
            Save and continue
          </Button>
        </>
      }
    >
      <AiTargetingPanel
        format={campaign.format}
        totalBudgetPaise={campaign.totalBudgetPaise}
        status={aiStatus.data}
        statusLoading={aiStatus.isPending}
        onApply={applySuggestion}
      />
      {dailyBudgetPaise !== null ? (
        <div className="space-y-1.5 rounded-control border p-4">
          <Label htmlFor="targeting-daily-budget">Daily budget</Label>
          <div className="flex flex-wrap items-center gap-3">
            <RupeeInput
              id="targeting-daily-budget"
              className="w-48"
              aria-describedby="targeting-daily-budget-hint"
              value={dailyBudgetPaise}
              onChange={(paise) => setDailyBudgetPaise(paise ?? 0)}
            />
            <Button type="button" variant="ghost" onClick={() => setDailyBudgetPaise(null)}>
              Keep {rupees(campaign.dailyBudgetPaise)}
            </Button>
          </div>
          <p id="targeting-daily-budget-hint" className="text-xs text-muted-foreground">
            From the AI suggestion; change it if you like. It replaces the daily budget of the
            Budget step ({rupees(campaign.dailyBudgetPaise)}) when you save. Total budget:{' '}
            {rupees(campaign.totalBudgetPaise)}.
          </p>
        </div>
      ) : null}
      <TargetingEditor key={applied} value={value} onChange={setValue} />
      <ReachEstimatePanel
        campaign={
          dailyBudgetPaise !== null && dailyBudgetPaise > 0
            ? { ...campaign, dailyBudgetPaise }
            : campaign
        }
        targeting={value}
      />
      <div className="border-t pt-6">
        <ConversionGoalsField value={goalIds} onChange={setGoalIds} />
      </div>
      <ServerErrors error={steps.error} />
    </StepCard>
  );
}

// ---------------------------------------------------------------------------------------------
// Step 6: review and submit
// ---------------------------------------------------------------------------------------------

function SummaryRow({
  label,
  children,
  onEdit,
}: {
  label: string;
  children: ReactNode;
  onEdit?: () => void;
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

export function CampaignSummary({
  campaign,
  onEdit,
  conversionGoals,
}: {
  campaign: CampaignDetail;
  onEdit?: (step: CampaignWizardStep) => void;
  /** Show the conversion goals row (advertiser pages only: it reads the advertiser's goals). */
  conversionGoals?: boolean;
}) {
  if (campaign.social) return <SocialCampaignSummary campaign={campaign} onEdit={onEdit} />;
  return <AdspherioSummary campaign={campaign} onEdit={onEdit} conversionGoals={conversionGoals} />;
}

function AdspherioSummary({
  campaign,
  onEdit,
  conversionGoals,
}: {
  campaign: CampaignDetail;
  onEdit?: ((step: CampaignWizardStep) => void) | undefined;
  conversionGoals?: boolean | undefined;
}) {
  const categories = useCategories();
  const names = (slugs: string[]) =>
    slugs.map((slug) => categoryName(categories.data, slug)).join(', ');
  const t = campaign.targeting;
  return (
    <dl>
      <SummaryRow label="Format and pricing" onEdit={onEdit ? () => onEdit('basics') : undefined}>
        {FORMAT_LABELS[campaign.format]} · {PRICING_LABELS[campaign.pricingModel].short} · bid{' '}
        {bidText(campaign)}
      </SummaryRow>
      <SummaryRow label="Ads" onEdit={onEdit ? () => onEdit('ads') : undefined}>
        {campaign.ads.total} ad{campaign.ads.total === 1 ? '' : 's'}
      </SummaryRow>
      <SummaryRow label="Budget" onEdit={onEdit ? () => onEdit('budget') : undefined}>
        {rupees(campaign.totalBudgetPaise)} total · {rupees(campaign.dailyBudgetPaise)} a day ·{' '}
        {campaign.pacing === 'even' ? 'even delivery' : 'as fast as possible'}
      </SummaryRow>
      <SummaryRow label="Dates (India time)" onEdit={onEdit ? () => onEdit('budget') : undefined}>
        {campaign.startAt
          ? new Date(campaign.startAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
          : '—'}
        {' → '}
        {campaign.endAt
          ? new Date(campaign.endAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
          : 'until the budget is used'}
      </SummaryRow>
      <SummaryRow label="Shows on" onEdit={onEdit ? () => onEdit('placement') : undefined}>
        {describeChannels(campaign.placement.channels)}
      </SummaryRow>
      <SummaryRow label="Placement" onEdit={onEdit ? () => onEdit('placement') : undefined}>
        {placementTypeLabel(campaign.placement.type, campaign.placement.channels)}
        {campaign.placement.type === 'categories'
          ? `: ${names(campaign.placement.categorySlugs)}`
          : ''}
        {campaign.placement.type === 'sites'
          ? `: ${campaign.placement.siteIds.length.toString()} chosen`
          : ''}
        {campaign.placement.excludedCategorySlugs.length
          ? ` · never on ${names(campaign.placement.excludedCategorySlugs)}`
          : ''}
      </SummaryRow>
      {campaign.format === 'video' ? (
        <SummaryRow label="Video plays" onEdit={onEdit ? () => onEdit('placement') : undefined}>
          {describeVideoPlacements(campaign.placement.videoPlacements)}
        </SummaryRow>
      ) : null}
      <SummaryRow label="Location" onEdit={onEdit ? () => onEdit('targeting') : undefined}>
        {describeGeo(t.geoInclude, t.geoExclude)}
      </SummaryRow>
      <SummaryRow
        label="Devices and systems"
        onEdit={onEdit ? () => onEdit('targeting') : undefined}
      >
        {t.devices.length ? t.devices.join(', ') : 'All devices'} ·{' '}
        {t.os.length ? t.os.join(', ') : 'all systems'}
      </SummaryRow>
      <SummaryRow label="Languages" onEdit={onEdit ? () => onEdit('targeting') : undefined}>
        {t.languages.length ? t.languages.join(', ') : 'All languages'}
      </SummaryRow>
      <SummaryRow label="Interests" onEdit={onEdit ? () => onEdit('targeting') : undefined}>
        {interestNames(t.interests, 'Pages about any topic')}
      </SummaryRow>
      <SummaryRow label="Days and hours" onEdit={onEdit ? () => onEdit('targeting') : undefined}>
        {describeDayParts(t.dayParts)}
      </SummaryRow>
      <SummaryRow label="Frequency cap" onEdit={onEdit ? () => onEdit('targeting') : undefined}>
        {t.frequencyCap
          ? `${t.frequencyCap.count.toString()} per person per ${t.frequencyCap.periodHours === 24 ? 'day' : 'week'}`
          : 'No limit'}
      </SummaryRow>
      {conversionGoals ? (
        <SummaryRow
          label="Conversion goals"
          onEdit={onEdit ? () => onEdit('targeting') : undefined}
        >
          <ConversionGoalNames ids={goalIdsOf(campaign)} />
        </SummaryRow>
      ) : null}
    </dl>
  );
}

function ReviewStep({
  campaign,
  onEdit,
  onBack,
}: {
  campaign: CampaignDetail;
  onEdit: (step: CampaignWizardStep) => void;
  onBack: () => void;
}) {
  const social = campaign.social ?? null;
  const status = useSocialStatus(Boolean(social));
  const navigate = useNavigate();
  const client = useQueryClient();
  const wallet = useQuery({
    queryKey: ['wallet'],
    queryFn: () => apiRequest<WalletSummary>('/advertiser/wallet'),
  });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const low =
    wallet.data &&
    campaign.dailyBudgetPaise !== null &&
    wallet.data.availablePaise < campaign.dailyBudgetPaise;
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/advertiser/campaigns/${campaign.id}/submit`, { method: 'POST' });
      await client.invalidateQueries({ queryKey: campaignKeys.all });
      toast.success(
        social
          ? `Sent for review. We check it first, usually within one working day, then ${socialChannelLabel(social.channel)} reviews it too.`
          : 'Sent for review. We usually review ads within one working day.',
      );
      void navigate(`/advertiser/campaigns/${campaign.id}`);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }
  return (
    <StepCard
      title="Review and submit"
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy ? 'Submitting…' : 'Submit for review'}
          </Button>
        </>
      }
    >
      {social ? (
        <SocialCampaignSummary
          campaign={campaign}
          onEdit={onEdit}
          feeBps={status.data?.feeBps ?? null}
        />
      ) : (
        <CampaignSummary campaign={campaign} onEdit={onEdit} conversionGoals />
      )}
      {social ? (
        <Alert tone="info" title="Two reviews">
          Our team checks the campaign first. Then {socialChannelLabel(social.channel)} reviews it
          under its own ad rules, which can reject an ad we approved. The campaign starts once both
          approve it.
        </Alert>
      ) : (
        <Alert tone="info" title="Estimated reach">
          Estimates appear here once there is enough traffic data on the platform. They are only an
          estimate.
        </Alert>
      )}
      {low ? (
        <Alert tone="warning" title="Your wallet is low">
          Your balance ({rupees(wallet.data.availablePaise)}) is less than the daily budget. Ads
          stop when the wallet is empty.{' '}
          <Link to="/advertiser/wallet" className="font-medium underline">
            Add funds
          </Link>
        </Alert>
      ) : null}
      <ServerErrors error={error} />
    </StepCard>
  );
}
