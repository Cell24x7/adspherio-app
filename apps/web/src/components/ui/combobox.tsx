import { Check, ChevronsUpDown, X } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';

import { Badge } from './badge';
import { Button } from './button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from './command';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface ComboboxOption {
  value: string;
  label: string;
  /** Extra words that should match the search (for example a state code). */
  keywords?: string[];
  disabled?: boolean;
  /** Second line under the label, for example the Hindi name of an interest. */
  description?: string;
  /** Language of `description` when it differs from the page (for screen readers), e.g. `hi`. */
  descriptionLang?: string;
}

interface BaseProps {
  options: readonly ComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

/** The label of an option, with its second line when it has one. */
function OptionText({ option }: { option: ComboboxOption }) {
  if (!option.description) return <>{option.label}</>;
  return (
    <span className="flex min-w-0 flex-col">
      <span>{option.label}</span>
      <span className="text-xs text-muted-foreground" lang={option.descriptionLang}>
        {option.description}
      </span>
    </span>
  );
}

/** Searchable single select (UI-04). */
export function Combobox({
  options,
  value,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  emptyText = 'Nothing found',
  disabled,
  id,
  className,
  ...aria
}: BaseProps & { value: string | undefined; onChange: (value: string | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={aria['aria-invalid']}
          aria-describedby={aria['aria-describedby']}
          disabled={disabled}
          className={cn(
            'h-10 w-full justify-between font-normal aria-invalid:border-destructive',
            !selected && 'text-muted-foreground',
            className,
          )}
        >
          <span className="truncate">{selected?.label ?? placeholder}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  keywords={[option.label, ...(option.keywords ?? [])]}
                  disabled={option.disabled}
                  onSelect={() => {
                    onChange(option.value === value ? undefined : option.value);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn(
                      'size-4 text-primary',
                      option.value === value ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                  <OptionText option={option} />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Searchable multi-select with chips (UI-04). */
export function MultiSelect({
  options,
  value,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  emptyText = 'Nothing found',
  disabled,
  id,
  className,
  max,
  ...aria
}: BaseProps & { value: readonly string[]; onChange: (value: string[]) => void; max?: number }) {
  const [open, setOpen] = useState(false);
  const selected = new Set(value);
  const toggle = (optionValue: string) => {
    if (selected.has(optionValue)) onChange(value.filter((item) => item !== optionValue));
    else if (!max || value.length < max) onChange([...value, optionValue]);
  };
  const labelOf = (optionValue: string) =>
    options.find((option) => option.value === optionValue)?.label ?? optionValue;
  /** At the maximum, only chosen options can be clicked (to remove them). */
  const full = Boolean(max && value.length >= max);
  return (
    <div className={cn('space-y-2', className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={aria['aria-invalid']}
            aria-describedby={aria['aria-describedby']}
            disabled={disabled}
            className="h-10 w-full justify-between font-normal text-muted-foreground aria-invalid:border-destructive"
          >
            <span className="truncate">
              {value.length
                ? `${value.length.toString()} selected${max ? ` (at most ${max.toString()})` : ''}`
                : placeholder}
            </span>
            <ChevronsUpDown className="opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0">
          <Command>
            <CommandInput placeholder={searchPlaceholder} />
            <CommandList>
              <CommandEmpty>{emptyText}</CommandEmpty>
              <CommandGroup>
                {options.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={option.value}
                    keywords={[option.label, ...(option.keywords ?? [])]}
                    disabled={option.disabled || (full && !selected.has(option.value))}
                    onSelect={() => toggle(option.value)}
                  >
                    <span
                      className={cn(
                        'flex size-4 items-center justify-center rounded-[4px] border',
                        selected.has(option.value)
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-input',
                      )}
                    >
                      {selected.has(option.value) ? <Check className="size-3" /> : null}
                    </span>
                    <OptionText option={option} />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((item) => (
            <Badge key={item} variant="default" className="pr-1">
              {labelOf(item)}
              <button
                type="button"
                aria-label={`Remove ${labelOf(item)}`}
                className="rounded-full p-0.5 hover:bg-brand-blue/10"
                onClick={() => toggle(item)}
                disabled={disabled}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}
