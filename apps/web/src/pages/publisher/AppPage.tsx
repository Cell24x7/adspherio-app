import {
  APP_PLATFORM_LABELS,
  CHILDREN_CATEGORY,
  SDK_VERSIONS,
  SITE_REJECTION_REASON_LABELS,
  updateAppRequestSchema,
  type AppInfo,
  type AppKeyInfo,
  type AppSdkVersions,
  type SiteInfo,
  type VerificationResult,
} from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AppIcon, PlatformBadge } from '@/components/ui/app-icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CodeBlock, useCopy } from '@/components/ui/code-block';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, PageSpinner, Skeleton } from '@/components/ui/feedback';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  SubmitButton,
  useZodForm,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors, errorMessage } from '@/lib/api/errors';
import {
  APP_ADS_TXT_STATUS,
  SDK_WARNING,
  STORE_STATUS,
  appKeys,
  genreLabel,
  worstSdkWarning,
} from '@/lib/apps';
import { formatDate, formatDateTime } from '@/lib/format';
import { LANGUAGE_OPTIONS, categoryName, useCategories, useSiteUpdate } from '@/lib/sites';
import { cn } from '@/lib/utils';

import { AdUnits, BrandSafety, Row, SiteInterests } from './SitePage';

const TABS = ['overview', 'ownership', 'sdk', 'units', 'safety'] as const;
type Tab = (typeof TABS)[number];

/** APP-01 (plan 15 P2–P13, R4, R9, R20): one app. */
export function AppPage() {
  const { appId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const app = useQuery({
    queryKey: appKeys.one(appId),
    queryFn: () => apiRequest<AppInfo>(`/publisher/apps/${appId}`),
  });
  if (!app.data) return <PageSpinner />;
  return <AppView data={app.data} params={params} setParams={setParams} />;
}

function AppView({
  data,
  params,
  setParams,
}: {
  data: AppInfo;
  params: URLSearchParams;
  setParams: ReturnType<typeof useSearchParams>[1];
}) {
  // The first tab: app-ads.txt until the app is verified. Fixed once shown, so the page does not
  // jump to another tab when "Check now" verifies the app.
  const [firstTab] = useState<Tab>(
    data.status === 'pending_verification' ? 'ownership' : 'overview',
  );
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = requested && TABS.includes(requested) ? requested : firstTab;
  const setTab = (next: string) => {
    const search = new URLSearchParams(params);
    search.set('tab', next);
    setParams(search, { replace: true });
  };
  return (
    <>
      <PageHeader
        title={data.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AppIcon src={data.app.iconUrl} size={24} />
            {data.app.developerName ?? 'Developer not known'}
            <PlatformBadge platform={data.app.platform} />
            <StatusBadge status={data.status} />
          </span>
        }
      />
      <AppAlerts app={data} onTab={setTab} />
      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="ownership">app-ads.txt</TabsTrigger>
          <TabsTrigger value="sdk">SDK and keys</TabsTrigger>
          <TabsTrigger value="units">Ad units</TabsTrigger>
          <TabsTrigger value="safety">Brand safety</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <Overview app={data} />
        </TabsContent>
        <TabsContent value="ownership">
          <AppAdsTxt app={data} onTab={setTab} />
        </TabsContent>
        <TabsContent value="sdk" className="space-y-4">
          <AppKeys app={data} />
          <SdkVersions app={data} />
        </TabsContent>
        <TabsContent value="units">
          <AdUnits site={data} />
        </TabsContent>
        <TabsContent value="safety">
          <BrandSafety site={data} />
        </TabsContent>
      </Tabs>
    </>
  );
}

/** Puts a saved app (with its keys) into the cache. */
function useAppUpdate(appId: string) {
  const client = useQueryClient();
  return async (app: AppInfo) => {
    client.setQueryData(appKeys.one(appId), app);
    await client.invalidateQueries({ queryKey: appKeys.all, exact: true });
  };
}

const linkButton = 'font-medium text-brand-blue underline';

function AppAlerts({ app, onTab }: { app: AppInfo; onTab: (tab: string) => void }) {
  const update = useSiteUpdate(app);
  const [busy, setBusy] = useState(false);
  const alerts: ReactNode[] = [];
  if (app.status === 'pending_verification')
    alerts.push(
      <Alert key="verify" tone="warning" title="Prove this app is yours">
        Add our line to app-ads.txt on your developer website, then press Check now.{' '}
        <button type="button" className={linkButton} onClick={() => onTab('ownership')}>
          Show me how
        </button>
      </Alert>,
    );
  if (app.status === 'pending_approval')
    alerts.push(
      <Alert key="review" tone="info" title="Our team is reviewing your app">
        This usually takes up to 2 working days. You can create ad units and add the SDK now; real
        ads start once it is approved.
      </Alert>,
    );
  if (app.status === 'rejected' && app.rejection)
    alerts.push(
      <Alert key="rejected" tone="error" title={SITE_REJECTION_REASON_LABELS[app.rejection.reason]}>
        {app.rejection.note ? <p className="mb-2">{app.rejection.note}</p> : null}
        <p className="mb-2">Fix the problem, then ask us to look again.</p>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            apiRequest<SiteInfo>(`/publisher/sites/${app.id}/request-review`, { method: 'POST' })
              .then(async (next) => {
                await update(next);
                toast.success('Sent for review again');
              })
              .catch((error: unknown) => toast.error(errorMessage(error)))
              .finally(() => setBusy(false));
          }}
        >
          Request review
        </Button>
      </Alert>,
    );
  if (app.status === 'blocked')
    alerts.push(
      <Alert key="blocked" tone="error" title="This app is blocked">
        No ads show in it. Contact support if you think this is a mistake.
      </Alert>,
    );
  if (app.app.storeStatus === 'not_found')
    alerts.push(
      <Alert key="gone" tone="warning" title="We could not find this app in the store">
        If it was removed or made private, put it back and press Refresh on the Overview tab.
      </Alert>,
    );
  if (app.verification.failingSince)
    alerts.push(
      <Alert key="lost" tone="warning" title="Our app-ads.txt line was missing in the weekly check">
        Since {formatDate(app.verification.failingSince)}. Put the line back, then press Check now.{' '}
        <button type="button" className={linkButton} onClick={() => onTab('ownership')}>
          Open app-ads.txt
        </button>
      </Alert>,
    );
  return alerts.length ? <div className="mb-4 space-y-3">{alerts}</div> : null;
}

