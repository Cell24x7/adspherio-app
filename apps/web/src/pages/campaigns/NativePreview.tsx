/**
 * Native ad previews (NAT-01, NAT-02; plan 14 N6, N11, N12). The cards are drawn the way the ad
 * tag draws them (`packages/ad-tag/src/native.ts`): the same class names and base styles inside a
 * shadow root, then the publisher's sanitised CSS, then the label rule in its own style element,
 * which always wins. Font and
 * text colour come from a sample host page around it. Text goes in as React text, never as HTML.
 */
import type { NativeLabel, NativeLayout } from '@adspherio/shared';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { sampleImage } from '@/lib/native';
import { NATIVE_LAYOUT_LABELS } from '@/lib/sites';
import { cn } from '@/lib/utils';

/** One card's content. */
export interface NativeCardContent {
  headline: string;
  body: string;
  brandName: string;
  ctaLabel: string;
  /** 1200×628 image (or its small copy). */
  imageUrl: string;
  /** 1:1 image for the side card; the main image is used when there is none. */
  squareUrl: string | null;
  logoUrl: string;
}

// Kept in step with BASE and LABEL in packages/ad-tag/src/native.ts (test/native.test.tsx checks).
const BASE =
  '.adsp-unit{display:block;font:inherit;color:inherit;text-align:left}' +
  '.adsp-heading{display:block;font-weight:700;margin:0 0 8px}' +
  '.adsp-list{display:grid;gap:16px}' +
  '.adsp-content_recommendation .adsp-list{grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}' +
  '.adsp-card{display:block;min-width:0}' +
  '.adsp-link{display:block;position:relative;z-index:1;color:inherit;text-decoration:none}' +
  '.adsp-img{display:block;width:100%;height:auto;aspect-ratio:1200/628;object-fit:cover;border:0;border-radius:4px}' +
  '.adsp-side_card .adsp-link{display:flex;gap:10px;align-items:flex-start}' +
  '.adsp-side_card .adsp-img{width:96px;height:96px;aspect-ratio:1;flex:none}' +
  '.adsp-text{display:block;min-width:0}' +
  '.adsp-brand{display:flex;align-items:center;gap:6px;margin:6px 0 2px;font-size:.85em}' +
  '.adsp-logo{width:20px;height:20px;border-radius:4px}' +
  '.adsp-title{display:block;font-weight:700;line-height:1.3;color:var(--adsp-link,inherit)}' +
  '.adsp-body{display:block;margin:2px 0 6px;font-size:.92em}' +
  '.adsp-cta{display:inline-block;padding:3px 10px;border:1px solid;border-radius:4px;font-size:.85em;font-weight:600;color:var(--adsp-link,inherit)}' +
  '.adsp-content_recommendation .adsp-body,.adsp-content_recommendation .adsp-cta{display:none}';

/** The label's own style element, always after the publisher's CSS (N12). */
const LABEL =
  '.adsp-label{all:initial!important;display:inline-block!important;position:relative!important;' +
  'z-index:2!important;visibility:visible!important;opacity:1!important;transform:none!important;' +
  'filter:none!important;box-sizing:border-box!important;margin:0 0 4px!important;' +
  'padding:1px 6px!important;border-radius:3px!important;background:#fff!important;' +
  'color:#5f6368!important;font:400 11px/16px system-ui,sans-serif!important;' +
  'text-decoration:none!important;white-space:nowrap!important}' +
  '.adsp-label a{all:initial!important;color:#5f6368!important;font:inherit!important;' +
  'text-decoration:none!important;cursor:pointer!important;visibility:visible!important}';

/** Sample host page: dark text on white, a serif font and a blue link colour (≥ 4.5:1). */
const HOST_STYLE: CSSProperties = {
  fontFamily: 'Georgia, "Times New Roman", serif',
  color: '#1f2937',
  backgroundColor: '#ffffff',
};
const HOST_LINK = '#1d4ed8';

const WIDTHS: Record<NativeLayout, string> = {
  in_feed: 'max-w-[560px]',
  content_recommendation: 'max-w-[640px]',
  side_card: 'max-w-[320px]',
};

/** Renders children into an open shadow root on a div, like the tag does. */
function ShadowHost({ children, className }: { children: ReactNode; className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host?.attachShadow) return;
    setRoot(host.shadowRoot ?? host.attachShadow({ mode: 'open' }));
  }, []);
  return (
    <div ref={hostRef} className={className} data-native-preview="">
      {root ? createPortal(children, root) : null}
    </div>
  );
}

