import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** tailwind-merge that knows our custom radius tokens (so `rounded-card` replaces `rounded-md`). */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      rounded: [{ rounded: ['control', 'card'] }],
      shadow: [{ shadow: ['card'] }],
      'font-family': [{ font: ['heading', 'sans'] }],
    },
  },
});

/** Joins class names and resolves Tailwind conflicts (last one wins). Used by every component. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
