import {
  MAX_SITE_INTERESTS,
  SITE_REJECTION_REASON_LABELS,
  WEB_VERIFICATION_METHODS,
  updateSiteRequestSchema,
  type AdUnitInfo,
  type SiteInfo,
  type VerificationResult,
} from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Code2, LayoutTemplate, Pencil, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CodeBlock } from '@/components/ui/code-block';
import { Combobox, MultiSelect } from '@/components/ui/combobox';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, EmptyState, PageSpinner } from '@/components/ui/feedback';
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
import { Switch } from '@/components/ui/switch';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { applyFieldErrors, errorMessage } from '@/lib/api/errors';
import { formatDate, formatDateTime } from '@/lib/format';
import { INTEREST_OPTIONS, automaticInterestNames, interestNames } from '@/lib/interests';
import {
  LANGUAGE_OPTIONS,
  METHOD_LABELS,
  PLACEMENT_LABELS,
  canAddUnits,
  categoryName,
  siteKeys,
  siteNoun,
  tagHealth,
  unitTypeText,
  useCategories,
  useSiteUpdate,
} from '@/lib/sites';
import { APP_PLACEMENT_LABELS, appKeys } from '@/lib/apps';
import { cn } from '@/lib/utils';

import { AdUnitFormDialog, UnitCodeDialog } from './AdUnitDialogs';
import { AutoAdsPanel } from './AutoAdsPanel';

