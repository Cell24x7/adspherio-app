import { format } from 'date-fns';
import { CalendarRange } from 'lucide-react';
import { useState } from 'react';
import type { DateRange } from 'react-day-picker';

import { cn } from '@/lib/utils';

import { Button } from './button';
import { Calendar } from './calendar';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

/** A date range as IST day keys `YYYY-MM-DD` (what report APIs take). */
export interface DayRange {
  from: string;
  to: string;
}

export const RANGE_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'last7', label: 'Last 7 days' },
  { key: 'last30', label: 'Last 30 days' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'lastMonth', label: 'Last month' },
] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number]['key'];

const IST_OFFSET_MS = 330 * 60_000;
/** IST calendar day of an instant, as YYYY-MM-DD. */
export function istDay(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
function shiftDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The range for a preset, in IST (UI-04). "Last 7 days" includes today. */
export function presetRange(preset: RangePreset, now = new Date()): DayRange {
  const today = istDay(now);
  const [year, month] = today.split('-').map(Number) as [number, number];
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const day = shiftDays(today, -1);
      return { from: day, to: day };
    }
    case 'last7':
      return { from: shiftDays(today, -6), to: today };
    case 'last30':
      return { from: shiftDays(today, -29), to: today };
    case 'thisMonth':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'lastMonth': {
      const first = new Date(Date.UTC(year, month - 2, 1));
      const last = new Date(Date.UTC(year, month - 1, 0));
      return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
    }
  }
}

const toDate = (day: string) => new Date(`${day}T00:00:00`);
const toKey = (date: Date) => format(date, 'yyyy-MM-dd');
const label = (range: DayRange) =>
  range.from === range.to
    ? format(toDate(range.from), 'd MMM yyyy')
    : `${format(toDate(range.from), 'd MMM')} – ${format(toDate(range.to), 'd MMM yyyy')}`;

/** Date range with presets (UI-04): today, yesterday, last 7 / 30 days, this / last month, custom. */
export function DateRangePicker({
  value,
  onChange,
  className,
  maxDate = new Date(),
}: {
  value: DayRange;
  onChange: (value: DayRange) => void;
  className?: string;
  maxDate?: Date;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>();
  const active = RANGE_PRESETS.find((preset) => {
    const range = presetRange(preset.key);
    return range.from === value.from && range.to === value.to;
  });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDraft(next ? { from: toDate(value.from), to: toDate(value.to) } : undefined);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn('h-10 justify-start font-normal', className)}
        >
          <CalendarRange />
          {active ? `${active.label} · ` : ''}
          {label(value)}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex w-auto flex-col gap-3 sm:flex-row" align="end">
        <div className="flex flex-row flex-wrap gap-1 sm:w-36 sm:flex-col">
          {RANGE_PRESETS.map((preset) => (
            <Button
              key={preset.key}
              type="button"
              size="sm"
              variant={active?.key === preset.key ? 'secondary' : 'ghost'}
              className="justify-start"
              onClick={() => {
                onChange(presetRange(preset.key));
                setOpen(false);
              }}
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <div className="space-y-2">
          <Calendar
            mode="range"
            numberOfMonths={2}
            selected={draft}
            onSelect={setDraft}
            disabled={{ after: maxDate }}
            defaultMonth={draft?.from}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!draft?.from}
              onClick={() => {
                if (!draft?.from) return;
                onChange({ from: toKey(draft.from), to: toKey(draft.to ?? draft.from) });
                setOpen(false);
              }}
            >
              Apply
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
