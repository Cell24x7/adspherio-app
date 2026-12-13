import {
  MAX_CAMPAIGN_INTERESTS,
  DAY_NAMES,
  DAY_PART_PRESETS,
  dayPartsFromGrid,
  describeDayParts,
  geoRuleKey,
  gridFromDayParts,
  gridFromPreset,
  gridIsEmpty,
  type DayHourGrid,
  type DayPart,
  type GeoRule,
} from '@adspherio/shared';
import { MapPin, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { MultiSelect } from '@/components/ui/combobox';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MapPicker, type RadiusPin } from '@/components/ui/map-picker';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import {
  DEVICE_OPTIONS,
  GEO_LEVEL_LABELS,
  OS_OPTIONS,
  TARGET_LANGUAGE_OPTIONS,
  describeGeo,
  useCampaignLimits,
} from '@/lib/campaigns';
import { INTEREST_OPTIONS, interestNames, interestTargetingOn } from '@/lib/interests';
import { cn } from '@/lib/utils';

export interface TargetingValue {
  geoInclude: GeoRule[];
  geoExclude: GeoRule[];
  devices: string[];
  os: string[];
  languages: string[];
  dayParts: DayPart[];
  frequencyCap: { count: number; periodHours: 24 | 168 } | null;
  /** Page interests, include only (INT-02); empty = every page. */
  interests: string[];
}

export const EMPTY_TARGETING: TargetingValue = {
  geoInclude: [],
  geoExclude: [],
  devices: [],
  os: [],
  languages: [],
  dayParts: [],
  frequencyCap: null,
  interests: [],
};

interface GeoOption {
  level: 'country' | 'state' | 'city' | 'pincode';
  code: string;
  label: string;
  detail: string | null;
  lat: number | null;
  lng: number | null;
}

