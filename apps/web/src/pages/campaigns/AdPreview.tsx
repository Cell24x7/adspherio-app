import {
  getAdSize,
  type AdBannerInfo,
  type AdCreativeInfo,
  type AdVideoInfo,
} from '@adspherio/shared';
import { ExternalLink } from 'lucide-react';

import { Alert } from '@/components/ui/feedback';
import { cn } from '@/lib/utils';

/** One banner at its real size, scrollable on small screens (CRE-01 "preview at real size"). */
export function BannerPreview({ banner, className }: { banner: AdBannerInfo; className?: string }) {
  const size = getAdSize(banner.size);
  return (
    <figure className={cn('min-w-0 space-y-1', className)}>
      <figcaption className="text-xs text-muted-foreground">
        {banner.width}×{banner.height}
        {size ? ` · ${size.name}` : ''} · {Math.ceil(banner.bytes / 1024)} KB
      </figcaption>
      <div className="max-w-full overflow-x-auto rounded-control border bg-muted/40 p-2">
        <img
          src={banner.url}
          width={banner.width}
          height={banner.height}
          alt=""
          className="block max-w-none"
          style={{ width: banner.width, height: banner.height }}
        />
      </div>
    </figure>
  );
}

/** The video in a player with its poster, and the checks the server made (CRE-02). */
export function VideoPreview({ video }: { video: AdVideoInfo }) {
  return (
    <div className="space-y-2">
      {video.processing === 'pending' ? (
        <Alert tone="info" title="Checking the video">
          We are checking the length, size and format, and making a poster image. This takes about a
          minute.
        </Alert>
      ) : null}
      {video.processing === 'failed' ? (
        <Alert tone="error" title="This video cannot be used">
          {video.processingError ?? 'Upload another video.'}
        </Alert>
      ) : null}
      <video
        src={video.transcodedUrl ?? video.url}
        poster={video.posterUrl ?? undefined}
        controls
        preload="metadata"
        className="max-h-80 w-full max-w-xl rounded-control border bg-black"
      />
      <p className="text-xs text-muted-foreground">
        {[
          video.durationMs ? `${(video.durationMs / 1000).toFixed(1)} s` : null,
          video.width && video.height ? `${video.width}×${video.height}` : null,
          video.aspectRatio,
          video.skippable
            ? `Skippable after ${String(video.skipAfterSeconds ?? 5)} s`
            : 'Not skippable',
          video.ctaText ? `Button: “${video.ctaText}”` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {video.companionBanner ? (
        <div className="space-y-1">
          <p className="text-xs font-medium">Shown if the video cannot play</p>
          <BannerPreview banner={video.companionBanner} />
        </div>
      ) : null}
    </div>
  );
}

/** Every creative of an ad: banners at real size or the video, plus the landing page. */
export function CreativePreview({ creative }: { creative: AdCreativeInfo }) {
  return (
    <div className="min-w-0 space-y-4">
      {creative.banners.length ? (
        <div className="flex flex-wrap gap-4">
          {creative.banners.map((banner) => (
            <BannerPreview key={banner.key} banner={banner} />
          ))}
        </div>
      ) : null}
      {creative.video ? <VideoPreview video={creative.video} /> : null}
      <p className="flex min-w-0 items-center gap-1 text-sm">
        <span className="shrink-0 text-muted-foreground">Landing page:</span>
        <a
          href={creative.landingUrl}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="truncate text-primary hover:underline"
        >
          {creative.landingUrl}
        </a>
        <ExternalLink className="size-3 shrink-0" />
      </p>
    </div>
  );
}