/** PUB-01..05: one website. */
export function SitePage() {
  const { siteId = '' } = useParams();
  const site = useQuery({
    queryKey: siteKeys.one(siteId),
    queryFn: () => apiRequest<SiteInfo>(`/publisher/sites/${siteId}`),
  });
  const [tab, setTab] = useState<string | null>(null);
  if (!site.data) return <PageSpinner />;
  const data = site.data;
  const current = tab ?? (data.status === 'pending_verification' ? 'verify' : 'overview');
  return (
    <>
      <PageHeader
        title={data.domain}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {data.name} <StatusBadge status={data.status} />
          </span>
        }
      />
      <SiteAlerts site={data} onVerify={() => setTab('verify')} />
      <Tabs value={current} onValueChange={setTab} className="space-y-4">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="verify">Verification and ads.txt</TabsTrigger>
          <TabsTrigger value="units">Ads</TabsTrigger>
          <TabsTrigger value="safety">Brand safety</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <Overview site={data} />
        </TabsContent>
        <TabsContent value="verify" className="space-y-4">
          <Verification site={data} />
          <AdsTxt site={data} />
        </TabsContent>
        <TabsContent value="units" className="space-y-4">
          {/* Auto ads (plan 19): one line, placed once; units made by hand before still work. */}
          <AutoAdsPanel site={data} />
          <AdUnits site={data} manualOnly />
        </TabsContent>
        <TabsContent value="safety">
          <BrandSafety site={data} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function SiteAlerts({ site, onVerify }: { site: SiteInfo; onVerify: () => void }) {
  const update = useSiteUpdate(site);
  const [busy, setBusy] = useState(false);
  const alerts: ReactNode[] = [];
  if (site.status === 'pending_verification')
    alerts.push(
      <Alert key="verify" tone="warning" title="Prove you own this website">
        Add a meta tag, a file or a DNS record, then press Verify now.{' '}
        <button type="button" className="font-medium text-brand-blue underline" onClick={onVerify}>
          Show me how
        </button>
      </Alert>,
    );
  if (site.status === 'pending_approval')
    alerts.push(
      <Alert key="review" tone="info" title="Our team is reviewing your website">
        This usually takes up to 2 working days. You can create ad units and add the code now; ads
        start once it is approved.
      </Alert>,
    );
  if (site.status === 'rejected' && site.rejection)
    alerts.push(
      <Alert
        key="rejected"
        tone="error"
        title={SITE_REJECTION_REASON_LABELS[site.rejection.reason]}
      >
        {site.rejection.note ? <p className="mb-2">{site.rejection.note}</p> : null}
        <p className="mb-2">Fix the problem, then ask us to look again.</p>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            apiRequest<SiteInfo>(`/publisher/sites/${site.id}/request-review`, { method: 'POST' })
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
  if (site.status === 'blocked')
    alerts.push(
      <Alert key="blocked" tone="error" title="This website is blocked">
        No ads show on it. Contact support if you think this is a mistake.
      </Alert>,
    );
  if (site.verification.failingSince)
    alerts.push(
      <Alert key="lost" tone="warning" title="We could not confirm ownership in the weekly check">
        Since {formatDate(site.verification.failingSince)}. Put the{' '}
        {site.verification.method ? METHOD_LABELS[site.verification.method].toLowerCase() : 'proof'}{' '}
        back, or verify again with another method.
      </Alert>,
    );
  return alerts.length ? <div className="mb-4 space-y-3">{alerts}</div> : null;
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b py-2 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right text-brand-navy">{children}</span>
    </div>
  );
}

function Overview({ site }: { site: SiteInfo }) {
  const categories = useCategories();
  const [editing, setEditing] = useState(false);
  const health = tagHealth(site.lastImpressionAt);
  const language = LANGUAGE_OPTIONS.find((option) => option.value === site.language)?.label;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle>Details</CardTitle>
          {site.status !== 'blocked' ? (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          <Row label="Website">{site.domain}</Row>
          <Row label="Name">{site.name}</Row>
          <Row label="Main topic">{categoryName(categories.data, site.primaryCategory)}</Row>
          <Row label="Second topic">{categoryName(categories.data, site.secondaryCategory)}</Row>
          <Row label="Language">{language ?? site.language}</Row>
          <Row label="Visitors a month">
            {site.monthlyVisitors === null ? '—' : site.monthlyVisitors.toLocaleString('en-IN')}
          </Row>
          <Row label="Added">{formatDate(site.createdAt)}</Row>
          <Row label="Approved">{formatDate(site.approvedAt)}</Row>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Tag health</CardTitle>
          <CardDescription>From the last ad view on this website.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Badge variant={health.tone}>{health.label}</Badge>
          <p className="text-muted-foreground">
            {site.lastImpressionAt
              ? `Last ad view: ${formatDateTime(site.lastImpressionAt)}`
              : 'Add the site script from the Ads tab. It shows here after the first ad view.'}
          </p>
          <p className="text-muted-foreground">
            {site.adUnitCount} ad unit{site.adUnitCount === 1 ? '' : 's'}
          </p>
          <Button variant="outline" size="sm" asChild>
            <Link to="/publisher/install-guide">Install guide</Link>
          </Button>
        </CardContent>
      </Card>
      <SiteInterests site={site} />
      <EditSiteDialog site={site} open={editing} onOpenChange={setEditing} />
    </div>
  );
}

/**
 * The site's interests (INT-01, plan 14 I4, I7): empty = automatic (each page's topic plus the
 * site's topics); a hand-set list of up to 5 is used for every page instead.
 */
export function SiteInterests({ site }: { site: SiteInfo }) {
  const update = useSiteUpdate(site);
  const [value, setValue] = useState<string[]>(site.interests);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const automatic = automaticInterestNames(site);
  const changed =
    value.length !== site.interests.length ||
    value.some((interest, index) => interest !== site.interests[index]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Apps are changed on their own route (plan 15 P10).
      const next = await apiRequest<SiteInfo>(
        `/publisher/${site.kind === 'app' ? 'apps' : 'sites'}/${site.id}`,
        { method: 'PATCH', body: { interests: value } },
      );
      await update(next);
      setValue(next.interests);
      toast.success(next.interests.length ? 'Interests saved' : 'Interests set to automatic');
    } catch (caught) {
      const field =
        caught instanceof ApiError
          ? caught.details.find((detail) => detail.path.startsWith('interests'))
          : undefined;
      setError(field?.message ?? errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="lg:col-span-3">
      <CardHeader>
        <CardTitle>Interests</CardTitle>
        <CardDescription>
          {site.kind === 'app'
            ? 'Advertisers can choose to show ads only on topics such as Sports or Food. This decides which of those ads fit your app.'
            : 'Advertisers can choose to show ads only on pages about certain topics, such as Sports or Food. This decides which of those ads fit your pages.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="site-interests">Interests of this {siteNoun(site)}</Label>
          <MultiSelect
            id="site-interests"
            aria-describedby={`site-interests-hint${error ? ' site-interests-error' : ''}`}
            aria-invalid={error ? true : undefined}
            options={INTEREST_OPTIONS}
            value={value}
            onChange={setValue}
            max={MAX_SITE_INTERESTS}
            placeholder="Automatic"
            searchPlaceholder="Search interests (English or Hindi)"
            disabled={site.status === 'blocked'}
          />
          {site.kind === 'app' ? (
            <p id="site-interests-hint" className="text-xs text-muted-foreground">
              <strong className="font-medium text-foreground">Automatic (empty):</strong> your app’s
              topics{automatic ? ` (${automatic})` : ''}. Choose up to{' '}
              {MAX_SITE_INTERESTS.toString()} to describe it better. Ad units can have their own
              list.
            </p>
          ) : (
            <p id="site-interests-hint" className="text-xs text-muted-foreground">
              <strong className="font-medium text-foreground">Automatic (empty):</strong> we work
              out each page’s topic from its title, description and keywords, and add your website’s
              topics{automatic ? ` (${automatic})` : ''}. Choose up to{' '}
              {MAX_SITE_INTERESTS.toString()} only if every page is about the same things: your list
              is then used for every page instead. Ad units can have their own list.
            </p>
          )}
          {error ? (
            <p id="site-interests-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={busy || !changed || site.status === 'blocked'}
            onClick={() => void save()}
          >
            {busy ? 'Saving…' : 'Save interests'}
          </Button>
          <span className="text-xs text-muted-foreground">
            Now: {interestNames(site.interests, 'automatic')}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function EditSiteDialog({
  site,
  open,
  onOpenChange,
}: {
  site: SiteInfo;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const update = useSiteUpdate(site);
  const categories = useCategories();
  const options = (categories.data ?? [])
    .filter((category) => !category.sensitive)
    .map((category) => ({ value: category.slug, label: category.name }));
  const form = useZodForm(updateSiteRequestSchema, {
    values: {
      name: site.name,
      primaryCategory: site.primaryCategory,
      secondaryCategory: site.secondaryCategory,
      language: site.language,
      monthlyVisitors: site.monthlyVisitors,
      description: site.description,
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit website details</DialogTitle>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              await update(
                await apiRequest<SiteInfo>(`/publisher/sites/${site.id}`, {
                  method: 'PATCH',
                  body: values,
                }),
              );
              toast.success('Saved');
              onOpenChange(false);
            } catch (error) {
              if (!applyFieldErrors(error, form.setError, ['name', 'primaryCategory'])) throw error;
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
                  <Input {...field} value={field.value ?? ''} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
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
                      onChange={(value) => field.onChange(value ?? site.primaryCategory)}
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
                      onChange={(value) => field.onChange(value ?? site.language)}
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
                  <FormLabel optional>Visitors a month</FormLabel>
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
                <FormLabel optional>About the website</FormLabel>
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

type Method = (typeof WEB_VERIFICATION_METHODS)[number];

function Verification({ site }: { site: SiteInfo }) {
  const update = useSiteUpdate(site);
  const saved = site.verification.method;
  const [method, setMethod] = useState<Method>(
    saved && saved !== 'app_ads_txt' ? saved : 'meta_tag',
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerificationResult | null>(null);
  const steps = site.verification.instructions;
  const verify = async () => {
    setBusy(true);
    setResult(null);
    try {
      const next = await apiRequest<VerificationResult>(`/publisher/sites/${site.id}/verify`, {
        method: 'POST',
        body: { method },
      });
      setResult(next);
      await update(next.site);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const verified = Boolean(site.verification.verifiedAt);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-brand-blue" /> Ownership
        </CardTitle>
        <CardDescription>
          {verified
            ? `Verified on ${formatDate(site.verification.verifiedAt)} with the ${METHOD_LABELS[site.verification.method ?? 'meta_tag'].toLowerCase()}. Keep it in place: we check again every week.`
            : 'Choose one way to prove you own this website. You only need one.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs value={method} onValueChange={(value) => setMethod(value as Method)}>
          <TabsList className="h-auto flex-wrap justify-start">
            {WEB_VERIFICATION_METHODS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {METHOD_LABELS[key]}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="meta_tag" className="space-y-2 pt-3 text-sm">
            <p>
              Paste this inside the <code>&lt;head&gt;</code> of your home page (
              <code>https://{site.domain}/</code>).
            </p>
            <CodeBlock label="Meta tag" code={steps.metaTag} />
            <p className="text-xs text-muted-foreground">
              WordPress: use a header plugin (for example “Insert Headers and Footers”) or your
              theme&apos;s header settings.
            </p>
          </TabsContent>
          <TabsContent value="html_file" className="space-y-2 pt-3 text-sm">
            <p>Create a file at this address with this exact text inside:</p>
            <CodeBlock label="Address" code={steps.htmlFileUrl} />
            <CodeBlock label="File content" code={steps.htmlFileContent} />
          </TabsContent>
          <TabsContent value="dns_txt" className="space-y-2 pt-3 text-sm">
            <p>Add a TXT record at your domain provider. DNS changes can take a few hours.</p>
            <CodeBlock label="Host / name" code={`${steps.dnsTxtName}  (often written as @)`} />
            <CodeBlock label="Value" code={steps.dnsTxtValue} />
          </TabsContent>
        </Tabs>
        {result ? (
          <Alert
            tone={result.ok ? 'success' : 'error'}
            title={result.ok ? 'Verified' : 'Not found yet'}
          >
            {result.message}
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={busy || site.status === 'blocked'} onClick={() => void verify()}>
            <RefreshCw className={cn(busy && 'animate-spin')} />
            {busy ? 'Checking…' : 'Verify now'}
          </Button>
          {site.verification.lastCheckedAt ? (
            <span className="text-xs text-muted-foreground">
              Last checked {formatDateTime(site.verification.lastCheckedAt)}
            </span>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

const ADS_TXT_STATUS = {
  unknown: { tone: 'outline', label: 'Not checked yet' },
  found: { tone: 'success', label: 'Line found' },
  missing: { tone: 'warning', label: 'Line missing' },
  error: { tone: 'error', label: 'Could not read ads.txt' },
} as const;

function AdsTxt({ site }: { site: SiteInfo }) {
  const update = useSiteUpdate(site);
  const [busy, setBusy] = useState(false);
  const status = ADS_TXT_STATUS[site.adsTxt.status];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          ads.txt <Badge variant={status.tone}>{status.label}</Badge>
        </CardTitle>
        <CardDescription>
          Add this line to <code>https://{site.domain}/ads.txt</code> (create the file if you do not
          have one). It tells advertisers we are allowed to sell ads on your website. Recommended,
          not required.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <CodeBlock label="ads.txt line" code={site.adsTxt.line} />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              apiRequest<SiteInfo>(`/publisher/sites/${site.id}/ads-txt/check`, { method: 'POST' })
                .then(async (next) => {
                  await update(next);
                  toast.message(ADS_TXT_STATUS[next.adsTxt.status].label);
                })
                .catch((error: unknown) => toast.error(errorMessage(error)))
                .finally(() => setBusy(false));
            }}
          >
            <RefreshCw className={cn(busy && 'animate-spin')} /> {busy ? 'Checking…' : 'Check now'}
          </Button>
          {site.adsTxt.lastCheckedAt ? (
            <span className="text-xs text-muted-foreground">
              Last checked {formatDateTime(site.adsTxt.lastCheckedAt)}
            </span>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The ad units of a site. Apps create theirs here. Websites get their spaces from auto ads
 * (plan 19): with `manualOnly` this lists only units made by hand before, if any, and offers no
 * new ones.
 */
export function AdUnits({ site, manualOnly = false }: { site: SiteInfo; manualOnly?: boolean }) {
  const client = useQueryClient();
  const noun = siteNoun(site);
  const isApp = site.kind === 'app';
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<AdUnitInfo | 'new' | null>(null);
  const [code, setCode] = useState<AdUnitInfo | null>(null);
  const units = useQuery({
    queryKey: siteKeys.units(site.id, archived),
    queryFn: () =>
      apiRequest<AdUnitInfo[]>(`/publisher/sites/${site.id}/units`, {
        query: { archived: archived ? 'true' : undefined },
      }),
  });
  const setStatus = async (unit: AdUnitInfo, status: AdUnitInfo['status']) => {
    try {
      await apiRequest(`/publisher/units/${unit.id}/status`, { method: 'POST', body: { status } });
      await client.invalidateQueries({ queryKey: siteKeys.one(site.id) });
      if (isApp) await client.invalidateQueries({ queryKey: appKeys.one(site.id) });
      toast.success(status === 'archived' ? 'Ad unit archived' : `Ad unit ${status}`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const columns: Column<AdUnitInfo>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.publicId}</p>
        </div>
      ),
    },
    { key: 'format', header: 'Unit type', cell: (row) => unitTypeText(row, site.kind) },
    {
      key: 'placement',
      header: 'Placement',
      cell: (row) =>
        (isApp ? APP_PLACEMENT_LABELS[row.placement] : undefined) ??
        PLACEMENT_LABELS[row.placement],
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'tag',
      header: isApp ? 'SDK' : 'Tag',
      cell: (row) => (
        <span className="text-xs text-muted-foreground">
          {isApp
            ? row.lastImpressionAt
              ? `Last ad view ${formatDateTime(row.lastImpressionAt)}`
              : 'No ad views yet'
            : tagHealth(row.lastImpressionAt).label}
        </span>
      ),
    },
    {
      key: 'code',
      header: '',
      align: 'right',
      cell: (row) =>
        row.status === 'archived' ? null : (
          <Button size="sm" variant="ghost" onClick={() => setCode(row)}>
            <Code2 /> {row.code.kind === 'web' && row.code.vastUrl ? 'Get VAST tag' : 'Get code'}
          </Button>
        ),
    },
  ];
  const allowed = canAddUnits(site) && !manualOnly;
  if (manualOnly && !archived && units.data?.length === 0) return null;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{manualOnly ? 'Ad units you placed yourself' : 'Ad units'}</CardTitle>
          <CardDescription>
            {manualOnly
              ? 'These still work. New ad spaces come from the site script, so there is nothing new to add.'
              : allowed
                ? `Each unit is one ad space${isApp ? ' in your app' : ''}. Paused units show nothing; archived units are gone for good.`
                : `You can create ad units once you have verified this ${noun}.`}
          </CardDescription>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Switch id="show-archived" checked={archived} onCheckedChange={setArchived} />
            <Label htmlFor="show-archived" className="text-sm font-normal">
              Show archived
            </Label>
          </div>
          {manualOnly ? null : (
            <Button disabled={!allowed} onClick={() => setEditing('new')}>
              <Plus /> New ad unit
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {units.data && units.data.length === 0 ? (
          <EmptyState
            icon={LayoutTemplate}
            title="No ad units yet"
            description={
              isApp
                ? 'Create one, add the SDK code to your app, and ads show once the app is approved.'
                : 'Create one, copy the code into your pages, and ads show once the website is approved.'
            }
          />
        ) : (
          <DataTable
            columns={columns}
            rows={units.data}
            rowKey={(row) => row.id}
            loading={units.isFetching}
            rowActions={[
              {
                label: 'Edit',
                onSelect: (row) => setEditing(row),
                hidden: (row) => row.status === 'archived',
              },
              {
                label: 'Pause',
                onSelect: (row) => void setStatus(row, 'paused'),
                hidden: (row) => row.status !== 'active',
              },
              {
                label: 'Resume',
                onSelect: (row) => void setStatus(row, 'active'),
                hidden: (row) => row.status !== 'paused',
              },
              {
                label: 'Archive',
                destructive: true,
                onSelect: (row) => void setStatus(row, 'archived'),
                hidden: (row) => row.status === 'archived',
              },
            ]}
          />
        )}
      </CardContent>
      <AdUnitFormDialog
        siteId={site.id}
        app={site.app}
        unit={editing && editing !== 'new' ? editing : undefined}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        onCreated={setCode}
      />
      <UnitCodeDialog unit={code} onOpenChange={(open) => !open && setCode(null)} />
    </Card>
  );
}

export function BrandSafety({ site }: { site: SiteInfo }) {
  const update = useSiteUpdate(site);
  const categories = useCategories();
  const [blocked, setBlocked] = useState(site.categoryRules.blocked);
  const [allowed, setAllowed] = useState(site.categoryRules.allowedSensitive);
  const [domains, setDomains] = useState(site.blockedAdvertiserDomains.join('\n'));
  const [busy, setBusy] = useState(false);
  const normal = (categories.data ?? []).filter((category) => !category.sensitive);
  const sensitive = (categories.data ?? []).filter((category) => category.sensitive);
  const save = async () => {
    setBusy(true);
    try {
      const list = domains
        .split(/[\s,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
      const next = await apiRequest<SiteInfo>(`/publisher/sites/${site.id}/category-rules`, {
        method: 'PUT',
        body: { blocked, allowedSensitive: allowed, blockedAdvertiserDomains: list },
      });
      await update(next);
      setDomains(next.blockedAdvertiserDomains.join('\n'));
      toast.success('Brand safety saved');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Sensitive topics</CardTitle>
          <CardDescription>
            Blocked unless you turn them on. Turn on only those that suit your{' '}
            {site.kind === 'app' ? 'users' : 'readers'}.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {sensitive.map((category) => (
            <div key={category.slug} className="flex items-center justify-between gap-3">
              <Label htmlFor={`allow-${category.slug}`} className="font-normal">
                {category.name}
              </Label>
              <Switch
                id={`allow-${category.slug}`}
                checked={allowed.includes(category.slug)}
                onCheckedChange={(on) =>
                  setAllowed(
                    on
                      ? [...allowed, category.slug]
                      : allowed.filter((slug) => slug !== category.slug),
                  )
                }
              />
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Blocked ads</CardTitle>
          <CardDescription>
            Ads in these topics, or from these websites, never show here.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="blocked-categories">Blocked topics</Label>
            <MultiSelect
              id="blocked-categories"
              options={normal.map((category) => ({ value: category.slug, label: category.name }))}
              value={blocked}
              onChange={setBlocked}
              placeholder="None blocked"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="blocked-domains">Blocked advertiser websites</Label>
            <Textarea
              id="blocked-domains"
              rows={5}
              value={domains}
              onChange={(event) => setDomains(event.target.value)}
              placeholder={'competitor.com\nanother-brand.in'}
            />
            <p className="text-xs text-muted-foreground">One per line, up to 500.</p>
          </div>
        </CardContent>
      </Card>
      <div className="lg:col-span-2">
        <Button disabled={busy || site.status === 'blocked'} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save brand safety'}
        </Button>
      </div>
    </div>
  );
}