/** Typeahead over our own location data (GEO-01). */
function GeoSearch({
  level,
  onPick,
  placeholder,
}: {
  level: 'country' | 'state' | 'city' | 'pincode';
  onPick: (option: GeoOption) => void;
  placeholder: string;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<GeoOption[]>([]);
  const minLength = level === 'pincode' ? 2 : level === 'city' ? 2 : 0;
  const active = q.trim().length >= Math.max(minLength, level === 'city' ? 1 : 0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const path =
        level === 'country'
          ? 'countries'
          : level === 'state'
            ? 'states'
            : level === 'city'
              ? 'cities'
              : 'pincodes';
      apiRequest<GeoOption[]>(`/geo/${path}`, {
        query: { q: q.trim() || undefined, ...(level === 'state' ? { country: 'IN' } : {}) },
        signal: controller.signal,
      }).then(setResults, () => undefined);
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, level, active]);
  const [focused, setFocused] = useState(false);
  const visible = active || level === 'country' || level === 'state' ? results : [];
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={q}
        onChange={(event) => setQ(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        placeholder={placeholder}
        className="pl-9"
        aria-label={placeholder}
        inputMode={level === 'pincode' ? 'numeric' : undefined}
      />
      {focused && visible.length ? (
        <ul className="absolute z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-control border bg-card text-sm shadow-md">
          {visible.map((option) => (
            <li key={option.code}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left hover:bg-accent"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onPick(option);
                  setQ('');
                  setResults([]);
                }}
              >
                <span className="font-medium">{option.label}</span>
                {option.detail ? (
                  <span className="block text-xs text-muted-foreground">{option.detail}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function PincodePaste({ onAdd }: { onAdd: (rules: GeoRule[]) => void }) {
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function check() {
    const pincodes = [...new Set(text.match(/\b\d{6}\b/g) ?? [])];
    if (pincodes.length === 0) {
      setError('Paste 6-digit pincodes, separated by commas, spaces or new lines.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await apiRequest<{ valid: GeoOption[]; invalid: string[] }>(
        '/geo/pincodes/check',
        { method: 'POST', body: { pincodes: pincodes.slice(0, 1_000) } },
      );
      onAdd(
        result.valid.map((option) => ({
          level: 'pincode',
          code: option.code,
          label: option.label,
        })),
      );
      setInvalid(result.invalid);
      setText(result.invalid.join(', '));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <Textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={3}
        placeholder="411001, 411002, 560034…"
        aria-label="Pincodes"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void check()}
          disabled={busy}
        >
          {busy ? 'Checking…' : 'Check and add'}
        </Button>
        <span className="text-xs text-muted-foreground">Up to 1,000 at a time.</span>
      </div>
      {invalid.length ? (
        <p className="text-sm text-destructive">
          Not found: {invalid.join(', ')}. Check these pincodes.
        </p>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

function RuleChips({
  rules,
  tone,
  onRemove,
}: {
  rules: GeoRule[];
  tone: 'include' | 'exclude';
  onRemove: (rule: GeoRule) => void;
}) {
  if (rules.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {rules.map((rule) => (
        <li
          key={geoRuleKey(rule)}
          className={cn(
            'flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs',
            tone === 'include'
              ? 'border-primary/30 bg-primary/5 text-brand-navy'
              : 'border-destructive/30 bg-destructive/5 text-destructive',
          )}
        >
          <span className="text-muted-foreground">{GEO_LEVEL_LABELS[rule.level]}:</span>
          {rule.level === 'radius' ? `${rule.label}` : rule.label}
          <button
            type="button"
            aria-label={`Remove ${rule.label}`}
            onClick={() => onRemove(rule)}
            className="ml-0.5 rounded-full p-0.5 hover:bg-black/5"
          >
            <X className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Our own place search for the radius map (no outside geocoder, plan 06 A13). */
async function searchOwnPlaces(query: string, signal: AbortSignal) {
  const [cities, pins] = await Promise.all([
    apiRequest<GeoOption[]>('/geo/cities', { query: { q: query, country: 'IN' }, signal }),
    /^\d{2,6}$/.test(query.trim())
      ? apiRequest<GeoOption[]>('/geo/pincodes', { query: { q: query }, signal })
      : Promise.resolve([]),
  ]);
  return [...pins, ...cities]
    .filter((option) => option.lat !== null && option.lng !== null)
    .map((option) => ({ label: option.label, lat: option.lat!, lng: option.lng! }));
}

/** Location targeting (GEO-03): include and exclude at every level, chips and a summary. */
export function GeoEditor({
  include,
  exclude,
  onChange,
}: {
  include: GeoRule[];
  exclude: GeoRule[];
  onChange: (include: GeoRule[], exclude: GeoRule[]) => void;
}) {
  const [mode, setMode] = useState<'include' | 'exclude'>('include');
  const list = mode === 'include' ? include : exclude;
  const setList = (next: GeoRule[]) =>
    mode === 'include' ? onChange(next, exclude) : onChange(include, next);
  const add = (rules: GeoRule[]) => {
    const used = new Set([...include, ...exclude].map(geoRuleKey));
    setList([...list, ...rules.filter((rule) => !used.has(geoRuleKey(rule)))]);
  };
  const pick = (option: GeoOption) =>
    add([{ level: option.level, code: option.code, label: option.label }]);
  const pins: RadiusPin[] = list.flatMap((rule) =>
    rule.level === 'radius'
      ? [{ lat: rule.center.lat, lng: rule.center.lng, radiusKm: rule.radiusKm, label: rule.label }]
      : [],
  );
  const setPins = (next: RadiusPin[]) =>
    setList([
      ...list.filter((rule) => rule.level !== 'radius'),
      ...next.map((pin) => ({
        level: 'radius' as const,
        center: { lat: pin.lat, lng: pin.lng },
        radiusKm: pin.radiusKm,
        label: `${pin.label ?? `${pin.lat.toFixed(3)}, ${pin.lng.toFixed(3)}`} + ${pin.radiusKm.toString()} km`,
      })),
    ]);
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-control border p-1" role="radiogroup" aria-label="Add to">
        {(['include', 'exclude'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            onClick={() => setMode(value)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              mode === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
            )}
          >
            {value === 'include' ? 'Show ads in' : 'Do not show in'}
          </button>
        ))}
      </div>
      <Tabs defaultValue="city">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="country">Country</TabsTrigger>
          <TabsTrigger value="state">State</TabsTrigger>
          <TabsTrigger value="city">City</TabsTrigger>
          <TabsTrigger value="pincode">Pincode</TabsTrigger>
          <TabsTrigger value="radius">Radius</TabsTrigger>
        </TabsList>
        <TabsContent value="country">
          <GeoSearch level="country" onPick={pick} placeholder="Search a country" />
        </TabsContent>
        <TabsContent value="state">
          <GeoSearch level="state" onPick={pick} placeholder="Search an Indian state or UT" />
        </TabsContent>
        <TabsContent value="city">
          <GeoSearch level="city" onPick={pick} placeholder="Search a city (for example Pune)" />
        </TabsContent>
        <TabsContent value="pincode" className="space-y-3">
          <GeoSearch level="pincode" onPick={pick} placeholder="Search a pincode" />
          <p className="text-xs text-muted-foreground">Or paste many at once:</p>
          <PincodePaste onAdd={add} />
        </TabsContent>
        <TabsContent value="radius">
          <MapPicker
            value={pins}
            onChange={setPins}
            height={320}
            searchPlaces={searchOwnPlaces}
            searchPlaceholder="Search a city or pincode (for example Pune or 411001)"
          />
        </TabsContent>
      </Tabs>

      <div className="space-y-2 rounded-control border bg-muted/30 p-3">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <MapPin className="size-4 text-brand-orange" /> {describeGeo(include, exclude)}
        </p>
        <RuleChips
          rules={include}
          tone="include"
          onRemove={(rule) =>
            onChange(
              include.filter((r) => r !== rule),
              exclude,
            )
          }
        />
        <RuleChips
          rules={exclude}
          tone="exclude"
          onRemove={(rule) =>
            onChange(
              include,
              exclude.filter((r) => r !== rule),
            )
          }
        />
      </div>
      <Alert tone="info">
        Locations come from the visitor’s internet address. Country, state and city are usually
        right; pincode and radius targeting is approximate (often city level). Exact location comes
        with the mobile SDK later. Location data © GeoNames (CC BY 4.0).
      </Alert>
    </div>
  );
}

/** 7 × 24 grid in IST with presets (TGT-03). */
export function DayPartEditor({
  value,
  onChange,
}: {
  value: DayPart[];
  onChange: (value: DayPart[]) => void;
}) {
  const [grid, setGrid] = useState<DayHourGrid>(() => gridFromDayParts(value));
  const empty = gridIsEmpty(grid);
  const update = (next: DayHourGrid) => {
    setGrid(next);
    if (!gridIsEmpty(next)) onChange(dayPartsFromGrid(next));
  };
  const toggle = (day: number, hour: number) =>
    update(grid.map((row, d) => (d === day ? row.map((on, h) => (h === hour ? !on : on)) : row)));
  const toggleDay = (day: number) => {
    const allOn = grid[day]!.every(Boolean);
    update(grid.map((row, d) => (d === day ? row.map(() => !allOn) : row)));
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {DAY_PART_PRESETS.map((preset) => (
          <Button
            key={preset.key}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => update(gridFromPreset(preset))}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table
          className="border-separate border-spacing-0.5 text-[10px]"
          aria-label="Days and hours (IST)"
        >
          <thead>
            <tr>
              <th />
              {Array.from({ length: 24 }, (_, hour) => (
                <th key={hour} className="w-5 font-normal text-muted-foreground">
                  {hour % 3 === 0 ? hour : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, day) => (
              <tr key={day}>
                <th className="pr-1 text-left">
                  <button
                    type="button"
                    className="text-xs font-medium hover:underline"
                    onClick={() => toggleDay(day)}
                  >
                    {DAY_NAMES[day]}
                  </button>
                </th>
                {row.map((on, hour) => (
                  <td key={hour}>
                    <button
                      type="button"
                      aria-label={`${DAY_NAMES[day] ?? ''} ${hour.toString()}:00`}
                      aria-pressed={on}
                      onClick={() => toggle(day, hour)}
                      className={cn(
                        'block size-5 rounded-sm border',
                        on ? 'border-primary bg-primary' : 'bg-card',
                      )}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {empty ? (
        <p className="text-sm text-destructive">
          Choose at least one hour, or pick “All day, every day”.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {describeDayParts(dayPartsFromGrid(grid))} (India time)
        </p>
      )}
    </div>
  );
}

/**
 * Interests of the page (INT-02, plan 14 I8): include only, up to 10, optional. While interest
 * targeting is switched off (S7) nothing can be added, and a saved list can be removed.
 */
export function InterestsField({
  value,
  onChange,
}: {
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const limits = useCampaignLimits();
  const on = interestTargetingOn(limits.data);
  return (
    <section className="space-y-2" aria-labelledby="targeting-interests-label">
      <h3 className="text-base">
        <Label
          id="targeting-interests-label"
          htmlFor={on ? 'targeting-interests' : undefined}
          className="text-base font-semibold"
        >
          Interests <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
      </h3>
      <p id="targeting-interests-hint" className="text-xs text-muted-foreground">
        Show the ads only on pages about these topics. We read the topic from the page and the
        website, never from the person. Empty = pages about any topic. Up to{' '}
        {MAX_CAMPAIGN_INTERESTS.toString()}.
      </p>
      {on ? (
        <MultiSelect
          id="targeting-interests"
          aria-describedby="targeting-interests-hint"
          options={INTEREST_OPTIONS}
          value={value}
          onChange={onChange}
          max={MAX_CAMPAIGN_INTERESTS}
          placeholder="Pages about any topic"
          searchPlaceholder="Search interests (English or Hindi)"
        />
      ) : value.length ? (
        <Alert tone="warning" title="Interest targeting is switched off for now">
          <p>
            Campaigns that list interests ({interestNames(value)}) do not show until it is back on.
            Remove them to show the ads on pages about any topic.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-2"
            aria-describedby="targeting-interests-hint"
            onClick={() => onChange([])}
          >
            Remove interests
          </Button>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">
          Interest targeting is switched off for now. The ads show on pages about any topic.
        </p>
      )}
    </section>
  );
}

/** All targeting choices of step 5 (GEO-03, TGT-01..04, INT-02). */
export function TargetingEditor({
  value,
  onChange,
}: {
  value: TargetingValue;
  onChange: (value: TargetingValue) => void;
}) {
  const set = (patch: Partial<TargetingValue>) => onChange({ ...value, ...patch });
  const toggleIn = (list: string[], item: string) =>
    list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item];
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h3 className="text-base">Location</h3>
        <GeoEditor
          include={value.geoInclude}
          exclude={value.geoExclude}
          onChange={(geoInclude, geoExclude) => set({ geoInclude, geoExclude })}
        />
      </section>
      <section className="grid gap-6 md:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-base">Devices</h3>
          <div className="flex flex-wrap gap-4">
            {DEVICE_OPTIONS.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={value.devices.includes(option.value)}
                  onCheckedChange={() => set({ devices: toggleIn(value.devices, option.value) })}
                />
                {option.label}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">None ticked = every device.</p>
        </div>
        <div className="space-y-2">
          <h3 className="text-base">Operating systems</h3>
          <div className="flex flex-wrap gap-4">
            {OS_OPTIONS.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={value.os.includes(option.value)}
                  onCheckedChange={() => set({ os: toggleIn(value.os, option.value) })}
                />
                {option.label}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">None ticked = every system.</p>
        </div>
      </section>
      <section className="space-y-2">
        <h3 className="text-base">Languages</h3>
        <MultiSelect
          options={TARGET_LANGUAGE_OPTIONS}
          value={value.languages}
          onChange={(languages) => set({ languages })}
          placeholder="Every language"
        />
        <p className="text-xs text-muted-foreground">From the visitor’s browser language.</p>
      </section>
      <InterestsField value={value.interests} onChange={(interests) => set({ interests })} />
      <section className="space-y-2">
        <h3 className="text-base">Days and hours</h3>
        <DayPartEditor value={value.dayParts} onChange={(dayParts) => set({ dayParts })} />
      </section>
      <section className="space-y-3">
        <h3 className="text-base">Frequency cap</h3>
        <label className="flex items-center gap-3 text-sm">
          <Switch
            checked={value.frequencyCap !== null}
            onCheckedChange={(on) =>
              set({ frequencyCap: on ? { count: 3, periodHours: 24 } : null })
            }
          />
          Limit how often one person sees this campaign
        </label>
        {value.frequencyCap ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            At most
            <Input
              type="number"
              min={1}
              max={100}
              className="w-20"
              aria-label="Impressions per person"
              value={value.frequencyCap.count}
              onChange={(event) =>
                set({
                  frequencyCap: {
                    count: Math.max(1, Math.min(100, Number(event.target.value) || 1)),
                    periodHours: value.frequencyCap!.periodHours,
                  },
                })
              }
            />
            times per
            <select
              className="h-9 rounded-control border bg-card px-2"
              aria-label="Period"
              value={value.frequencyCap.periodHours}
              onChange={(event) =>
                set({
                  frequencyCap: {
                    count: value.frequencyCap!.count,
                    periodHours: Number(event.target.value) === 168 ? 168 : 24,
                  },
                })
              }
            >
              <option value={24}>day</option>
              <option value={168}>week</option>
            </select>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          People are told apart by a browser id or their internet address, so the count is
          approximate.
        </p>
      </section>
    </div>
  );
}
