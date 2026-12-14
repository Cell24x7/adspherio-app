import type { AppPlatform } from '@adspherio/shared';
import { Smartphone } from 'lucide-react';

import { APP_PLATFORM_LABELS } from '@adspherio/shared';
import { cn } from '@/lib/utils';

import { Badge } from './badge';

/**
 * An app's icon (our 128×128 copy of the store icon, plan 15 P5), or a phone outline when there is
 * none. Decorative: the app's name is always next to it. Fixed size, so nothing moves when it loads.
 */
export function AppIcon({
  src,
  size = 32,
  className,
}: {
  src: string | null | undefined;
  size?: number;
  className?: string;
}) {
  const box = { width: size, height: size };
  if (!src)
    return (
      <span
        aria-hidden="true"
        style={box}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-lg bg-brand-light-blue text-brand-blue',
          className,
        )}
      >
        <Smartphone className="size-1/2" />
      </span>
    );
  return (
    <img
      src={src}
      alt=""
      {...box}
      loading="lazy"
      decoding="async"
      className={cn('shrink-0 rounded-lg border object-cover', className)}
    />
  );
}

/** "Android" or "iOS" as a text badge (the colour is never the only signal). */
export function PlatformBadge({ platform }: { platform: AppPlatform }) {
  return <Badge variant="outline">{APP_PLATFORM_LABELS[platform]}</Badge>;
}
