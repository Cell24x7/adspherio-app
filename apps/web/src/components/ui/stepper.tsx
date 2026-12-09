import { Check } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface Step {
  key: string;
  label: string;
}

/** Step wizard header (UI-04): done steps are ticked, the current one is blue. */
export function Stepper({
  steps,
  current,
  onStepClick,
}: {
  steps: readonly Step[];
  current: number;
  onStepClick?: (index: number) => void;
}) {
  return (
    <ol className="flex w-full items-center gap-2" aria-label="Progress">
      {steps.map((step, index) => {
        const done = index < current;
        const active = index === current;
        const clickable = Boolean(onStepClick) && done;
        return (
          <li
            key={step.key}
            className="flex flex-1 items-center gap-2"
            aria-current={active ? 'step' : undefined}
          >
            <button
              type="button"
              disabled={!clickable}
              onClick={() => onStepClick?.(index)}
              className={cn(
                'flex items-center gap-2 text-left text-sm',
                clickable && 'cursor-pointer hover:underline',
                !clickable && 'cursor-default',
              )}
            >
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
                  done && 'border-success bg-success text-white',
                  active && 'border-primary bg-primary text-primary-foreground',
                  !done && !active && 'border-input bg-card text-muted-foreground',
                )}
              >
                {done ? <Check className="size-4" /> : index + 1}
              </span>
              <span
                className={cn(
                  'hidden sm:inline',
                  active ? 'font-semibold text-brand-navy' : 'text-muted-foreground',
                )}
              >
                {step.label}
              </span>
            </button>
            {index < steps.length - 1 ? (
              <span className={cn('h-px flex-1', done ? 'bg-success' : 'bg-border')} />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
