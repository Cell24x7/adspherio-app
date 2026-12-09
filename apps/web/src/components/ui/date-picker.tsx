import { format } from 'date-fns';
import { CalendarDays } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';

import { Button } from './button';
import { Calendar } from './calendar';
import { Input } from './input';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

interface DatePickerProps {
  value: Date | undefined;
  onChange: (value: Date | undefined) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Days before this cannot be picked. */
  fromDate?: Date;
  toDate?: Date;
  id?: string;
  className?: string;
  'aria-invalid'?: boolean;
}

/** One date (UI-04). Shown as "7 Dec 2026". */
export function DatePicker({
  value,
  onChange,
  placeholder = 'Pick a date',
  disabled,
  fromDate,
  toDate,
  id,
  className,
  ...aria
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-invalid={aria['aria-invalid']}
          className={cn(
            'h-10 w-full justify-start font-normal aria-invalid:border-destructive',
            !value && 'text-muted-foreground',
            className,
          )}
        >
          <CalendarDays />
          {value ? format(value, 'd MMM yyyy') : placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto">
        <Calendar
          mode="single"
          selected={value}
          onSelect={(day) => {
            onChange(day);
            setOpen(false);
          }}
          disabled={[
            ...(fromDate ? [{ before: fromDate }] : []),
            ...(toDate ? [{ after: toDate }] : []),
          ]}
          defaultMonth={value ?? fromDate}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Date and time (UI-04). Times are local (IST for Indian users). */
export function DateTimePicker({ value, onChange, ...rest }: DatePickerProps) {
  const time = value ? format(value, 'HH:mm') : '';
  const setDay = (day: Date | undefined) => {
    if (!day) return onChange(undefined);
    const next = new Date(day);
    next.setHours(value?.getHours() ?? 0, value?.getMinutes() ?? 0, 0, 0);
    onChange(next);
  };
  const setTime = (text: string) => {
    const [hours, minutes] = text.split(':').map(Number);
    const next = new Date(value ?? new Date());
    next.setHours(hours ?? 0, minutes ?? 0, 0, 0);
    onChange(next);
  };
  return (
    <div className="flex gap-2">
      <DatePicker {...rest} value={value} onChange={setDay} className="flex-1" />
      <Input
        type="time"
        aria-label="Time"
        value={time}
        onChange={(event) => setTime(event.target.value)}
        disabled={rest.disabled}
        className="w-32"
      />
    </div>
  );
}
