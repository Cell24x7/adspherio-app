import {
  INDIAN_STATES,
  missingInvoiceDetails,
  type CompanySettings,
  type SettingKey,
  type SettingsGroup,
} from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Sheet, SheetContent } from '@/components/ui/dialog';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RupeeInput } from '@/components/ui/rupee-input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';

import { EmailSendingCard } from './EmailSendingCard';

type Values = Record<string, unknown>;
type Kind =
  | 'paise'
  | 'bps'
  | 'nullableBps'
  | 'int'
  | 'kb'
  | 'mb'
  | 'text'
  | 'nullableText'
  | 'boolean'
  | 'state'
  | 'decimal';
interface Field {
  key: string;
  label: string;
  kind: Kind;
  hint?: string;
  suffix?: string;
}

const FIELDS: Record<SettingKey, { title: string; groups: { title: string; fields: Field[] }[] }> =
  {
    business: {
      title: 'Money and limits',
      groups: [
        {
          title: 'Money',
          fields: [
            {
              key: 'commissionBps',
              label: 'Platform commission',
              kind: 'bps',
              hint: 'Publishers get the rest. Can be overridden per publisher.',
            },
            { key: 'gstRateBps', label: 'GST on top-ups', kind: 'bps' },
            { key: 'minTopupPaise', label: 'Minimum top-up', kind: 'paise' },
            { key: 'maxTopupPaise', label: 'Maximum top-up', kind: 'paise' },
          ],
        },
        {
          title: 'Budgets and floor prices',
          fields: [
            { key: 'minCampaignBudgetPaise', label: 'Minimum total budget', kind: 'paise' },
            { key: 'minDailyBudgetPaise', label: 'Minimum daily budget', kind: 'paise' },
            {
              key: 'floorBannerCpmPaise',
              label: 'Banner CPM floor',
              kind: 'paise',
              suffix: 'per 1,000',
            },
            {
              key: 'floorBannerCpcPaise',
              label: 'Banner CPC floor',
              kind: 'paise',
              suffix: 'per click',
            },
            {
              key: 'floorVideoCpmPaise',
              label: 'Video CPM floor',
              kind: 'paise',
              suffix: 'per 1,000',
            },
            { key: 'floorCpvPaise', label: 'CPV floor', kind: 'paise', suffix: 'per view' },
            {
              key: 'floorNativeCpmPaise',
              label: 'Native CPM floor',
              kind: 'paise',
              suffix: 'per 1,000',
            },
            {
              key: 'floorNativeCpcPaise',
              label: 'Native CPC floor',
              kind: 'paise',
              suffix: 'per click',
            },
          ],
        },
        {
          title: 'Ads',
          fields: [
            {
              key: 'cpvViewSeconds',
              label: 'Seconds watched for a CPV view',
              kind: 'int',
              suffix: 's',
            },
            { key: 'skipAfterSeconds', label: 'Skip button after', kind: 'int', suffix: 's' },
            {
              key: 'viewabilityMinVisiblePercent',
              label: 'Viewable: share of the ad on screen',
              kind: 'int',
              suffix: '%',
            },
            {
              key: 'viewabilityBannerMs',
              label: 'Viewable banner: time on screen',
              kind: 'int',
              suffix: 'ms',
            },
            {
              key: 'viewabilityVideoMs',
              label: 'Viewable video: time playing',
              kind: 'int',
              suffix: 'ms',
            },
            { key: 'bannerMaxBytes', label: 'Banner file limit', kind: 'kb', suffix: 'KB' },
            { key: 'videoMaxBytes', label: 'Video file limit', kind: 'mb', suffix: 'MB' },
            { key: 'videoMaxDurationSeconds', label: 'Longest video', kind: 'int', suffix: 's' },
            {
              key: 'nativeImageMaxBytes',
              label: 'Native image file limit',
              kind: 'kb',
              suffix: 'KB',
              hint: 'For the main image, square image and logo. At most 500 KB.',
            },
          ],
        },
        {
          title: 'New features',
          fields: [
            {
              key: 'emailVerificationRequired',
              label: 'Email verification at signup',
              kind: 'boolean',
              hint: 'On: new advertisers and publishers must open the link we email before they fill in their profile. Off: they go straight to the profile; you still approve every account. Keep it on while emails reach the inbox (check with the test email under Email sending).',
            },
            {
              key: 'nativeAdsEnabled',
              label: 'Native ads',
              kind: 'boolean',
              hint: 'Off: no new native campaigns or native ad units, and native ad spaces show no ads (nothing is billed). Existing ones stay and come back when you turn it on.',
            },
            {
              key: 'interestTargetingEnabled',
              label: 'Interest targeting',
              kind: 'boolean',
              hint: 'Off: advertisers cannot add interests, and campaigns that list interests stop showing until it is back on, so no one pays for pages outside their interests. Reports still show page interests.',
            },
            {
              key: 'instreamVideoEnabled',
              label: 'Video in publishers’ players (in-stream)',
              kind: 'boolean',
              hint: 'Off: no new in-stream units, campaigns cannot newly choose it, and every VAST request gets no ad. Video in pages is not affected.',
            },
            {
              key: 'appsEnabled',
              label: 'Publisher apps and the SDKs',
              kind: 'boolean',
              hint: 'Turn on at launch, once the Android and iOS SDKs can be downloaded. Off: publishers cannot add apps and apps get no ads (the public test ids still show test ads). Apps already added stay and can be edited.',
            },
          ],
        },
        {
          title: 'Payouts',
          fields: [
            { key: 'payoutThresholdPaise', label: 'Payout threshold', kind: 'paise' },
            { key: 'payoutDayOfMonth', label: 'Payout day of the month', kind: 'int' },
            {
              key: 'earningsHoldDays',
              label: 'Hold after month close',
              kind: 'int',
              suffix: 'days',
            },
            {
              key: 'tdsBps',
              label: 'TDS on payouts',
              kind: 'nullableBps',
              hint: 'Confirm with your CA. Empty = not set yet.',
            },
          ],
        },
        {
          title: 'Ad serving',
          fields: [
            {
              key: 'houseAdsEnabled',
              label: 'Show "Advertise with Adspherio" in empty ad spaces',
              kind: 'boolean',
            },
            {
              key: 'defaultCtrBps',
              label: 'Starting click rate (CPC ranking)',
              kind: 'bps',
              hint: 'Used until a campaign has its own results',
            },
            {
              key: 'defaultViewRateBps',
              label: 'Starting video view rate (CPV ranking)',
              kind: 'bps',
            },
          ],
        },
        {
          title: 'Conversions',
          fields: [
            {
              key: 'conversionClickWindowDays',
              label: 'Click window',
              kind: 'int',
              suffix: 'days',
              hint: 'A conversion counts if it comes at most this many days after the ad click (1 to 30).',
            },
            {
              key: 'conversionMaxValuePaise',
              label: 'Largest conversion value',
              kind: 'paise',
              hint: 'Larger values are lowered to this and flagged.',
            },
          ],
        },
        {
          title: 'Data',
          fields: [
            {
              key: 'rawEventRetentionDays',
              label: 'Keep raw events for',
              kind: 'int',
              suffix: 'days',
            },
          ],
        },
      ],
    },
    company: {
      title: 'Company and support',
      groups: [
        {
          title: 'Company on invoices',
          fields: [
            { key: 'legalName', label: 'Legal name', kind: 'text' },
            { key: 'tradeName', label: 'Trade name', kind: 'text' },
            { key: 'address.line1', label: 'Address line 1', kind: 'text' },
            { key: 'address.line2', label: 'Address line 2', kind: 'nullableText' },
            { key: 'address.city', label: 'City', kind: 'text' },
            { key: 'address.pincode', label: 'Pincode', kind: 'text' },
            {
              key: 'stateCode',
              label: 'State (registered office)',
              kind: 'state',
              hint: 'Decides CGST+SGST or IGST',
            },
            { key: 'gstin', label: 'GSTIN', kind: 'nullableText' },
            { key: 'pan', label: 'PAN', kind: 'nullableText' },
            {
              key: 'sacCode',
              label: 'SAC code',
              kind: 'nullableText',
              hint: '998365 = internet advertising space. Confirm with your CA.',
            },
            {
              key: 'invoicePrefix',
              label: 'Invoice number prefix',
              kind: 'text',
              hint: 'Numbers look like ADS/2026-27/000123',
            },
            { key: 'creditNotePrefix', label: 'Credit note prefix', kind: 'text' },
            { key: 'email', label: 'Billing email', kind: 'nullableText' },
            { key: 'phone', label: 'Billing phone', kind: 'nullableText' },
          ],
        },
        {
          title: 'Support contact (panels and emails)',
          fields: [
            {
              key: 'supportEmail',
              label: 'Support email',
              kind: 'nullableText',
              hint: 'Empty = the server default',
            },
            { key: 'supportPhone', label: 'Support phone', kind: 'nullableText' },
          ],
        },
      ],
    },
    fraud: {
      title: 'Fraud rules',
      groups: [
        {
          title: 'Invalid traffic rules',
          fields: [
            { key: 'tokenTtlSeconds', label: 'Ad token valid for', kind: 'int', suffix: 's' },
            {
              key: 'minClickDelayMs',
              label: 'Minimum time before a click counts',
              kind: 'int',
              suffix: 'ms',
            },
            {
              key: 'repeatClickWindowMinutes',
              label: 'Repeated click window',
              kind: 'int',
              suffix: 'min',
            },
            {
              key: 'maxAdRequestsPerIpPerMinute',
              label: 'Ad requests per IP per minute',
              kind: 'int',
            },
            { key: 'maxClicksPerIpPerHour', label: 'Clicks per IP per hour', kind: 'int' },
            { key: 'blockDatacenterIps', label: 'Mark data-centre IPs invalid', kind: 'boolean' },
          ],
        },
        {
          title: 'Apps',
          fields: [
            {
              key: 'blockEmulators',
              label: 'Mark emulators invalid',
              kind: 'boolean',
              hint: 'On: phones that are emulators get no paid ads and their views and clicks are not billed. Test ads still show. Keep it on in production.',
            },
            {
              key: 'blockRootedDevices',
              label: 'Mark rooted or jailbroken phones invalid',
              kind: 'boolean',
              hint: 'Off (the default): they are only flagged and shown on the fraud page, because many real people in India use rooted phones. Turn on only if the fraud page shows abuse.',
            },
            {
              key: 'billAppIpMismatch',
              label: 'Bill app events from a new IP address',
              kind: 'boolean',
              hint: 'Phones move between Wi-Fi and mobile data, so an ad can be shown from one IP address and seen from another. On: such events are billed when it is the same app install, and flagged. Off: they are not billed.',
            },
            {
              key: 'maxAdRequestsPerInstallPerMinute',
              label: 'Ad requests per app install per minute',
              kind: 'int',
              hint: 'More than this from one install gets no ad for the rest of the minute.',
            },
            {
              key: 'maxClicksPerInstallPerHour',
              label: 'Clicks per app install per hour',
              kind: 'int',
              hint: 'Clicks above this from one install are not billed.',
            },
            {
              key: 'maxNewInstallsPerIpPerHour',
              label: 'New app installs per IP address per hour',
              kind: 'int',
              hint: 'Above this, the IP address gets no ads for the hour. Keep it high: many people in India share one mobile network IP address.',
            },
          ],
        },
        {
          title: 'Alerts',
          fields: [
            {
              key: 'ctrAlertPercent',
              label: 'Alert when a site’s CTR is above',
              kind: 'decimal',
              suffix: '%',
            },
            {
              key: 'ivtAlertPercent',
              label: 'Alert when invalid traffic is above',
              kind: 'decimal',
              suffix: '%',
            },
          ],
        },
      ],
    },
  };