const storeName = (platform: AppInfo['app']['platform']) =>
  platform === 'android' ? 'Google Play' : 'the App Store';

function Overview({ app }: { app: AppInfo }) {
  const categories = useCategories();
  const [editing, setEditing] = useState(false);
  const language = LANGUAGE_OPTIONS.find((option) => option.value === app.language)?.label;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <StoreCard app={app} />
      <LocationCard app={app} />
      <Card className="lg:col-span-2">
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle>Details</CardTitle>
          {app.status !== 'blocked' ? (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          <Row label="Main topic">{categoryName(categories.data, app.primaryCategory)}</Row>
          <Row label="Second topic">{categoryName(categories.data, app.secondaryCategory)}</Row>
          <Row label="Language">{language ?? app.language}</Row>
          <Row label="Monthly active users">
            {app.monthlyVisitors === null ? '—' : app.monthlyVisitors.toLocaleString('en-IN')}
          </Row>
          <Row label="Added">{formatDate(app.createdAt)}</Row>
          <Row label="Approved">{formatDate(app.approvedAt)}</Row>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Ad views</CardTitle>
          <CardDescription>From the last ad shown in this app.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            {app.lastImpressionAt
              ? `Last ad view: ${formatDateTime(app.lastImpressionAt)}`
              : 'No ad views yet. Add the SDK from the Ad units tab.'}
          </p>
          <p>
            {app.adUnitCount} ad unit{app.adUnitCount === 1 ? '' : 's'}
          </p>
        </CardContent>
      </Card>
      <SiteInterests site={app} />
      <EditAppDialog app={app} open={editing} onOpenChange={setEditing} />
    </div>
  );
}

/** The store listing (P2, P5, P13) and "Refresh". */
function StoreCard({ app }: { app: AppInfo }) {
  const update = useAppUpdate(app.id);
  const [busy, setBusy] = useState(false);
  const store = app.app;
  const status = STORE_STATUS[store.storeStatus];
  const android = store.platform === 'android';
  const refresh = async () => {
    setBusy(true);
    try {
      const next = await apiRequest<AppInfo>(`/publisher/apps/${app.id}/refresh-store`, {
        method: 'POST',
      });
      await update(next);
      toast.success(
        next.app.storeStatus === 'live'
          ? 'Store details updated'
          : STORE_STATUS[next.app.storeStatus].label,
      );
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="lg:col-span-2">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Store listing</CardTitle>
          <CardDescription>
            From {storeName(store.platform)}. To change the name, icon or website, change them in
            the store, then press Refresh.
          </CardDescription>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || app.status === 'blocked'}
          onClick={() => void refresh()}
        >
          <RefreshCw className={cn(busy && 'animate-spin')} /> {busy ? 'Refreshing…' : 'Refresh'}
        </Button>
      </CardHeader>
      <CardContent>
        <div className="mb-3 flex items-center gap-3">
          <AppIcon src={store.iconUrl} size={56} />
          <div className="min-w-0">
            <p className="font-medium text-brand-navy">{app.name}</p>
            <p className="text-sm text-muted-foreground">{store.developerName ?? '—'}</p>
          </div>
        </div>
        <Row label="Store">
          <a href={store.storeUrl} target="_blank" rel="noreferrer" className={linkButton}>
            Open in {android ? 'Google Play' : 'the App Store'}{' '}
            <ExternalLink aria-hidden="true" className="inline size-3" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </Row>
        <Row label="Store status">
          <Badge variant={status.tone}>{status.label}</Badge>
        </Row>
        <Row label={android ? 'Package name' : 'App Store id'}>
          <code className="break-all">{store.storeId}</code>
        </Row>
        {android ? null : (
          <Row label="Bundle id">
            <code className="break-all">{store.bundleId ?? 'Not read yet'}</code>
          </Row>
        )}
        <Row label="Genre">{genreLabel(store.storeGenre) ?? '—'}</Row>
        <Row label="Developer website">
          {store.developerUrl ? (
            <a href={store.developerUrl} target="_blank" rel="noreferrer" className={linkButton}>
              {store.developerUrl}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : (
            'None in the store'
          )}
        </Row>
        <Row label="app-ads.txt checked at">{app.domain || 'Not known yet'}</Row>
        <Row label="Last read">{formatDateTime(store.lastLookupAt)}</Row>
      </CardContent>
    </Card>
  );
}

const LOCATION_CONSENT =
  'Turn this on only if your app asks people for location permission, and your privacy policy and store data forms say you share approximate location with Adspherio for ads.';

/** Device location for targeting (R9, F11), with the consent note. */
function LocationCard({ app }: { app: AppInfo }) {
  const update = useAppUpdate(app.id);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const on = app.app.shareLocation;
  const save = async (shareLocation: boolean) => {
    setBusy(true);
    try {
      await update(
        await apiRequest<AppInfo>(`/publisher/apps/${app.id}`, {
          method: 'PATCH',
          body: { shareLocation },
        }),
      );
      toast.success(shareLocation ? 'Location sharing is on' : 'Location sharing is off');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MapPin aria-hidden="true" className="size-5 text-brand-blue" /> Location
        </CardTitle>
        <CardDescription>Ads that fit the area earn more. Off by default.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="app-share-location">Use the phone’s location for ads</Label>
          <Switch
            id="app-share-location"
            checked={on}
            disabled={busy || app.status === 'blocked'}
            aria-describedby="app-share-location-hint app-share-location-consent"
            onCheckedChange={(next) => {
              if (next) setConfirming(true);
              else void save(false);
            }}
          />
        </div>
        <p className="text-sm text-brand-navy">{on ? 'On' : 'Off'}</p>
        <p id="app-share-location-hint" className="text-xs text-muted-foreground">
          The SDK sends the location, rounded to about 1 km, only when your app already has location
          permission. It never asks for permission itself. We keep only the pincode.
        </p>
        <p id="app-share-location-consent" className="text-xs text-muted-foreground">
          {LOCATION_CONSENT}
        </p>
      </CardContent>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Share location for ads?"
        description={LOCATION_CONSENT}
        confirmLabel="I have consent: turn on"
        onConfirm={() => save(true)}
      />
    </Card>
  );
}

function EditAppDialog({
  app,
  open,
  onOpenChange,
}: {
  app: AppInfo;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const update = useAppUpdate(app.id);
  const categories = useCategories();
  const unread = app.app.storeStatus === 'unknown';
  const options = (categories.data ?? [])
    .filter((category) => !category.sensitive && category.slug !== CHILDREN_CATEGORY)
    .map((category) => ({ value: category.slug, label: category.name }));
  const form = useZodForm(updateAppRequestSchema, {
    values: {
      ...(unread ? { name: app.name } : {}),
      primaryCategory: app.primaryCategory,
      secondaryCategory: app.secondaryCategory,
      language: app.language,
      monthlyVisitors: app.monthlyVisitors,
      description: app.description,
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit app details</DialogTitle>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              await update(
                await apiRequest<AppInfo>(`/publisher/apps/${app.id}`, {
                  method: 'PATCH',
                  body: values,
                }),
              );
              toast.success('Saved');
              onOpenChange(false);
            } catch (error) {
              if (
                !applyFieldErrors(error, form.setError, [
                  'name',
                  'primaryCategory',
                  'secondaryCategory',
                  'monthlyVisitors',
                ])
              )
                throw error;
            }
          }}
        >
          {unread ? (
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>App name</FormLabel>
                  <FormControl>
                    <Input {...field} value={field.value ?? ''} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="primaryCategory"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Main topic</FormLabel>
                  <FormControl>
                    <Combobox
                      options={options}
                      value={field.value ?? undefined}
                      onChange={(value) => field.onChange(value ?? app.primaryCategory)}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="secondaryCategory"
              render={({ field }) => (
                <FormItem>
                  <FormLabel optional>Second topic</FormLabel>
                  <FormControl>
                    <Combobox
                      options={options}
                      value={field.value ?? undefined}
                      onChange={(value) => field.onChange(value ?? null)}
                      placeholder="None"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="language"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Language</FormLabel>
                  <FormControl>
                    <Combobox
                      options={LANGUAGE_OPTIONS}
                      value={field.value ?? undefined}
                      onChange={(value) => field.onChange(value ?? app.language)}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="monthlyVisitors"
              render={({ field }) => (
                <FormItem>
                  <FormLabel optional>Monthly active users</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      min={0}
                      value={field.value ?? ''}
                      onBlur={field.onBlur}
                      onChange={(event) =>
                        field.onChange(
                          event.target.value === '' ? null : Number(event.target.value),
                        )
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="description"
            render={({ field }) => (
              <FormItem>
                <FormLabel optional>About the app</FormLabel>
                <FormControl>
                  <Textarea
                    {...field}
                    value={field.value ?? ''}
                    onChange={(event) => field.onChange(event.target.value || null)}
                    maxLength={1000}
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <SubmitButton>Save</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** Ownership (P7): our line in app-ads.txt on the developer domain from the store. */
function AppAdsTxt({ app, onTab }: { app: AppInfo; onTab: (tab: string) => void }) {
  const update = useSiteUpdate(app);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerificationResult | null>(null);
  const status = APP_ADS_TXT_STATUS[app.adsTxt.status];
  const verified = Boolean(app.verification.verifiedAt);
  const check = async () => {
    setBusy(true);
    setResult(null);
    try {
      const next = await apiRequest<VerificationResult>(`/publisher/apps/${app.id}/verify`, {
        method: 'POST',
      });
      setResult(next);
      await update(next.site);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <ShieldCheck aria-hidden="true" className="size-5 text-brand-blue" /> app-ads.txt{' '}
          <Badge variant={status.tone}>{status.label}</Badge>
        </CardTitle>
        <CardDescription>
          {verified
            ? `Verified on ${formatDate(app.verification.verifiedAt)}. Keep the line in place: we check it every week.`
            : 'Prove the app is yours: add our line to app-ads.txt on the developer website listed in the store. It also tells advertisers we may sell ads in your app.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {app.domain ? (
          <>
            <div className="space-y-1.5">
              <p className="font-medium text-brand-navy">1. Copy this line</p>
              <CodeBlock
                label="app-ads.txt line"
                code={app.adsTxt.line}
                copyLabel="Copy the app-ads.txt line"
              />
            </div>
            <div className="space-y-1.5">
              <p className="font-medium text-brand-navy">2. Add it to this file</p>
              <CodeBlock
                label="File address"
                code={`https://${app.domain}/app-ads.txt`}
                copyLabel="Copy the file address"
              />
              <p className="text-xs text-muted-foreground">
                This is the website in your store listing. Create the file if you have none: plain
                text, at the top level of the website, one line per ad network. If the address is a
                subdomain, the file can also be on the main domain.
              </p>
            </div>
          </>
        ) : (
          <Alert tone="warning" title="Your store listing has no developer website">
            We look for app-ads.txt only on the website listed in the store, so no one else can
            claim your app. Add your website to the listing, then press Refresh on the{' '}
            <button type="button" className={linkButton} onClick={() => onTab('overview')}>
              Overview tab
            </button>
            . If you cannot, contact support.
          </Alert>
        )}
        <div aria-live="polite">
          {result ? (
            <Alert
              tone={result.ok ? 'success' : 'error'}
              title={result.ok ? 'Line found' : 'Not found yet'}
            >
              {result.ok && result.site.status === 'pending_approval'
                ? 'Thank you. Our team now reviews your app, usually within 2 working days.'
                : result.message}
            </Alert>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={busy || app.status === 'blocked' || !app.domain}
            onClick={() => void check()}
          >
            <RefreshCw className={cn(busy && 'animate-spin')} />
            {busy ? 'Checking…' : 'Check now'}
          </Button>
          {app.verification.lastCheckedAt ? (
            <span className="text-xs text-muted-foreground">
              Last checked {formatDateTime(app.verification.lastCheckedAt)}
            </span>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

/** The app id and keys (R4): show, copy, make a new key, revoke the old one. */
function AppKeys({ app }: { app: AppInfo }) {
  const update = useAppUpdate(app.id);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<AppKeyInfo | null>(null);
  const keys = app.keys;
  const full = keys.length >= 2;
  const create = async () => {
    setBusy(true);
    try {
      await update(await apiRequest<AppInfo>(`/publisher/apps/${app.id}/keys`, { method: 'POST' }));
      toast.success('New key made. Put it in your next app update.');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound aria-hidden="true" className="size-5 text-brand-blue" /> App id and key
        </CardTitle>
        <CardDescription>
          The SDK starts with both: <code>Adspherio.initialize</code> in the code of each ad unit.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <CodeBlock label="App id" code={app.publicId} copyLabel="Copy the app id" />
        <ul className="space-y-2" aria-label="App keys">
          {keys.map((key, index) => (
            <KeyRow
              key={key.id}
              appKey={key}
              newest={index === keys.length - 1 && keys.length > 1}
              canRevoke={keys.length > 1}
              onRevoke={() => setRevoking(key)}
            />
          ))}
        </ul>
        <div className="space-y-1.5">
          <Button
            variant="outline"
            disabled={busy || full || app.status === 'blocked'}
            aria-describedby="app-new-key-hint"
            onClick={() => void create()}
          >
            <Plus /> {busy ? 'Making…' : 'Make a new key'}
          </Button>
          <p id="app-new-key-hint" className="text-xs text-muted-foreground">
            {full
              ? 'An app has at most 2 keys. Revoke the old one first.'
              : 'The old key keeps working until you revoke it, because the app versions people have carry it.'}
          </p>
        </div>
        <Alert tone="info" title="Is the key a secret?">
          Not fully. The key goes inside your app, and anyone who unpacks the app can read it. It
          stops others from copying your app id into fake traffic; our fraud checks do the rest. If
          you think it is misused, make a new key, release an update with it, and revoke the old key
          once most people have updated.
        </Alert>
      </CardContent>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title="Revoke this key?"
        description={`App versions with the key made on ${formatDate(revoking?.createdAt)} get no ads from now on. Revoke it only when most people have the update with the new key.`}
        confirmLabel="Revoke key"
        destructive
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await update(
              await apiRequest<AppInfo>(`/publisher/apps/${app.id}/keys/${revoking.id}`, {
                method: 'DELETE',
              }),
            );
            toast.success('Key revoked');
          } catch (error) {
            // The dialog stays open, so the publisher can try again or cancel.
            toast.error(errorMessage(error));
            throw error;
          }
        }}
      />
    </Card>
  );
}

function KeyRow({
  appKey,
  newest,
  canRevoke,
  onRevoke,
}: {
  appKey: AppKeyInfo;
  newest: boolean;
  canRevoke: boolean;
  onRevoke: () => void;
}) {
  const [shown, setShown] = useState(false);
  const { copied, copy } = useCopy();
  const made = formatDate(appKey.createdAt);
  const labelId = `app-key-${appKey.id}`;
  return (
    <li className="space-y-2 rounded-control border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p id={labelId} className="text-sm font-medium text-brand-navy">
          Key made on {made}
          {newest ? <span className="ml-2 font-normal text-muted-foreground">(newest)</span> : null}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={shown}
            aria-label={`${shown ? 'Hide' : 'Show'} the key made on ${made}`}
            onClick={() => setShown(!shown)}
          >
            {shown ? <EyeOff /> : <Eye />} {shown ? 'Hide' : 'Show'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={copied ? 'Copied' : `Copy the key made on ${made}`}
            onClick={() => void copy(appKey.key)}
          >
            {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
          </Button>
          {canRevoke ? (
            <Button type="button" size="sm" variant="outline" onClick={onRevoke}>
              Revoke
            </Button>
          ) : null}
        </div>
      </div>
      <code
        aria-labelledby={labelId}
        className="block min-h-5 font-mono text-xs break-all text-brand-navy"
      >
        {shown ? appKey.key : '•'.repeat(24)}
      </code>
    </li>
  );
}

const WARNING_ICONS = { none: CheckCircle2, update: AlertTriangle, unsupported: XCircle } as const;

/** SDK versions seen in the last 7 days, with warnings for old ones (R20). */
function SdkVersions({ app }: { app: AppInfo }) {
  const versions = useQuery({
    queryKey: appKeys.sdkVersions(app.id),
    queryFn: () => apiRequest<AppSdkVersions>(`/publisher/apps/${app.id}/sdk-versions`),
  });
  const data = versions.data;
  const platform = app.app.platform;
  const latest = data?.latest ?? SDK_VERSIONS[platform].latest;
  const minSupported = data?.minSupported ?? SDK_VERSIONS[platform].minSupported;
  const worst = worstSdkWarning(data);
  const columns: Column<AppSdkVersions['versions'][number]>[] = [
    {
      key: 'version',
      header: 'SDK version',
      cell: (row) => <span className="font-mono">{row.version}</span>,
    },
    {
      key: 'requests',
      header: 'Ad requests',
      align: 'right',
      cell: (row) => row.requests.toLocaleString('en-IN'),
    },
    { key: 'lastSeen', header: 'Last seen', cell: (row) => formatDate(row.lastSeen) },
    {
      key: 'warning',
      header: 'Status',
      cell: (row) => {
        const Icon = WARNING_ICONS[row.warning];
        return (
          <Badge variant={SDK_WARNING[row.warning].tone}>
            <Icon aria-hidden="true" className="size-3" /> {SDK_WARNING[row.warning].label}
          </Badge>
        );
      },
    },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>SDK versions in use</CardTitle>
        <CardDescription>
          From ad requests in the last 7 days. The newest {APP_PLATFORM_LABELS[platform]} SDK is{' '}
          {latest}.
        </CardDescription>
      </CardHeader>
      <CardContent className="min-h-32 space-y-3">
        {!data ? (
          <Skeleton className="h-24" />
        ) : data.versions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No SDK traffic in the last 7 days. Versions show here after your app asks for its first
            ad.
          </p>
        ) : (
          <>
            {worst === 'unsupported' ? (
              <Alert tone="error" title="Some people use an SDK that is too old">
                Versions older than {minSupported} are no longer supported and miss important fixes.
                They still get ads for now. Release an app update with SDK {latest}.
              </Alert>
            ) : worst === 'update' ? (
              <Alert tone="warning" title="A newer SDK is out">
                Some people use an older SDK. Update to {latest} in your next release.
              </Alert>
            ) : null}
            <DataTable columns={columns} rows={data.versions} rowKey={(row) => row.version} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
