/**
 * Admin "Social channels" page (M15, plan 17 S2, S4, S9): the two switches, the service fee, and
 * per channel the connection to Adspherio's own Meta and Google manager accounts with its health.
 * The OAuth flow starts here and comes back to the callback page below. Tokens never reach the
 * browser: the API keeps them encrypted.
 */
import type {
  SettingsGroup,
  SocialChannel,
  SocialConnectionInfo,
  SocialStatus,
} from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Alert, PageSpinner, Skeleton, Spinner } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';
import {
  CONNECTION_STATUS_LABELS,
  bpsFromPercentText,
  expiresSoon,
  feePercentText,
  redirectTo,
  socialKeys,
  useAdminSocialStatus,
} from '@/lib/social';

const CHANNEL_NAMES: Record<SocialChannel, string> = {
  meta: 'Instagram and Facebook (Meta)',
  google: 'Google Ads',
};

// ---------------------------------------------------------------------------------------------
// Switches and fee (S2, S9)
// ---------------------------------------------------------------------------------------------

function SwitchForm({ group, status }: { group: SettingsGroup<'business'>; status: SocialStatus }) {
  const client = useQueryClient();
  const owner = useCurrentUser().isSuperAdmin;
  const [enabled, setEnabled] = useState(group.values.socialAdsEnabled);
  const [fee, setFee] = useState(String(group.values.socialServiceFeeBps / 100));
  const [note, setNote] = useState('');
  const [feeError, setFeeError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  // Plan 17 security fixes L1: switching social ads on or off needs a reason (kept in the audit log).
  const switching = enabled !== group.values.socialAdsEnabled;
  const save = useMutation({
    mutationFn: (values: { socialAdsEnabled: boolean; socialServiceFeeBps: number }) =>
      apiRequest<SettingsGroup>('/admin/settings/business', {
        method: 'PUT',
        body: {
          version: group.version,
          values: { ...group.values, ...values },
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      }),
    meta: { silent: true },
    onSuccess: () => {
      toast.success('Saved. Advertisers see the change within a minute.');
      void client.invalidateQueries({ queryKey: ['admin', 'settings'] });
      void client.invalidateQueries({ queryKey: socialKeys.admin });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        toast.error('Someone else saved the settings meanwhile. The latest values are shown now.');
        void client.invalidateQueries({ queryKey: ['admin', 'settings'] });
        return;
      }
      const feeDetail =
        error instanceof ApiError
          ? error.details.find((detail) => detail.path.endsWith('socialServiceFeeBps'))
          : undefined;
      if (feeDetail) setFeeError(feeDetail.message);
      toast.error(errorMessage(error));
    },
  });

  function submit() {
    const bps = bpsFromPercentText(fee);
    if (bps === null) {
      setFeeError('Enter a share from 0 to 100, for example 15 or 12.5');
      return;
    }
    setFeeError(null);
    if (switching && !note.trim()) {
      setNoteError('Write why you are switching social ads on or off');
      return;
    }
    setNoteError(null);
    save.mutate({ socialAdsEnabled: enabled, socialServiceFeeBps: bps });
  }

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
          <p className="text-sm font-medium">Server switch (SOCIAL_ADS_ENABLED)</p>
          <p className="text-xs text-muted-foreground">
            Set in the API’s environment by whoever deploys it; it cannot change here. Off: no
            social routes or jobs, and this page shows the set-up only.
          </p>
        </div>
        <Badge variant={status.envEnabled ? 'success' : 'outline'}>
          {status.envEnabled ? 'On' : 'Off'}
        </Badge>
      </div>

      <div className="flex items-start justify-between gap-4 rounded-control border p-3">
        <div className="space-y-0.5">
          <Label htmlFor="social-enabled">Instagram, Facebook and Google ads for advertisers</Label>
          <p id="social-enabled-hint" className="text-xs text-muted-foreground">
            Works only while the server switch is on too. Off: advertisers see nothing social and
            the social jobs do not run. Campaigns already made stay.
            {owner ? '' : ' Only the super admin can switch this.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium" aria-hidden>
            {enabled ? 'On' : 'Off'}
          </span>
          <Switch
            id="social-enabled"
            aria-describedby="social-enabled-hint"
            checked={enabled}
            onCheckedChange={setEnabled}
            disabled={!owner}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="social-fee">Service fee (%)</Label>
          <Input
            id="social-fee"
            inputMode="decimal"
            value={fee}
            onChange={(event) => setFee(event.target.value)}
            aria-invalid={feeError ? true : undefined}
            aria-describedby={feeError ? 'social-fee-hint social-fee-error' : 'social-fee-hint'}
          />
          <p id="social-fee-hint" className="text-xs text-muted-foreground">
            Charged from the wallet with the channel’s spend. A campaign keeps the fee it was
            launched with. Now {feePercentText(group.values.socialServiceFeeBps)}.
          </p>
          {feeError ? (
            <p id="social-fee-error" className="text-sm text-destructive">
              {feeError}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="social-note">
            {switching ? 'Reason' : 'Note'}{' '}
            <span className="font-normal text-muted-foreground">
              {switching ? '(needed to switch)' : '(optional)'}
            </span>
          </Label>
          <Input
            id="social-note"
            value={note}
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Why are you changing this?"
            aria-invalid={noteError ? true : undefined}
            aria-describedby={noteError ? 'social-note-error' : undefined}
          />
          {noteError ? (
            <p id="social-note-error" className="text-sm text-destructive">
              {noteError}
            </p>
          ) : null}
        </div>
      </div>
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>
    </form>
  );
}

function SwitchesCard({ status }: { status: SocialStatus }) {
  const settings = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => apiRequest<SettingsGroup[]>('/admin/settings'),
  });
  const business = settings.data?.find((group) => group.key === 'business') as
    SettingsGroup<'business'> | undefined;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Switches and fee</CardTitle>
        <CardDescription>
          Both switches must be on for advertisers to see Instagram, Facebook and Google.{' '}
          {status.active
            ? 'Both are on: advertisers can make these campaigns now.'
            : 'They are not both on: advertisers see nothing social now.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="min-h-72">
        {business ? (
          <SwitchForm key={business.version} group={business} status={status} />
        ) : settings.isError ? (
          <Alert tone="error" title={errorMessage(settings.error)} />
        ) : (
          <Skeleton className="h-64" />
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Connections and health (S4)
// ---------------------------------------------------------------------------------------------

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b py-2 last:border-b-0 sm:grid-cols-[180px_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

const when = (iso: string | null, none = 'Not yet') => (iso ? formatDateTime(iso) : none);

function ConnectionCard({ connection }: { connection: SocialConnectionInfo }) {
  const client = useQueryClient();
  const owner = useCurrentUser().isSuperAdmin;
  const [disconnecting, setDisconnecting] = useState(false);
  const name = CHANNEL_NAMES[connection.channel];
  const state = CONNECTION_STATUS_LABELS[connection.status];
  const connected = connection.status !== 'not_connected';
  const health = connection.health;
  const refreshList = () => client.invalidateQueries({ queryKey: socialKeys.admin });

  const start = useMutation({
    mutationFn: () =>
      apiRequest<{ authorizeUrl: string }>(
        `/admin/social/connections/${connection.channel}/start`,
        { method: 'POST' },
      ),
    onSuccess: ({ authorizeUrl }) => redirectTo.go(authorizeUrl),
  });
  const renew = useMutation({
    mutationFn: () =>
      apiRequest<{ outcome: string; connections: SocialConnectionInfo[] }>(
        `/admin/social/connections/${connection.channel}/refresh`,
        { method: 'POST' },
      ),
    onSuccess: ({ outcome, connections }) => {
      client.setQueryData(socialKeys.connections, connections);
      if (outcome === 'refreshed') toast.success('Token renewed');
      else if (outcome === 'failed')
        toast.error('The token could not be renewed. Connect the account again.');
      else toast.info('Nothing to renew: the account is not connected.');
    },
  });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="space-y-1.5">
          <CardTitle>{name}</CardTitle>
          <CardDescription>
            {connection.managerAccount
              ? `${connection.managerAccount.name} · ${connection.managerAccount.id}`
              : 'No manager account connected'}
          </CardDescription>
        </div>
        <Badge variant={state.tone}>{state.label}</Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        {connection.status === 'expired' || connection.status === 'error' ? (
          <Alert tone="error" title="Connect again">
            Adspherio cannot reach {name} with the saved sign-in. Campaigns there cannot be changed
            or charged until an admin connects again.
          </Alert>
        ) : null}
        {connection.status === 'connected' && expiresSoon(connection) ? (
          <Alert tone="warning" title="The sign-in runs out soon">
            Renew the token, or connect again, before {formatDateTime(connection.tokenExpiresAt)}.
          </Alert>
        ) : null}
        <dl>
          <Row label="Connected">
            {connection.connectedAt
              ? `${formatDateTime(connection.connectedAt)}${connection.connectedBy ? ` by ${connection.connectedBy.name}` : ''}`
              : 'Never'}
          </Row>
          <Row label="Token expires">
            {connection.tokenExpiresAt
              ? formatDateTime(connection.tokenExpiresAt)
              : connected
                ? 'Does not expire (renewed automatically)'
                : '—'}
          </Row>
          <Row label="Last renewed">{when(health.lastRefreshAt)}</Row>
          <Row label="Last error">
            {health.lastError ? (
              <>
                <span className="font-mono text-xs">{health.lastError}</span>
                <span className="block text-xs text-muted-foreground">
                  {when(health.lastErrorAt)} · {health.errorsLast24h} in the last 24 hours
                </span>
              </>
            ) : (
              'None'
            )}
          </Row>
          <Row label="Rate limit use">
            {health.rateLimit.usagePercent === null
              ? 'Not reported'
              : `${health.rateLimit.usagePercent.toString()}%`}
            <span className="block text-xs text-muted-foreground">
              Limited {health.rateLimit.hitsLast24h} times in the last 24 hours
              {health.rateLimit.lastLimitedAt
                ? `, last ${formatDateTime(health.rateLimit.lastLimitedAt)}`
                : ''}
            </span>
          </Row>
          <Row label="Last status sync">{when(health.lastSyncAt)}</Row>
          <Row label="Last spend pull">{when(health.lastSpendPullAt)}</Row>
          <Row label="Advertiser ad accounts">{connection.childAccounts}</Row>
        </dl>
        {owner ? (
          <div className="flex flex-wrap gap-2">
            <Button disabled={start.isPending} onClick={() => start.mutate()}>
              {start.isPending ? 'Opening…' : connected ? 'Connect again' : 'Connect'}
            </Button>
            {connected ? (
              <>
                <Button variant="outline" disabled={renew.isPending} onClick={() => renew.mutate()}>
                  {renew.isPending ? 'Renewing…' : 'Renew token'}
                </Button>
                <Button variant="ghost" onClick={() => setDisconnecting(true)}>
                  Disconnect
                </Button>
              </>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Only the super admin can connect, renew or disconnect a channel.
          </p>
        )}
      </CardContent>
      <ConfirmDialog
        open={disconnecting}
        onOpenChange={setDisconnecting}
        title={`Disconnect ${name}?`}
        description={`The saved sign-in is deleted. Adspherio cannot send changes to ${name} or read its spend until an admin connects again.`}
        confirmLabel="Disconnect"
        destructive
        onConfirm={() =>
          apiRequest(`/admin/social/connections/${connection.channel}`, { method: 'DELETE' })
            .then(async () => {
              await refreshList();
              toast.success(`${name} disconnected`);
            })
            .catch((error: unknown) => {
              toast.error(errorMessage(error));
              throw error;
            })
        }
      />
    </Card>
  );
}

function Connections() {
  const list = useQuery({
    queryKey: socialKeys.connections,
    queryFn: () => apiRequest<SocialConnectionInfo[]>('/admin/social/connections'),
    meta: { silent: true },
  });
  if (list.isError) return <Alert tone="error" title={errorMessage(list.error)} />;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {list.data
        ? list.data.map((connection) => (
            <ConnectionCard key={connection.channel} connection={connection} />
          ))
        : [0, 1].map((key) => <Skeleton key={key} className="h-[28rem]" />)}
    </div>
  );
}

/** Instagram, Facebook and Google set-up for admins (plan 17 S2, S4). */
export function AdminSocialPage() {
  const status = useAdminSocialStatus();
  return (
    <>
      <PageHeader
        title="Social channels"
        description="Instagram, Facebook and Google ads run through Adspherio’s own Meta and Google accounts. Advertisers pay from their wallet, plus the service fee."
      />
      {status.isPending ? (
        <PageSpinner />
      ) : !status.data ? (
        <Alert tone="error" title={errorMessage(status.error)} />
      ) : (
        <div className="space-y-4">
          <Alert
            tone={status.data.providerMode === 'live' ? 'info' : 'warning'}
            title={
              status.data.providerMode === 'live'
                ? 'Live mode: real Meta and Google accounts'
                : 'Test mode: a pretend channel'
            }
          >
            {status.data.providerMode === 'live'
              ? 'Campaigns are created in the real accounts and spend real money.'
              : 'Nothing goes to Meta or Google, and no money is spent there.'}{' '}
            Live mode needs the owner’s approved accounts: a Meta app with Marketing API access
            approved by Meta, a Google Ads manager account with API access, and the server set to
            live mode.
          </Alert>
          <SwitchesCard status={status.data} />
          {status.data.envEnabled ? (
            <Connections />
          ) : (
            <Alert tone="info" title="Connections open once the server switch is on">
              Turn on SOCIAL_ADS_ENABLED in the API’s environment to connect Meta and Google here.
            </Alert>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// OAuth callback (S4): the channel sends the admin back here with a one-time code
// ---------------------------------------------------------------------------------------------

const isChannel = (value: string | undefined): value is SocialChannel =>
  value === 'meta' || value === 'google';

export function AdminSocialCallbackPage() {
  const { channel } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const code = params.get('code');
  const state = params.get('state');
  const cancelled = params.get('error') !== null;
  const ready = isChannel(channel) && Boolean(code) && Boolean(state) && !cancelled;
  // The state can be used once: never send it twice (React runs effects twice in development).
  const sent = useRef(false);
  const finish = useMutation({
    mutationFn: (body: { code: string; state: string }) =>
      apiRequest<SocialConnectionInfo>(`/admin/social/connections/${channel ?? ''}/callback`, {
        method: 'POST',
        body,
      }),
    meta: { silent: true },
    onSuccess: async (info) => {
      toast.success(`${CHANNEL_NAMES[info.channel]} connected`);
      await client.invalidateQueries({ queryKey: socialKeys.admin });
      void navigate('/admin/social', { replace: true });
    },
  });
  const { mutate } = finish;
  useEffect(() => {
    if (!ready || sent.current || !code || !state) return;
    sent.current = true;
    mutate({ code, state });
  }, [ready, code, state, mutate]);

  const back = (
    <Button asChild variant="outline">
      <Link to="/admin/social">Back to social channels</Link>
    </Button>
  );
  if (!ready || finish.isError)
    return (
      <>
        <PageHeader title="Connecting a channel" />
        <div className="space-y-4">
          <Alert tone="error" title="The connection did not finish">
            {finish.isError
              ? errorMessage(finish.error)
              : cancelled
                ? 'The sign-in was cancelled. Start again from Social channels.'
                : 'This link is not complete. Start again from Social channels.'}
          </Alert>
          {back}
        </div>
      </>
    );
  return (
    <>
      <PageHeader title="Connecting a channel" />
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <Spinner label="Finishing the connection" />
        Finishing the connection…
      </div>
    </>
  );
}