const STATE_OPTIONS = INDIAN_STATES.map((state) => ({ value: state.code, label: state.name }));

function getPath(values: Values, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (current, key) =>
        current && typeof current === 'object' ? (current as Values)[key] : undefined,
      values,
    );
}

function setPath(values: Values, path: string, value: unknown): Values {
  const [head, ...rest] = path.split('.') as [string, ...string[]];
  if (!rest.length) return { ...values, [head]: value };
  const child = (values[head] && typeof values[head] === 'object' ? values[head] : {}) as Values;
  return { ...values, [head]: setPath(child, rest.join('.'), value) };
}

/** Company address: all parts empty → null (not set). */
function normaliseCompany(values: Values): Values {
  const address = values.address as Values | null | undefined;
  if (!address) return values;
  const filled = ['line1', 'city', 'pincode', 'line2'].some((key) => {
    const part = address[key];
    return typeof part === 'string' && part.trim() !== '';
  });
  if (!filled) return { ...values, address: null };
  const line2 =
    typeof address.line2 === 'string' && address.line2.trim() ? address.line2 : undefined;
  return {
    ...values,
    address: {
      line1: address.line1 ?? '',
      city: address.city ?? '',
      pincode: address.pincode ?? '',
      stateCode: values.stateCode ?? '',
      ...(line2 ? { line2 } : {}),
    },
  };
}

