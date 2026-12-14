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
  const { patch, action } = useCampaignActions(campaign);
  const [dialog, setDialog] = useState<
    'budget' | 'placement' | 'targeting' | 'goals' | 'stop' | null
  >(null);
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
    setDialog(name);
  };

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
        description={<StatusBadge status={campaign.status} />}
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
        {campaign.status === 'pending_review' ? (
          <Alert tone="info" title="In review">
            Our team checks every ad, usually within one working day. The campaign starts once an ad
            is approved.
          </Alert>
        ) : null}
        {campaign.status === 'rejected' ? (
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
            <TabsTrigger value="ads">Ads ({campaign.ads.total})</TabsTrigger>
            <TabsTrigger value="ab-test">A/B test</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle>Budget</CardTitle>
                {!ended ? (
                  <Button size="sm" variant="outline" onClick={() => open('budget')}>
                    <Pencil /> Edit budget, dates and bid
                  </Button>
                ) : null}
              </CardHeader>
              <CardContent>
                <BudgetBar campaign={campaign} />
                <DeliveryStats campaignId={campaign.id} pricingModel={campaign.pricingModel} />
                <p className="mt-3 text-sm text-muted-foreground">
                  Spend is taken from your wallet every minute as ads run.
                </p>
              </CardContent>
            </Card>
            <CampaignPerformance campaignId={campaign.id} pricingModel={campaign.pricingModel} />
            {campaign.format === 'video' ? (
              <VideoFunnelCard
                campaignId={campaign.id}
                ads={(ads.data ?? []).filter((ad) => ad.format === 'video')}
              />
            ) : null}
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle>Setup</CardTitle>
                {!ended ? (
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
        title="Budget, dates and bid"
        description="Budgets can go up or down, but not below what is already spent."
        onSave={() =>
          patch({
            basics: { ...basics, bidPaise: basics.bidPaise ?? 0 },
            budget: budgetBody(budget),
          })
        }
      >
        <div className="space-y-6">
          <BasicsFields value={basics} onChange={setBasics} locked />
          <BudgetFields
            value={budget}
            onChange={setBudget}
            startLocked={started}
            spentPaise={campaign.spentPaise}
          />
        </div>
      </EditDialog>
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
        title="Targeting"
        description="Changes apply at once and need no review."
        onSave={() => patch({ targeting })}
        wide
      >
        <TargetingEditor value={targeting} onChange={setTargeting} />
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
        channels={campaign.placement.channels}
        ad={adEditing === 'new' || adEditing === null ? undefined : adEditing}
        onSaved={() =>
          void client.invalidateQueries({ queryKey: campaignKeys.ads(campaign.id, true) })
        }
      />
    </>
  );
}
