import { rupeesToPaise } from '@adspherio/shared/money';
import { useState, type ComponentProps } from 'react';

import { cn } from '@/lib/utils';

import { Input } from './input';

type InputProps = Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'>;

/** Paise to the text shown in the box ("1500" or "1500.50"). */
const toText = (value: number | null | undefined) =>
  value === null || value === undefined
    ? ''
    : value % 100 === 0
      ? String(value / 100)
      : (value / 100).toFixed(2);

/**
 * Amount in rupees (UI-04 money input). The value is whole paise (or null when empty); typing is
 * parsed as text with the shared parser, never with floats.
 */
export function RupeeInput({
  value,
  onChange,
  className,
  ...props
}: InputProps & { value: number | null | undefined; onChange: (paise: number | null) => void }) {
  const [text, setText] = useState(toText(value));
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    // The value changed from outside (for example a quick-amount button).
    setLastValue(value);
    const parsed = rupeesToPaise(text);
    if (!(parsed.ok && parsed.paise === value)) setText(toText(value));
  }
  return (
    <div className={cn('relative', className)}>
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
        ₹
      </span>
      <Input
        {...props}
        inputMode="decimal"
        value={text}
        className="pl-7 tabular-nums"
        onChange={(event) => {
          setText(event.target.value);
          const parsed = rupeesToPaise(event.target.value);
          const next = parsed.ok ? parsed.paise : null;
          setLastValue(next);
          onChange(next);
        }}
      />
    </div>
  );
}