function FieldInput({
  field,
  value,
  onChange,
  error,
}: {
  field: Field;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string | undefined;
}) {
  const id = `setting-${field.key}`;
  const invalid = error ? true : undefined;
  const describedBy =
    [field.hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') ||
    undefined;
  let control: React.ReactNode;
  switch (field.kind) {
    case 'paise':
      control = (
        <RupeeInput
          id={id}
          value={value as number}
          onChange={(paise) => onChange(paise ?? 0)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
        />
      );
      break;
    case 'bps':
    case 'nullableBps':
      control = (
        <Input
          id={id}
          inputMode="decimal"
          aria-invalid={invalid}
          aria-describedby={describedBy}
          defaultValue={
            value === null || value === undefined ? '' : String((value as number) / 100)
          }
          onChange={(event) => {
            const text = event.target.value.trim();
            if (text === '' && field.kind === 'nullableBps') return onChange(null);
            onChange(Math.round(Number(text) * 100));
          }}
        />
      );
      break;
    case 'kb':
    case 'mb': {
      const unit = field.kind === 'kb' ? 1024 : 1024 * 1024;
      control = (
        <Input
          id={id}
          type="number"
          aria-invalid={invalid}
          aria-describedby={describedBy}
          defaultValue={String(Math.round((value as number) / unit))}
          onChange={(event) => onChange(Math.round(Number(event.target.value) * unit))}
        />
      );
      break;
    }
    case 'int':
    case 'decimal':
      control = (
        <Input
          id={id}
          type="number"
          step={field.kind === 'decimal' ? '0.1' : '1'}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          defaultValue={typeof value === 'number' ? String(value) : ''}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      );
      break;
    case 'boolean':
      control = (
        <Switch
          id={id}
          checked={value === true}
          onCheckedChange={onChange}
          aria-describedby={describedBy}
        />
      );
      break;
    case 'state':
      control = (
        <Combobox
          id={id}
          options={STATE_OPTIONS}
          value={(value as string | null) ?? undefined}
          onChange={(next) => onChange(next ?? null)}
          placeholder="Choose a state"
          aria-invalid={invalid}
          aria-describedby={describedBy}
        />
      );
      break;
    default:
      control = (
        <Input
          id={id}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          defaultValue={(value as string | null) ?? ''}
          onChange={(event) =>
            onChange(
              field.kind === 'nullableText' && !event.target.value.trim()
                ? null
                : field.key === 'gstin' || field.key === 'pan' || field.key.endsWith('Prefix')
                  ? event.target.value.toUpperCase()
                  : event.target.value,
            )
          }
        />
      );
  }
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {field.label}
        {(field.suffix ?? (field.kind === 'bps' || field.kind === 'nullableBps' ? '%' : null)) ? (
          <span className="ml-1 font-normal text-muted-foreground">({field.suffix ?? '%'})</span>
        ) : null}
      </Label>
      {control}
      {field.hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {field.hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function HistorySheet({
  settingKey,
  open,
  onOpenChange,
}: {
  settingKey: SettingKey;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const history = useQuery({
    queryKey: ['admin', 'settings', settingKey, 'history'],
    queryFn: () =>
      apiRequest<
        {
          version: number;
          before: Values | null;
          after: Values;
          note: string | null;
          changedBy: { name: string; email: string } | null;
          createdAt: string;
        }[]
      >(`/admin/settings/${settingKey}/history`),
    enabled: open,
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-[min(36rem,100%)]">
        <h2 className="text-lg">Change history</h2>
        {history.data?.length === 0 ? (
          <p className="text-sm text-muted-foreground">No changes yet.</p>
        ) : null}
        <ul className="space-y-4">
          {history.data?.map((row) => {
            const changed = Object.keys(row.after).filter(
              (key) => JSON.stringify(row.after[key]) !== JSON.stringify(row.before?.[key]),
            );
            return (
              <li key={row.version} className="rounded-control border p-3 text-sm">
                <p className="font-semibold">Version {row.version}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(row.createdAt)} · {row.changedBy?.name ?? 'System'}
                </p>
                {row.note ? <p className="mt-1">{row.note}</p> : null}
                <ul className="mt-2 space-y-0.5 font-mono text-xs">
                  {changed.map((key) => (
                    <li key={key}>
                      {key}: {JSON.stringify(row.before?.[key] ?? null)} →{' '}
                      {JSON.stringify(row.after[key])}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      </SheetContent>
    </Sheet>
  );
}

function GroupEditor({ group }: { group: SettingsGroup }) {
  const client = useQueryClient();
  const config = FIELDS[group.key];
  const [values, setValues] = useState<Values>(group.values as Values);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      apiRequest<SettingsGroup>(`/admin/settings/${group.key}`, {
        method: 'PUT',
        body: {
          version: group.version,
          values: group.key === 'company' ? normaliseCompany(values) : values,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      }),
    meta: { silent: true },
    onSuccess: () => {
      toast.success('Settings saved');
      setErrors({});
      setNote('');
      void client.invalidateQueries({ queryKey: ['admin', 'settings'] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.details.length) {
        setErrors(Object.fromEntries(error.details.map((detail) => [detail.path, detail.message])));
        toast.error('Some values are not valid');
      } else {
        toast.error(errorMessage(error));
      }
    },
  });
  const missing =
    group.key === 'company' ? missingInvoiceDetails(group.values as CompanySettings) : [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>
          Version {group.version}
          {group.updatedAt
            ? ` · saved ${formatDateTime(group.updatedAt)}${group.updatedBy ? ` by ${group.updatedBy.name}` : ''}`
            : ''}
        </span>
        <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
          <History /> History
        </Button>
      </div>
      {missing.length ? (
        <Alert tone="warning" title="Payments are closed">
          Fill in the company {missing.join(', ')} so GST invoices can be issued. Until then
          advertisers cannot add funds.
        </Alert>
      ) : null}
      {config.groups.map((section) => (
        <Card key={section.title}>
          <CardHeader>
            <CardTitle>{section.title}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {section.fields.map((field) => (
              <FieldInput
                key={field.key}
                field={field}
                value={getPath(values, field.key)}
                error={errors[field.key]}
                onChange={(next) => setValues((current) => setPath(current, field.key, next))}
              />
            ))}
          </CardContent>
        </Card>
      ))}
      <Card>
        <CardHeader>
          <CardDescription>Every save is kept in the history and the audit log.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Why are you changing this? (optional)"
            maxLength={500}
          />
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save changes'}
          </Button>
        </CardContent>
      </Card>
      <HistorySheet settingKey={group.key} open={historyOpen} onOpenChange={setHistoryOpen} />
    </div>
  );
}

/** Platform settings (ADM-05). */
export function AdminSettingsPage() {
  const groups = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => apiRequest<SettingsGroup[]>('/admin/settings'),
  });
  if (groups.isPending) return <PageSpinner />;
  if (!groups.data) return null;
  return (
    <>
      <PageHeader
        title="Platform settings"
        description="Business rules, company details and fraud rules. Changes apply within a minute."
      />
      <EmailSendingCard />
      <Tabs defaultValue="business">
        <TabsList>
          {groups.data.map((group) => (
            <TabsTrigger key={group.key} value={group.key}>
              {FIELDS[group.key].title}
            </TabsTrigger>
          ))}
        </TabsList>
        {groups.data.map((group) => (
          <TabsContent key={group.key} value={group.key}>
            <GroupEditor key={`${group.key}-${group.version}`} group={group} />
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}
