import {
  PLACEMENT_SITE_MODES,
  placementRequestSchema,
  type AdUnitInfo,
  type PlacementInfo,
  type PlacementRequest,
  type PlacementSiteMode,
  type SiteInfo,
  type SitePlacements,
} from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { useCurrentUser } from '@/app/guards';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox, MultiSelect, type ComboboxOption } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable } from '@/components/ui/data-table';
import { Alert, Skeleton } from '@/components/ui/feedback';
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
import { Textarea } from '@/components/ui/textarea';
import { ApiError, apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { appName } from '@/lib/apps';
import { formatDateTime } from '@/lib/format';
import {
  SITE_MODE_LABELS,
  capText,
  freeForCampaign,
  placementKeys,
  shareText,
  sitesSummary,
} from '@/lib/placements';

const MODE_HINTS: Record<PlacementSiteMode, string> = {
  all: "Wherever the advertiser's own choices allow.",
  only: 'Only on the websites you choose, if the advertiser allows them too.',
  except: 'Everywhere the advertiser allows, but not on the websites you choose.',
};

/** Sentinel for "All units" in the unit select (Radix Select needs a non-empty value). */
const ALL_UNITS = 'all-units';

/** The campaign's rules, loaded from the API. */
function usePlacement(campaignId: string) {
  return useQuery({
    queryKey: placementKeys.campaign(campaignId),
    queryFn: () => apiRequest<PlacementInfo>(`/admin/campaigns/${campaignId}/placement`),
  });
}

/**
 * Placement rules of one campaign (plan 18): where it may show, fixed shares of websites and
 * daily limits per website. The super admin edits them; other admins only see them.
 */
export function PlacementEditor({
  campaignId,
  onDone,
}: {
  campaignId: string;
  /** Called after a save or a removal (the list page closes its dialog). */
  onDone?: () => void;
}) {
  const me = useCurrentUser();
  const info = usePlacement(campaignId);
  if (info.error) return <Alert tone="error">{errorMessage(info.error)}</Alert>;
  if (!info.data) return <Skeleton className="h-48 w-full" />;
  if (!me.isSuperAdmin) return <PlacementSummary info={info.data} />;
  return (
    <PlacementForm
      key={`${info.data.campaignId}-${info.data.updatedAt ?? 'none'}`}
      info={info.data}
      onDone={onDone}
    />
  );
}

/** The rules as text, for admins who are not the super admin. */
export function PlacementSummary({ info }: { info: PlacementInfo }) {
  return (
    <div className="space-y-3 text-sm">
      {info.hasRules ? (
        <dl className="grid gap-3">
          <div>
            <dt className="text-xs text-muted-foreground">Websites</dt>
            <dd>{sitesSummary(info.sites)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Fixed shares</dt>
            <dd>
              {info.shares.length ? (
                <ul>
                  {info.shares.map((share) => (
                    <li key={`${share.siteId}-${share.unitId ?? 'all'}`}>{shareText(share)}</li>
                  ))}
                </ul>
              ) : (
                'None'
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Daily limits</dt>
            <dd>
              {info.caps.length ? (
                <ul>
                  {info.caps.map((cap) => (
                    <li key={cap.siteId}>
                      {cap.siteName} · {capText(cap)}
                    </li>
                  ))}
                </ul>
              ) : (
                'None'
              )}
            </dd>
          </div>
          {info.note ? (
            <div>
              <dt className="text-xs text-muted-foreground">Note</dt>
              <dd>{info.note}</dd>
            </div>
          ) : null}
        </dl>
      ) : (
        <p>No rules. The automatic auction decides where this campaign shows.</p>
      )}
      {info.updatedAt ? (
        <p className="text-xs text-muted-foreground">Changed {formatDateTime(info.updatedAt)}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">Only the super admin can change this.</p>
    </div>
  );
}

interface ShareRow {
  key: number;
  siteId: string;
  unitId: string | null;
  percent: string;
}
interface CapRow {
  key: number;
  siteId: string;
  dailyImpressions: string;
}
type Errors = Record<string, string>;

let nextKey = 1;
const newKey = () => nextKey++;

/** Approved websites and apps to choose from (the first 100), plus the ones the rules name. */
function useSiteOptions(info: PlacementInfo): ComboboxOption[] {
  const sites = useQuery({
    queryKey: ['admin', 'sites', { status: 'approved', limit: 100, for: 'placement' }],
    queryFn: () => apiList<SiteInfo>('/admin/sites', { query: { status: 'approved', limit: 100 } }),
    staleTime: 60_000,
  });
  const options = new Map<string, ComboboxOption>();
  for (const site of sites.data?.items ?? []) {
    options.set(site.id, {
      value: site.id,
      label: site.kind === 'app' ? appName(site) : site.name,
      description: site.domain,
      keywords: [site.domain],
    });
  }
  const known = [
    ...info.sites.siteRefs.map((ref) => ({ id: ref.id, name: ref.name, domain: ref.domain })),
    ...info.shares.map((share) => ({ id: share.siteId, name: share.siteName, domain: null })),
    ...info.caps.map((cap) => ({ id: cap.siteId, name: cap.siteName, domain: null })),
  ];
  for (const ref of known) {
    if (!options.has(ref.id))
      options.set(ref.id, {
        value: ref.id,
        label: ref.name,
        ...(ref.domain ? { description: ref.domain, keywords: [ref.domain] } : {}),
      });
  }
  return [...options.values()];
}

/** Puts a field path from Zod or the API onto a field the form shows. */
function fieldPath(path: string): string {
  return /^(shares|caps)\.\d+$/.test(path) ? `${path}.siteId` : path;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs font-medium text-destructive">
      {message}
    </p>
  );
}

function PlacementForm({ info, onDone }: { info: PlacementInfo; onDone?: () => void }) {
  const uid = useId();
  const client = useQueryClient();
  const siteOptions = useSiteOptions(info);
  const [mode, setMode] = useState<PlacementSiteMode>(info.sites.mode);
  const [siteIds, setSiteIds] = useState<string[]>(info.sites.siteIds);
  const [shares, setShares] = useState<ShareRow[]>(() =>
    info.shares.map((share) => ({
      key: newKey(),
      siteId: share.siteId,
      unitId: share.unitId,
      percent: share.percent.toString(),
    })),
  );
  const [caps, setCaps] = useState<CapRow[]>(() =>
    info.caps.map((cap) => ({
      key: newKey(),
      siteId: cap.siteId,
      dailyImpressions: cap.dailyImpressions.toString(),
    })),
  );
  const [note, setNote] = useState(info.note ?? '');
  const [errors, setErrors] = useState<Errors>({});
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);

  const clear = (path: string) =>
    setErrors((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  const err = (path: string) => errors[path];
  const describedBy = (id: string, path: string, hint?: string) =>
    [hint, err(path) ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined;

  const fieldPaths = new Set<string>([
    'sites.siteIds',
    'note',
    ...shares.flatMap((_, index) =>
      ['siteId', 'unitId', 'percent'].map((field) => `shares.${index.toString()}.${field}`),
    ),
    ...caps.flatMap((_, index) =>
      ['siteId', 'dailyImpressions'].map((field) => `caps.${index.toString()}.${field}`),
    ),
  ]);

  /** Splits path errors into the fields the form shows and the rest (shown above Save). */
  const showErrors = (list: { path: string; message: string }[]) => {
    const fields: Errors = {};
    const rest: string[] = [];
    for (const item of list) {
      const path = fieldPath(item.path);
      if (fieldPaths.has(path)) fields[path] ??= item.message;
      else rest.push(item.message);
    }
    setErrors(fields);
    setFormErrors(rest);
  };

  /** The request body and the errors found before sending it. */
  const build = (): { body: PlacementRequest; problems: { path: string; message: string }[] } => {
    const problems: { path: string; message: string }[] = [];
    const seenShares = new Set<string>();
    shares.forEach((row, index) => {
      const at = `shares.${index.toString()}`;
      if (!row.siteId) problems.push({ path: `${at}.siteId`, message: 'Choose a website' });
      const pair = `${row.siteId}-${row.unitId ?? ''}`;
      if (row.siteId && seenShares.has(pair))
        problems.push({ path: `${at}.unitId`, message: 'This website and unit are already above' });
      seenShares.add(pair);
      if (!/^\d+$/.test(row.percent.trim()))
        problems.push({ path: `${at}.percent`, message: 'Enter a whole number from 1 to 100' });
    });
    const seenCaps = new Set<string>();
    caps.forEach((row, index) => {
      const at = `caps.${index.toString()}`;
      if (!row.siteId) problems.push({ path: `${at}.siteId`, message: 'Choose a website' });
      if (row.siteId && seenCaps.has(row.siteId))
        problems.push({ path: `${at}.siteId`, message: 'This website already has a limit above' });
      seenCaps.add(row.siteId);
      if (!/^\d+$/.test(row.dailyImpressions.trim()))
        problems.push({ path: `${at}.dailyImpressions`, message: 'Enter a whole number' });
    });
    const body: PlacementRequest = {
      sites: { mode, siteIds: mode === 'all' ? [] : siteIds },
      shares: shares.map((row) => ({
        siteId: row.siteId,
        unitId: row.unitId,
        percent: Number(row.percent),
      })),
      caps: caps.map((row) => ({
        siteId: row.siteId,
        dailyImpressions: Number(row.dailyImpressions),
      })),
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    if (!problems.length) {
      const parsed = placementRequestSchema.safeParse(body);
      if (!parsed.success)
        for (const issue of parsed.error.issues)
          problems.push({ path: issue.path.join('.'), message: issue.message });
    }
    return { body, problems };
  };

  const done = async (message: string) => {
    await client.invalidateQueries({ queryKey: placementKeys.all });
    toast.success(message);
    onDone?.();
  };
  const save = useMutation({
    mutationFn: (body: PlacementRequest) =>
      apiRequest<PlacementInfo>(`/admin/campaigns/${info.campaignId}/placement`, {
        method: 'PUT',
        body,
      }),
    onSuccess: async (saved) => {
      client.setQueryData(placementKeys.campaign(info.campaignId), saved);
      await done('Rules saved');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.details.length) showErrors(error.details);
      else {
        setFormErrors([]);
        toast.error(errorMessage(error));
      }
    },
  });

  const submit = () => {
    const { body, problems } = build();
    if (problems.length) {
      showErrors(problems);
      return;
    }
    setErrors({});
    setFormErrors([]);
    save.mutate(body);
  };

  const updateShare = (key: number, change: Partial<ShareRow>, field: string, index: number) => {
    setShares((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
    clear(`shares.${index.toString()}.${field}`);
  };
  const updateCap = (key: number, change: Partial<CapRow>, field: string, index: number) => {
    setCaps((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)));
    clear(`caps.${index.toString()}.${field}`);
  };
  /** Row numbers move when a row goes, so their errors are cleared. */
  const removeRow = (list: 'shares' | 'caps', key: number) => {
    if (list === 'shares') setShares((rows) => rows.filter((row) => row.key !== key));
    else setCaps((rows) => rows.filter((row) => row.key !== key));
    setErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([path]) => !path.startsWith(`${list}.`))),
    );
  };

  /** This campaign's site-wide share of a site in the form (counts against its unit shares). */
  const ownSiteWide = (siteId: string) =>
    shares
      .filter((row) => row.siteId === siteId && row.unitId === null)
      .reduce((total, row) => total + (Number(row.percent) || 0), 0);
  /** This campaign's unit shares of a site in the form (they limit its site-wide share). */
  const ownUnitShares = (siteId: string) =>
    shares.flatMap((row) =>
      row.siteId === siteId && row.unitId !== null
        ? [{ unitId: row.unitId, percent: Number(row.percent) || 0 }]
        : [],
    );

  const modeLabelId = `${uid}-mode-label`;
  const sitesId = `${uid}-sites`;
  const noteId = `${uid}-note`;

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div>
          <Label id={modeLabelId}>Where it may show</Label>
          <p className="text-xs text-muted-foreground">
            This narrows the advertiser&apos;s own choice of websites. It never widens it.
          </p>
        </div>
        <RadioGroup
          aria-labelledby={modeLabelId}
          value={mode}
          onValueChange={(value) => {
            setMode(value as PlacementSiteMode);
            clear('sites.siteIds');
          }}
          className="grid gap-2 sm:grid-cols-3"
        >
          {PLACEMENT_SITE_MODES.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-2 rounded-control border px-3 py-2 text-sm"
            >
              <RadioGroupItem value={value} className="mt-0.5" />
              <span>
                <span className="font-medium">{SITE_MODE_LABELS[value]}</span>
                <span className="block text-xs text-muted-foreground">{MODE_HINTS[value]}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {mode !== 'all' ? (
          <div className="space-y-1.5">
            <Label htmlFor={sitesId}>Websites</Label>
            <MultiSelect
              id={sitesId}
              options={siteOptions}
              value={siteIds}
              onChange={(value) => {
                setSiteIds(value);
                clear('sites.siteIds');
              }}
              placeholder="Choose websites"
              searchPlaceholder="Search websites"
              max={500}
              aria-invalid={err('sites.siteIds') ? true : undefined}
              aria-describedby={describedBy(sitesId, 'sites.siteIds')}
            />
            <FieldError id={`${sitesId}-error`} message={err('sites.siteIds')} />
          </div>
        ) : null}
      </section>

      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-brand-navy">Fixed shares</h3>
          <p className="text-xs text-muted-foreground">
            This campaign gets this share of a website&apos;s ad requests first, whenever it can
            show there. The rest goes to the auction.
          </p>
        </div>
        {shares.map((row, index) => (
          <ShareRowFields
            key={row.key}
            uid={`${uid}-share-${row.key.toString()}`}
            index={index}
            row={row}
            campaignId={info.campaignId}
            siteOptions={siteOptions}
            ownSiteWide={ownSiteWide(row.siteId)}
            ownUnitShares={ownUnitShares(row.siteId)}
            errors={errors}
            onChange={(change, field) => updateShare(row.key, change, field, index)}
            onRemove={() => removeRow('shares', row.key)}
          />
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            setShares((rows) => [...rows, { key: newKey(), siteId: '', unitId: null, percent: '' }])
          }
        >
          <Plus /> Add share
        </Button>
      </section>

      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-brand-navy">Daily limits</h3>
          <p className="text-xs text-muted-foreground">
            The most impressions a day (India time) this campaign may get on a website.
          </p>
        </div>
        {caps.map((row, index) => {
          const id = `${uid}-cap-${row.key.toString()}`;
          const at = `caps.${index.toString()}`;
          const today = info.caps.find((cap) => cap.siteId === row.siteId)?.todayImpressions;
          return (
            <div
              key={row.key}
              className="grid items-start gap-3 rounded-control border p-3 sm:grid-cols-[1fr_10rem_auto]"
            >
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-site`}>Website</Label>
                <Combobox
                  id={`${id}-site`}
                  options={siteOptions}
                  value={row.siteId || undefined}
                  onChange={(value) => updateCap(row.key, { siteId: value ?? '' }, 'siteId', index)}
                  placeholder="Choose a website"
                  searchPlaceholder="Search websites"
                  aria-invalid={err(`${at}.siteId`) ? true : undefined}
                  aria-describedby={describedBy(`${id}-site`, `${at}.siteId`)}
                />
                <FieldError id={`${id}-site-error`} message={err(`${at}.siteId`)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-daily`}>Impressions a day</Label>
                <Input
                  id={`${id}-daily`}
                  inputMode="numeric"
                  value={row.dailyImpressions}
                  onChange={(event) =>
                    updateCap(
                      row.key,
                      { dailyImpressions: event.target.value },
                      'dailyImpressions',
                      index,
                    )
                  }
                  aria-invalid={err(`${at}.dailyImpressions`) ? true : undefined}
                  aria-describedby={describedBy(
                    `${id}-daily`,
                    `${at}.dailyImpressions`,
                    `${id}-today`,
                  )}
                />
                <p id={`${id}-today`} className="min-h-4 text-xs text-muted-foreground">
                  {typeof today === 'number' ? `Today ${today.toLocaleString('en-IN')}` : ''}
                </p>
                <FieldError id={`${id}-daily-error`} message={err(`${at}.dailyImpressions`)} />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="sm:mt-6"
                aria-label={`Remove daily limit ${(index + 1).toString()}`}
                onClick={() => removeRow('caps', row.key)}
              >
                <Trash2 />
              </Button>
            </div>
          );
        })}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            setCaps((rows) => [...rows, { key: newKey(), siteId: '', dailyImpressions: '' }])
          }
        >
          <Plus /> Add daily limit
        </Button>
      </section>

      <div className="space-y-1.5">
        <Label htmlFor={noteId}>Note for admins (optional)</Label>
        <Textarea
          id={noteId}
          rows={2}
          maxLength={500}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            clear('note');
          }}
          aria-invalid={err('note') ? true : undefined}
          aria-describedby={describedBy(noteId, 'note')}
        />
        <FieldError id={`${noteId}-error`} message={err('note')} />
      </div>

      {formErrors.length ? (
        <Alert tone="error" title="Check the rules">
          <ul>
            {formErrors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={submit} disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save rules'}
        </Button>
        {info.hasRules ? (
          <Button type="button" variant="outline" onClick={() => setRemoving(true)}>
            Remove rules
          </Button>
        ) : null}
      </div>

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title="Remove the rules?"
        description="The automatic auction decides again where this campaign shows."
        confirmLabel="Remove rules"
        destructive
        onConfirm={async () => {
          try {
            await apiRequest(`/admin/campaigns/${info.campaignId}/placement`, {
              method: 'DELETE',
            });
          } catch (error) {
            toast.error(errorMessage(error));
            throw error;
          }
          await done('Rules removed');
        }}
      />
    </div>
  );
}

/** One fixed share: website, unit, percent, and how much of the website is still free. */
function ShareRowFields({
  uid,
  index,
  row,
  campaignId,
  siteOptions,
  ownSiteWide,
  ownUnitShares,
  errors,
  onChange,
  onRemove,
}: {
  uid: string;
  index: number;
  row: ShareRow;
  campaignId: string;
  siteOptions: ComboboxOption[];
  ownSiteWide: number;
  ownUnitShares: { unitId: string; percent: number }[];
  errors: Errors;
  onChange: (change: Partial<ShareRow>, field: string) => void;
  onRemove: () => void;
}) {
  const at = `shares.${index.toString()}`;
  const units = useQuery({
    queryKey: ['admin', 'sites', 'detail', row.siteId],
    queryFn: () => apiRequest<{ units: AdUnitInfo[] }>(`/admin/sites/${row.siteId}`),
    enabled: Boolean(row.siteId),
  });
  const placements = useQuery({
    queryKey: placementKeys.site(row.siteId),
    queryFn: () => apiRequest<SitePlacements>(`/admin/sites/${row.siteId}/placements`),
    enabled: Boolean(row.siteId),
  });
  const unitOptions = (units.data?.units ?? []).filter(
    (unit) => unit.status !== 'archived' || unit.id === row.unitId,
  );
  const free = placements.data
    ? freeForCampaign(placements.data, campaignId, row.unitId, ownSiteWide, ownUnitShares)
    : null;
  const percent = Number(row.percent);
  const over = free !== null && Number.isFinite(percent) && percent > free;
  const describedBy = (id: string, path: string, hint?: string) =>
    [hint, errors[path] ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <div className="grid items-start gap-3 rounded-control border p-3 sm:grid-cols-[1fr_1fr_7rem_auto]">
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-site`}>Website</Label>
        <Combobox
          id={`${uid}-site`}
          options={siteOptions}
          value={row.siteId || undefined}
          onChange={(value) => onChange({ siteId: value ?? '', unitId: null }, 'siteId')}
          placeholder="Choose a website"
          searchPlaceholder="Search websites"
          aria-invalid={errors[`${at}.siteId`] ? true : undefined}
          aria-describedby={describedBy(`${uid}-site`, `${at}.siteId`)}
        />
        <FieldError id={`${uid}-site-error`} message={errors[`${at}.siteId`]} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-unit`}>Ad unit</Label>
        <Select
          value={row.unitId ?? ALL_UNITS}
          onValueChange={(value) =>
            onChange({ unitId: value === ALL_UNITS ? null : value }, 'unitId')
          }
          disabled={!row.siteId}
        >
          <SelectTrigger
            id={`${uid}-unit`}
            aria-invalid={errors[`${at}.unitId`] ? true : undefined}
            aria-describedby={describedBy(`${uid}-unit`, `${at}.unitId`)}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_UNITS}>All units</SelectItem>
            {unitOptions.map((unit) => (
              <SelectItem key={unit.id} value={unit.id}>
                {unit.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError id={`${uid}-unit-error`} message={errors[`${at}.unitId`]} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-percent`}>Share (%)</Label>
        <Input
          id={`${uid}-percent`}
          inputMode="numeric"
          value={row.percent}
          onChange={(event) => onChange({ percent: event.target.value }, 'percent')}
          aria-invalid={errors[`${at}.percent`] ? true : undefined}
          aria-describedby={describedBy(`${uid}-percent`, `${at}.percent`, `${uid}-free`)}
        />
        <FieldError id={`${uid}-percent-error`} message={errors[`${at}.percent`]} />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="sm:mt-6"
        aria-label={`Remove share ${(index + 1).toString()}`}
        onClick={onRemove}
      >
        <Trash2 />
      </Button>
      <p
        id={`${uid}-free`}
        className={`min-h-4 text-xs sm:col-span-4 ${over ? 'font-medium text-destructive' : 'text-muted-foreground'}`}
      >
        {free === null
          ? ''
          : `${free.toString()}% of this ${row.unitId ? 'unit' : 'website'} is still free`}
      </p>
    </div>
  );
}

/** Admin site review (plan 18): the fixed shares other campaigns hold on this website. */
export function SitePlacementsCard({ siteId }: { siteId: string }) {
  const placements = useQuery({
    queryKey: placementKeys.site(siteId),
    queryFn: () => apiRequest<SitePlacements>(`/admin/sites/${siteId}/placements`),
  });
  type Share = SitePlacements['shares'][number];
  return (
    <Card className="lg:col-span-3">
      <CardHeader>
        <CardTitle>Fixed shares on this website</CardTitle>
        <CardDescription className="min-h-5">
          {placements.data
            ? `${placements.data.freePercent.toString()}% of this website is still free for the auction.`
            : ''}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {placements.error ? (
          <Alert tone="error">{errorMessage(placements.error)}</Alert>
        ) : (
          <DataTable
            columns={[
              {
                key: 'campaign',
                header: 'Campaign',
                cell: (row: Share) => (
                  <Link
                    className="font-medium text-brand-blue hover:underline"
                    to={`/admin/campaigns/${row.campaignId}`}
                  >
                    {row.campaignName}
                  </Link>
                ),
              },
              { key: 'advertiser', header: 'Advertiser', cell: (row: Share) => row.advertiserName },
              { key: 'unit', header: 'Ad unit', cell: (row: Share) => row.unitName ?? 'All units' },
              {
                key: 'percent',
                header: 'Share',
                align: 'right',
                cell: (row: Share) => `${row.percent.toString()}%`,
              },
            ]}
            rows={placements.data?.shares}
            loading={placements.isLoading}
            rowKey={(row) => `${row.campaignId}-${row.unitId ?? 'all'}`}
            empty={{
              title: 'No fixed shares',
              description: 'The auction decides every ad on this website.',
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}
