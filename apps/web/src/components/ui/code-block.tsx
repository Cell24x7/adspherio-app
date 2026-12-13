import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';

import { cn } from '@/lib/utils';

import { Button } from './button';

/** Copies text to the clipboard; `copied` is true for 2 seconds afterwards. */
export function useCopy(): { copied: boolean; copy: (text: string) => Promise<void> } {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  return {
    copied,
    copy: async (text) => {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    },
  };
}

/** Code with a copy button (UI-04), for the ad tag and DNS records. */
export function CodeBlock({
  code,
  label,
  className,
  copyLabel = 'Copy code',
}: {
  code: string;
  label?: string;
  className?: string;
  /** Name of the copy button for screen readers, when a page has several blocks. */
  copyLabel?: string;
}) {
  const { copied, copy } = useCopy();
  return (
    <div className={cn('overflow-hidden rounded-card border bg-brand-navy text-white', className)}>
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-xs text-white/70">
        <span>{label ?? 'Code'}</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 text-white hover:bg-white/10"
          onClick={() => void copy(code)}
          aria-label={copied ? 'Copied' : copyLabel}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}
