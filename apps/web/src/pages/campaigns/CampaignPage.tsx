import type { AdInfo, CampaignDetail } from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Copy, ImagePlus, Pause, Pencil, Play, Square } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { campaignKeys, canPause, isEnded, useCampaign, useCampaignAds } from '@/lib/campaigns';
import { goalIdsOf } from '@/lib/conversions';
import { formatDateTime } from '@/lib/format';
import { SOCIAL_HISTORY_REASONS, socialChannelLabel, useSocialStatus } from '@/lib/social';
import {
  apiFieldErrors,
  googleDraftFrom,
  metaDraftFrom,
  settingsBody,
  type SocialErrors,
} from '@/lib/socialForms';

import { AdEditor } from './AdEditor';
import {
  AdCard,
  BasicsFields,
  BudgetFields,
  CampaignSummary,
  PlacementFields,
  budgetBody,
  budgetFrom,
  targetingFrom,
} from './CampaignWizard';
import { CampaignPerformance } from './CampaignPerformance';
import { BudgetBar } from './CampaignsPage';
import { ConversionGoalsField } from './ConversionGoalsField';
import { DeliveryStats } from './DeliveryStats';
import { CampaignExperiments } from './Experiments';
import {
  ChannelBadge,
  GoogleFields,
  MetaFields,
  SocialChannelCard,
  SocialFeeSplit,
  SocialResults,
  SocialTargetingFields,
} from './SocialCampaign';
import { TargetingEditor } from './TargetingEditor';
import { VideoFunnelCard } from './VideoFunnel';

const HISTORY_REASONS: Record<string, string> = {
  start_date: 'Start date reached',
  end_date: 'End date passed',
  daily_reset: 'New day (IST)',
  daily_budget: "Today's budget used",
  budget_used: 'Total budget used',
  admin_pause: 'Paused by Adspherio',
  admin_stop: 'Stopped by Adspherio',
  admin_release: 'Released by Adspherio',
  duplicated: 'Copied from another campaign',
  ...SOCIAL_HISTORY_REASONS,
};

