import type { CampaignInfo, PlacementInfo } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { useCurrentUser } from '@/app/guards';
import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/ui/status-badge';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { adminCampaignKeys } from '@/lib/campaigns';
import { capText, placementKeys, shareText, sitesSummary } from '@/lib/placements';

import { PlacementEditor } from './PlacementEditor';

type AdminCampaignItem = CampaignInfo & {
  advertiser: { id: string; name: string; email: string; businessName: string | null };
};

/**
 * Admin → Placement rules (plan 18): campaigns whose websites, fixed shares or daily limits the
 * super admin has set on top of the automatic auction. Every admin can look; only the super admin
 * can change them.
 */
export function PlacementRulesPage() {
  const me = useCurrentUser();
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const list = useQuery({
    queryKey: placementKeys.list,
    queryFn: () => apiRequest<PlacementInfo[]>('/admin/placements'),
  });
  const columns: Column<PlacementInfo>[] = [
    {
      key: 'campaign',
      header: 'Campaign',
      cell: (row) => (
        <div>
          <Link
            className="font-medium text-brand-navy hover:underline"
            to={`/admin/campaigns/${row.campaignId}`}
            onClick={(event) => event.stopPropagation()}
          >
            {row.campaignName}
          </Link>
          <div className="mt-1">
            <StatusBadge status={row.campaignStatus} />
          </div>
        </div>
      ),
    },
    { key: 'advertiser', header: 'Advertiser', cell: (row) => row.advertiserName },
    { key: 'sites', header: 'Websites', cell: (row) => sitesSummary(row.sites) },
    {
      key: 'shares',
      header: 'Fixed shares',
      cell: (row) =>
        row.shares.length ? (
          <ul className="space-y-0.5">
            {row.shares.map((share) => (
              <li key={`${share.siteId}-${share.unitId ?? 'all'}`}>{shareText(share)}</li>
            ))}
          </ul>
        ) : (
          '—'
        ),
    },
    {
      key: 'caps',
      header: 'Daily limits',
      cell: (row) =>
        row.caps.length ? (
          <ul className="space-y-0.5">
            {row.caps.map((cap) => (
              <li key={cap.siteId}>
                {cap.siteName} · {capText(cap)}
              </li>
            ))}
          </ul>
        ) : (
          '—'
        ),
    },
  ];
  return (
    <>
      <PageHeader
        title="Placement rules"
        description="Choose where a campaign shows and how much of a website it gets. The auction decides the rest."
        actions={
          me.isSuperAdmin ? (
            <Button onClick={() => setPicking(true)}>
              <Plus /> Add rule
            </Button>
          ) : null
        }
      />
      {!me.isSuperAdmin ? (
        <Alert tone="info" className="mb-4">
          Only the super admin can change this.
        </Alert>
      ) : null}
      {list.error ? (
        <Alert tone="error" className="mb-4">
          {errorMessage(list.error)}
        </Alert>
      ) : null}
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.campaignId}
        loading={list.isLoading}
        onRowClick={(row) => setEditing({ id: row.campaignId, name: row.campaignName })}
        empty={{
          title: 'No rules yet',
          description: 'Every campaign shows wherever the auction and the advertiser allow.',
        }}
      />
      <CampaignPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(campaign) => {
          setPicking(false);
          setEditing(campaign);
        }}
      />
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{editing?.name ?? 'Placement'}</DialogTitle>
            <DialogDescription>
              Where this campaign may show and how much, on top of the automatic auction.
            </DialogDescription>
          </DialogHeader>
          {editing ? (
            <PlacementEditor campaignId={editing.id} onDone={() => setEditing(null)} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "Add rule": search the campaigns (Adspherio campaigns only; Meta and Google have no rules). */
function CampaignPicker({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (campaign: { id: string; name: string }) => void;
}) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const query = { page: 1, limit: 20, ...(q ? { q } : {}) };
  const campaigns = useQuery({
    queryKey: [...adminCampaignKeys.all, 'placement-picker', query],
    queryFn: () => apiList<AdminCampaignItem>('/admin/campaigns', { query }),
    enabled: open,
  });
  const items = (campaigns.data?.items ?? []).filter(
    (campaign) => !campaign.social && (campaign.channel ?? 'adspherio') === 'adspherio',
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setText('');
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add rule</DialogTitle>
          <DialogDescription>Choose the campaign the rule is for.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="placement-campaign-search">Search campaigns</Label>
          <Input
            id="placement-campaign-search"
            type="search"
            value={text}
            placeholder="Campaign name"
            autoComplete="off"
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <div className="min-h-40">
          {campaigns.error ? (
            <Alert tone="error">{errorMessage(campaigns.error)}</Alert>
          ) : !campaigns.data ? (
            <div className="space-y-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : items.length ? (
            <ul className="max-h-80 divide-y overflow-y-auto rounded-control border">
              {items.map((campaign) => (
                <li key={campaign.id}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                    onClick={() => {
                      setText('');
                      onPick({ id: campaign.id, name: campaign.name });
                    }}
                  >
                    <span>
                      <span className="block font-medium text-brand-navy">{campaign.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {campaign.advertiser.businessName ?? campaign.advertiser.name}
                      </span>
                    </span>
                    <StatusBadge status={campaign.status} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">No campaigns found</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
