import 'react-day-picker/style.css';

import type { ComponentProps } from 'react';
import { DayPicker } from 'react-day-picker';

import { cn } from '@/lib/utils';

/** Month calendar (react-day-picker) in brand colours. Weeks start on Monday (India). */
export function Calendar({ className, ...props }: ComponentProps<typeof DayPicker>) {
  return (
    <DayPicker
      weekStartsOn={1}
      showOutsideDays
      className={cn('adsp-calendar text-sm', className)}
      {...props}
    />
  );
}