/** One edit dialog: a form plus save with server errors (CMP-04). */
function EditDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  onSave,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  onSave: () => Promise<void>;
  wide?: boolean;
}) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={
          wide ? 'max-h-[92vh] max-w-4xl overflow-y-auto' : 'max-h-[92vh] max-w-2xl overflow-y-auto'
        }
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {children}
        {error ? (
          <Alert tone="error" title={errorMessage(error)}>
            {error instanceof ApiError && error.details.length ? (
              <ul className="list-disc pl-5">
                {error.details.map((detail) => (
                  <li key={`${detail.path}-${detail.message}`}>{detail.message}</li>
                ))}
              </ul>
            ) : null}
          </Alert>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              onSave().then(
                () => {
                  setBusy(false);
                  onOpenChange(false);
                },
                (caught: unknown) => {
                  setBusy(false);
                  setError(caught);
                },
              );
            }}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function useCampaignActions(campaign: CampaignDetail) {
  const client = useQueryClient();
  const refresh = async (updated?: CampaignDetail) => {
    if (updated) client.setQueryData(campaignKeys.one(campaign.id), updated);
    await client.invalidateQueries({ queryKey: campaignKeys.all });
  };
  const patch = async (body: object) => {
    const updated = await apiRequest<CampaignDetail>(`/advertiser/campaigns/${campaign.id}`, {
      method: 'PATCH',
      body,
    });
    await refresh(updated);
    toast.success('Saved. Changes apply at once.');
  };
  const action = async (name: 'pause' | 'resume' | 'stop', done: string) => {
    try {
      const updated = await apiRequest<CampaignDetail>(
        `/advertiser/campaigns/${campaign.id}/${name}`,
        {
          method: 'POST',
        },
      );
      await refresh(updated);
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  return { patch, action, refresh };
}

/** CMP-03 (setup part) and CMP-04: one campaign with its ads and history. */
export function CampaignPage() {
  const { campaignId = '' } = useParams();
  const campaign = useCampaign(campaignId);
  if (!campaign.data) return <PageSpinner />;
  return <CampaignView campaign={campaign.data} />;
}

function CampaignView({ campaign }: { campaign: CampaignDetail }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const ads = useCampaignAds(campaign.id, true);
  const { patch, action, refresh } = useCampaignActions(campaign);
  const [dialog, setDialog] = useState<
    'budget' | 'placement' | 'targeting' | 'goals' | 'social' | 'stop' | null
  >(null);
  /** Instagram and Facebook or Google (plan 17): the channel's own card, fields and results. */
  const social = campaign.social ?? null;
  const socialStatus = useSocialStatus(Boolean(social));
  const search = social?.google?.campaignType === 'search';
  const [meta, setMeta] = useState(() => metaDraftFrom(social?.meta));
  const [google, setGoogle] = useState(() => googleDraftFrom(social?.google));
  const [socialErrors, setSocialErrors] = useState<SocialErrors>({});
  const [adEditing, setAdEditing] = useState<AdInfo | 'new' | null>(null);
  const ended = isEnded(campaign.status);
  const started =
    !['draft', 'pending_review', 'rejected', 'scheduled'].includes(campaign.status) ||
    (campaign.startAt !== null && new Date(campaign.startAt) <= new Date());

  const [basics, setBasics] = useState({
    name: campaign.name,
    format: campaign.format,
    pricingModel: campaign.pricingModel,
    bidPaise: campaign.bidPaise,
  });
  const [budget, setBudget] = useState(() => budgetFrom(campaign));
  const [placement, setPlacement] = useState(campaign.placement);
  const [targeting, setTargeting] = useState(() => targetingFrom(campaign));
  const [goalIds, setGoalIds] = useState(() => goalIdsOf(campaign));
  const open = (name: typeof dialog) => {
    setBasics({
      name: campaign.name,
      format: campaign.format,
      pricingModel: campaign.pricingModel,
      bidPaise: campaign.bidPaise,
    });
    setBudget(budgetFrom(campaign));
    setPlacement(campaign.placement);
    setTargeting(targetingFrom(campaign));
    setGoalIds(goalIdsOf(campaign));
    setMeta(metaDraftFrom(social?.meta));
    setGoogle(googleDraftFrom(social?.google));
    setSocialErrors({});
    setDialog(name);
  };

  /** Saves the channel fields; they go to the channel at once (S8). */
  async function saveSocial() {
    if (!social) return;
    const checked = settingsBody(social.channel, meta, google);
    setSocialErrors(checked.errors);
    if (!checked.body) throw new Error('Check the fields marked below');
    try {
      const updated = await apiRequest<CampaignDetail>(
        `/advertiser/social/campaigns/${campaign.id}/settings`,
        { method: 'PUT', body: checked.body },
      );
      await refresh(updated);
      toast.success(`Saved. The change goes to ${socialChannelLabel(social.channel)} at once.`);
    } catch (error) {
      setSocialErrors(apiFieldErrors(error));
      throw error;
    }
  }

  async function adAction(
    ad: AdInfo,
    name: 'pause' | 'resume' | 'archive' | 'submit',
    done: string,
  ) {
    try {
      await apiRequest(`/advertiser/ads/${ad.id}/${name}`, { method: 'POST' });
      await Promise.all([
        client.invalidateQueries({ queryKey: campaignKeys.ads(campaign.id, true) }),
        client.invalidateQueries({ queryKey: campaignKeys.one(campaign.id) }),
      ]);
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function duplicate() {
    try {
      const copy = await apiRequest<CampaignDetail>(
        `/advertiser/campaigns/${campaign.id}/duplicate`,
        {
          method: 'POST',
        },
      );
      await client.invalidateQueries({ queryKey: campaignKeys.all });
      toast.success('Copied as a new draft');
      void navigate(`/advertiser/campaigns/${copy.id}/setup?step=basics`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <>
      <PageHeader
        title={campaign.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={campaign.status} />
            {social ? <ChannelBadge channel={social.channel} /> : null}
          </span>
        }
        actions={
          <>
            {campaign.status === 'draft' ? (
              <Button asChild>
                <Link to={`/advertiser/campaigns/${campaign.id}/setup`}>Continue setup</Link>
              </Button>
            ) : null}
            {canPause(campaign.status) ? (
              <Button variant="outline" onClick={() => void action('pause', 'Campaign paused')}>
                <Pause /> Pause
              </Button>
            ) : null}
            {campaign.status === 'paused' ? (
              <Button onClick={() => void action('resume', 'Campaign resumed')}>
                <Play /> Resume
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => void duplicate()}>
              <Copy /> Duplicate
            </Button>
            {!ended && campaign.status !== 'draft' ? (
              <Button variant="outline" onClick={() => setDialog('stop')}>
                <Square /> Stop
              </Button>
            ) : null}
          </>
        }
      />

      <div className="space-y-4">
        {campaign.status === 'pending_review' && social ? (
          <Alert tone="info" title="In review">
            Our team checks the {search ? 'ad text' : 'ads'} first, usually within one working day.
            Then {socialChannelLabel(social.channel)} reviews it too.
          </Alert>
        ) : null}
        {campaign.status === 'pending_review' && !social ? (
          <Alert tone="info" title="In review">
            Our team checks every ad, usually within one working day. The campaign starts once an ad
            is approved.
          </Alert>
        ) : null}
        {campaign.status === 'rejected' && search ? (
          <Alert tone="error" title="The ad text was not approved">
            Change the text under Channel settings and save it to send it again. The reason is in
            the history.
          </Alert>
        ) : null}
        {campaign.status === 'rejected' && !search ? (
          <Alert tone="error" title="No ad was approved">
            Fix the ads below (the reason is shown on each) and save them to send them again.
          </Alert>
        ) : null}
        {campaign.adminHold ? (
          <Alert tone="error" title="Paused by Adspherio">
            {campaign.adminHold.reason}. Contact support to resume it.
          </Alert>
        ) : null}
        {campaign.status === 'daily_budget_reached' ? (
          <Alert tone="warning" title="Today's budget is used">
            The campaign runs again at midnight (India time). Raise the daily budget to keep it
            running today.
          </Alert>
        ) : null}

        <Tabs defaultValue="overview">
          <TabsList className="h-auto flex-wrap justify-start">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            {search ? null : <TabsTrigger value="ads">Ads ({campaign.ads.total})</TabsTrigger>}
            {social ? null : <TabsTrigger value="ab-test">A/B test</TabsTrigger>}
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="space-y-4">
            {social ? <SocialChannelCard campaign={campaign} /> : null}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>Budget</CardTitle>
                {!ended ? (
                  <Button size="sm" variant="outline" onClick={() => open('budget')}>
                    <Pencil /> {social ? 'Edit budget and dates' : 'Edit budget, dates and bid'}
                  </Button>
                ) : null}
              </CardHeader>
              <CardContent>
                <BudgetBar campaign={campaign} />
                {social ? null : (
                  <DeliveryStats campaignId={campaign.id} pricingModel={campaign.pricingModel} />
                )}
                <p className="mt-3 text-sm text-muted-foreground">
                  {social
                    ? `Spend and the service fee are taken from your wallet every hour, as ${socialChannelLabel(social.channel)} reports the spend.`
                    : 'Spend is taken from your wallet every minute as ads run.'}
                </p>
              </CardContent>
            </Card>
            {social ? (
              <SocialResults campaign={campaign} />
            ) : (
              <CampaignPerformance campaignId={campaign.id} pricingModel={campaign.pricingModel} />
            )}
            {campaign.format === 'video' && !social ? (
              <VideoFunnelCard
                campaignId={campaign.id}
                ads={(ads.data ?? []).filter((ad) => ad.format === 'video')}
              />
            ) : null}
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle>Setup</CardTitle>
                {!ended && social ? (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => open('social')}>
                      <Pencil /> Channel settings
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => open('targeting')}>
                      <Pencil /> Location and languages
                    </Button>
                  </div>
                ) : null}
                {!ended && !social ? (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => open('placement')}>
                      <Pencil /> Placement
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => open('targeting')}>
                      <Pencil /> Targeting
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => open('goals')}>
                      <Pencil /> Conversion goals
                    </Button>
                  </div>
                ) : null}
              </CardHeader>
              <CardContent>
                <CampaignSummary campaign={campaign} conversionGoals />
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="ads" className="space-y-4">
            {!ended ? (
              <Button variant="outline" onClick={() => setAdEditing('new')}>
                <ImagePlus /> Add {campaign.format} ad
              </Button>
            ) : null}
            {(ads.data ?? []).map((ad) => (
              <AdCard
                key={ad.id}
                ad={ad}
                onEdit={
                  !ended && ad.status !== 'archived' && !ad.adminHold
                    ? () => setAdEditing(ad)
                    : undefined
                }
                actions={
                  ended || ad.status === 'archived' ? null : (
                    <>
                      {ad.status === 'approved' ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void adAction(ad, 'pause', 'Ad paused')}
                        >
                          Pause
                        </Button>
                      ) : null}
                      {ad.status === 'paused' && !ad.adminHold ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void adAction(ad, 'resume', 'Ad resumed')}
                        >
                          Resume
                        </Button>
                      ) : null}
                      {(ad.status === 'draft' || ad.status === 'rejected') &&
                      campaign.status !== 'draft' ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void adAction(ad, 'submit', 'Sent for review')}
                        >
                          Send for review
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void adAction(ad, 'archive', 'Ad removed')}
                      >
                        Remove
                      </Button>
                    </>
                  )
                }
              />
            ))}
          </TabsContent>
          <TabsContent value="ab-test">
            <CampaignExperiments campaign={campaign} />
          </TabsContent>
          <TabsContent value="history">
            <Card>
              <CardContent className="pt-6">
                <ol className="space-y-3">
                  {[...campaign.statusHistory].reverse().map((entry, index) => (
                    <li
                      key={`${entry.at}-${index.toString()}`}
                      className="flex flex-wrap items-start gap-3 text-sm"
                    >
                      <span className="w-40 shrink-0 text-muted-foreground">
                        {formatDateTime(entry.at)}
                      </span>
                      <span className="font-medium">{statusLabel(entry.status)}</span>
                      {entry.reason ? (
                        <span className="text-muted-foreground">
                          {HISTORY_REASONS[entry.reason] ?? entry.reason.replace(/_/g, ' ')}
                        </span>
                      ) : null}
                      {entry.note ? (
                        <span className="text-muted-foreground">“{entry.note}”</span>
                      ) : null}
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <EditDialog
        open={dialog === 'budget'}
        onOpenChange={(next) => !next && setDialog(null)}
        title={social ? 'Budget and dates' : 'Budget, dates and bid'}
        description={
          social
            ? `Budgets can go up or down, but not below what is already spent. ${socialChannelLabel(social.channel)} gets the change at once.`
            : 'Budgets can go up or down, but not below what is already spent.'
        }
        onSave={() =>
          social
            ? patch({ budget: budgetBody(budget) })
            : patch({
                basics: { ...basics, bidPaise: basics.bidPaise ?? 0 },
                budget: budgetBody(budget),
              })
        }
      >
        <div className="space-y-6">
          {social ? null : <BasicsFields value={basics} onChange={setBasics} locked />}
          <BudgetFields
            value={budget}
            onChange={setBudget}
            startLocked={started}
            spentPaise={campaign.spentPaise}
            hidePacing={Boolean(social)}
          />
          {social ? (
            <SocialFeeSplit
              dailyBudgetPaise={budget.dailyBudgetPaise}
              feeBps={social.feeBps ?? socialStatus.data?.feeBps ?? null}
              channel={social.channel}
            />
          ) : null}
        </div>
      </EditDialog>
      {social ? (
        <EditDialog
          open={dialog === 'social'}
          onOpenChange={(next) => !next && setDialog(null)}
          title={`${socialChannelLabel(social.channel)} settings`}
          description={`Changes go to ${socialChannelLabel(social.channel)} at once.`}
          onSave={saveSocial}
          wide
        >
          {social.channel === 'meta' ? (
            <MetaFields
              value={meta}
              onChange={setMeta}
              errors={socialErrors}
              textLocked={campaign.status !== 'draft'}
              objectiveLocked={social.launched}
            />
          ) : (
            <GoogleFields
              value={google}
              onChange={setGoogle}
              errors={socialErrors}
              typeLocked
              textLocked={campaign.status !== 'draft' && campaign.status !== 'rejected'}
            />
          )}
        </EditDialog>
      ) : null}
      <EditDialog
        open={dialog === 'placement'}
        onOpenChange={(next) => !next && setDialog(null)}
        title="Placement"
        description="Changes apply at once and need no review."
        onSave={() => patch({ placement })}
      >
        <PlacementFields
          value={placement}
          onChange={setPlacement}
          format={campaign.format}
          saved={campaign.placement}
        />
      </EditDialog>
      <EditDialog
        open={dialog === 'targeting'}
        onOpenChange={(next) => !next && setDialog(null)}
        title={social ? 'Location and languages' : 'Targeting'}
        description="Changes apply at once and need no review."
        onSave={() => patch({ targeting })}
        wide
      >
        {social ? (
          <SocialTargetingFields
            value={targeting}
            onChange={setTargeting}
            channel={social.channel}
          />
        ) : (
          <TargetingEditor value={targeting} onChange={setTargeting} />
        )}
      </EditDialog>
      <EditDialog
        open={dialog === 'goals'}
        onOpenChange={(next) => !next && setDialog(null)}
        title="Conversion goals"
        description="Choose the goals this campaign's reports show."
        onSave={() => patch({ conversionGoalIds: goalIds })}
      >
        <ConversionGoalsField value={goalIds} onChange={setGoalIds} />
      </EditDialog>
      <ConfirmDialog
        open={dialog === 'stop'}
        onOpenChange={(next) => !next && setDialog(null)}
        title="Stop this campaign?"
        description="Stopping is final. To run it again later, duplicate it."
        confirmLabel="Stop campaign"
        destructive
        onConfirm={() => action('stop', 'Campaign stopped')}
      />
      <AdEditor
        open={adEditing !== null}
        onOpenChange={(next) => !next && setAdEditing(null)}
        campaignId={campaign.id}
        format={campaign.format}
        channels={social ? undefined : campaign.placement.channels}
        socialChannel={social?.channel}
        ad={adEditing === 'new' || adEditing === null ? undefined : adEditing}
        onSaved={() =>
          void client.invalidateQueries({ queryKey: campaignKeys.ads(campaign.id, true) })
        }
      />
    </>
  );
}
