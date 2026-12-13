import {
  NATIVE_IMAGE_RULES,
  getAdSize,
  type AdBannerInfo,
  type AdCreativeInfo,
  type AdNativeInfo,
  type AdVideoInfo,
} from '@adspherio/shared';
import { ExternalLink } from 'lucide-react';

import { Alert } from '@/components/ui/feedback';
import { cn } from '@/lib/utils';

import { NativePreview } from './NativePreview';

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

/**
 * A native ad (NAT-01, plan 14 N6): the three layouts, the exact texts, and each image with its
 * size, for the advertiser and the review team.
 */
export function NativeAdPreview({ native }: { native: AdNativeInfo }) {
  const images = [
    { kind: 'image', image: native.image },
    { kind: 'squareImage', image: native.squareImage },
    { kind: 'logo', image: native.logo },
  ] as const;
  return (
    <div className="min-w-0 space-y-4">
      <NativePreview
        ad={{
          headline: native.headline,
          body: native.body,
          brandName: native.brandName,
          ctaLabel: native.ctaLabel,
          imageUrl: native.image.url,
          squareUrl: native.squareImage?.url ?? null,
          logoUrl: native.logo.url,
        }}
      />
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[120px_1fr]">
        <dt className="text-muted-foreground">Headline</dt>
        <dd className="break-words">{native.headline}</dd>
        <dt className="text-muted-foreground">Text</dt>
        <dd className="break-words">{native.body}</dd>
        <dt className="text-muted-foreground">Brand</dt>
        <dd className="break-words">{native.brandName}</dd>
        <dt className="text-muted-foreground">Button</dt>
        <dd>{native.ctaLabel}</dd>
      </dl>
      <ul className="flex flex-wrap gap-4">
        {images.map(({ kind, image }) =>
          image ? (
            <li key={kind}>
              <figure className="space-y-1">
                <img
                  src={image.url}
                  alt=""
                  className="h-20 w-auto max-w-40 rounded-control border bg-muted/40 object-contain"
                />
                <figcaption className="text-xs text-muted-foreground">
                  {NATIVE_IMAGE_RULES[kind].label}: {image.width}×{image.height} ·{' '}
                  {Math.ceil(image.bytes / 1024)} KB ·{' '}
                  <a
                    href={image.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline"
                  >
                    open
                    <span className="sr-only"> {NATIVE_IMAGE_RULES[kind].label.toLowerCase()}</span>
                  </a>
                </figcaption>
              </figure>
            </li>
          ) : (
            <li key={kind} className="text-xs text-muted-foreground">
              {NATIVE_IMAGE_RULES[kind].label}: none
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

/** Every creative of an ad: banners at real size, the video or the native ad, plus the landing page. */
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
      {creative.native ? <NativeAdPreview native={creative.native} /> : null}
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