/** The cards of one native unit, as the tag draws them. */
export function NativeUnitRender({
  layout,
  label,
  title,
  css,
  cards,
}: {
  layout: NativeLayout;
  label: NativeLabel;
  title?: string | null;
  /** Sanitised CSS only (the output of `sanitiseNativeCss`). */
  css?: string | null;
  cards: readonly NativeCardContent[];
}) {
  return (
    <ShadowHost className="min-h-24">
      <style>{`${BASE}${css ?? ''}`}</style>
      <style>{LABEL}</style>
      <div
        className={`adsp-unit adsp-${layout}`}
        style={{ '--adsp-link': HOST_LINK } as CSSProperties}
      >
        {title ? <div className="adsp-heading">{title}</div> : null}
        <div className="adsp-list">
          {cards.map((card, index) => (
            <div className="adsp-card" key={`${card.headline}-${index.toString()}`}>
              <div className="adsp-label">
                {label === 'ad' ? 'Ad' : 'Sponsored'} <span aria-hidden="true">ⓘ</span>
              </div>
              <span className="adsp-link">
                <img
                  className="adsp-img"
                  alt={card.headline}
                  src={layout === 'side_card' ? (card.squareUrl ?? card.imageUrl) : card.imageUrl}
                />
                <span className="adsp-text">
                  <span className="adsp-brand">
                    {card.logoUrl ? <img className="adsp-logo" alt="" src={card.logoUrl} /> : null}
                    {card.brandName}
                  </span>
                  <span className="adsp-title">{card.headline}</span>
                  <span className="adsp-body">{card.body}</span>
                  <span className="adsp-cta">{card.ctaLabel}</span>
                </span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </ShadowHost>
  );
}

/** A box that looks like a publisher's page around the ad, so font and colours are inherited. */
function SampleHostPage({ layout, children }: { layout: NativeLayout; children: ReactNode }) {
  return (
    <div className={cn('w-full rounded-control border p-4', WIDTHS[layout])} style={HOST_STYLE}>
      <div aria-hidden="true" className="mb-3 space-y-1.5">
        <div className="h-2 w-3/4 rounded bg-slate-200" />
        <div className="h-2 w-1/2 rounded bg-slate-200" />
      </div>
      {children}
    </div>
  );
}

/**
 * One ad in all three layouts (ad editor and ad review): in the feed, in a row of recommended ads
 * and as a side card, each in a sample page, with the "Sponsored" label.
 */
export function NativePreview({
  ad,
  label = 'sponsored',
  layouts = ['in_feed', 'content_recommendation', 'side_card'],
}: {
  ad: NativeCardContent;
  label?: NativeLabel;
  layouts?: readonly NativeLayout[];
}) {
  return (
    <div className="min-w-0 space-y-4">
      {layouts.map((layout) => (
        <figure key={layout} className="min-w-0 space-y-1.5">
          <figcaption className="text-xs text-muted-foreground">
            {NATIVE_LAYOUT_LABELS[layout].label} · in a sample page
          </figcaption>
          <SampleHostPage layout={layout}>
            <NativeUnitRender layout={layout} label={label} cards={[ad]} />
          </SampleHostPage>
        </figure>
      ))}
      <p className="text-xs text-muted-foreground">
        On each website the ad takes that page’s font and colours. The “Sponsored” or “Ad” label is
        always shown.
      </p>
    </div>
  );
}

const SAMPLE_CARDS: NativeCardContent[] = [
  [
    'Monsoon sale: 40% off rain jackets',
    'Light, waterproof jackets for the city.',
    'Shree Fashion',
    'Shop now',
    '#1d4ed8',
  ],
  [
    'Learn spoken English in 60 days',
    'Live classes in Hindi and English, from ₹499 a month.',
    'Vidya Classes',
    'Sign up',
    '#047857',
  ],
  [
    'Fresh paneer at your door in 20 minutes',
    'Order from dairies near you.',
    'Doodhwala',
    'Order now',
    '#b45309',
  ],
  [
    'Weekend trips from Pune under ₹5,000',
    'Hill stations, forts and beaches.',
    'Ghoomo Travel',
    'Book now',
    '#7c3aed',
  ],
].map(([headline, body, brandName, ctaLabel, colour]) => ({
  headline: headline!,
  body: body!,
  brandName: brandName!,
  ctaLabel: ctaLabel!,
  imageUrl: sampleImage(600, 314, colour!, 'Sample ad'),
  squareUrl: sampleImage(300, 300, colour!, 'Ad'),
  logoUrl: sampleImage(96, 96, colour!, brandName!.charAt(0)),
}));

/** A publisher's native unit with sample ads: layout, count, label, title and their CSS. */
export function NativeUnitPreview({
  layout,
  count,
  label,
  title,
  css,
}: {
  layout: NativeLayout;
  count: number;
  label: NativeLabel;
  title: string | null;
  css: string | null;
}) {
  const cards = SAMPLE_CARDS.slice(0, Math.min(Math.max(count, 1), SAMPLE_CARDS.length));
  return (
    <SampleHostPage layout={layout}>
      <NativeUnitRender layout={layout} label={label} title={title} css={css} cards={cards} />
    </SampleHostPage>
  );
}
