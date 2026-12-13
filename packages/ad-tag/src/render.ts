/**
 * Showing an answer from the ad server (TAG-03, TAG-04):
 * - banners in a sandboxed iframe, with an "Ad" label and an info icon to adspherio.com/about-ads
 * - videos in a small player inside a shadow root, so the page's CSS cannot reach it
 * - no ad: collapse, keep the space, or the publisher's fallback HTML (also sandboxed)
 */
import type { NativeAnswer } from './native';
import { track, viewableAfter, watchHalfVisible } from './track';
import { ABOUT_ADS_URL, log, safe } from './util';

export interface Banner {
  url: string;
  width: number;
  height: number;
  alt: string;
}

export interface Video {
  url: string;
  posterUrl: string | null;
  durationMs: number;
  width: number;
  height: number;
  skippable: boolean;
  skipAfterSeconds: number;
  ctaText: string | null;
  companion: Banner | null;
}

export interface Answer {
  fill: boolean;
  kind?: 'paid' | 'test' | 'house';
  format?: 'banner' | 'video' | 'native';
  token?: string | null;
  clickUrl?: string | null;
  banner?: Banner;
  video?: Video;
  native?: NativeAnswer;
  rules?: { viewableMs: number; cpvViewSeconds: number };
  noFill?: { behavior: 'collapse' | 'blank' | 'fallback_html'; html: string | null };
  reason?: string;
}

const SANDBOX =
  'allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation';

const escapeAttr = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0).toString()};`);

/** The "Ad" label and info icon, shown over the top-right corner. */
function badge(): HTMLElement {
  const link = document.createElement('a');
  link.href = ABOUT_ADS_URL;
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = 'About this ad';
  link.textContent = 'Ad ⓘ';
  link.setAttribute(
    'style',
    'position:absolute;top:0;right:0;z-index:2;padding:1px 5px;font:600 10px/14px system-ui,sans-serif;color:#0B1F3A;background:rgba(255,255,255,.9);border-bottom-left-radius:4px;text-decoration:none',
  );
  return link;
}

function frame(width: number, height: number, html: string, sandbox = SANDBOX): HTMLIFrameElement {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', sandbox);
  iframe.setAttribute('scrolling', 'no');
  iframe.setAttribute('title', 'Advertisement');
  iframe.setAttribute('loading', 'eager');
  iframe.width = String(width);
  iframe.height = String(height);
  iframe.setAttribute('style', 'border:0;display:block;max-width:100%;overflow:hidden');
  iframe.srcdoc = html;
  return iframe;
}

function box(el: HTMLElement, width: number, height: number): HTMLElement {
  el.innerHTML = '';
  el.style.display = '';
  const wrap = document.createElement('div');
  wrap.setAttribute(
    'style',
    `position:relative;width:${String(width)}px;max-width:100%;height:${String(height)}px;margin:0 auto;overflow:hidden`,
  );
  el.appendChild(wrap);
  return wrap;
}

export function showNoFill(el: HTMLElement, answer: Answer): void {
  const behavior = answer.noFill?.behavior ?? 'collapse';
  log('no ad', answer.reason ?? '', behavior);
  el.setAttribute('data-adspherio-state', 'empty');
  if (behavior === 'collapse') {
    el.style.display = 'none';
    return;
  }
  if (behavior === 'fallback_html' && answer.noFill?.html) {
    const width = el.clientWidth || 300;
    // The publisher's own HTML may run its own scripts, but never in the page itself.
    el.innerHTML = '';
    el.appendChild(frame(width, 250, answer.noFill.html, `allow-scripts ${SANDBOX}`));
  }
  // `blank`: keep the space as it is.
}

export function showBanner(el: HTMLElement, answer: Answer, banner: Banner): void {
  const wrap = box(el, banner.width, banner.height);
  const html = `<!doctype html><html><head><meta name="referrer" content="no-referrer-when-downgrade"><style>html,body{margin:0;padding:0;overflow:hidden}img{display:block;width:100%;height:auto;border:0}</style></head><body><a href="${escapeAttr(answer.clickUrl ?? '#')}" target="_blank" rel="noopener"><img src="${escapeAttr(banner.url)}" alt="${escapeAttr(banner.alt)}" width="${String(banner.width)}" height="${String(banner.height)}"></a></body></html>`;
  const iframe = frame(banner.width, banner.height, html);
  iframe.addEventListener(
    'load',
    safe(() => {
      track(answer.token ?? null, 'rendered');
      viewableAfter(wrap, answer.rules?.viewableMs ?? 1_000, () =>
        track(answer.token ?? null, 'viewable'),
      );
    }),
    { once: true },
  );
  wrap.appendChild(iframe);
  wrap.appendChild(badge());
  el.setAttribute('data-adspherio-state', 'filled');
}

const BUTTON =
  'position:absolute;z-index:3;border:0;border-radius:4px;padding:4px 8px;font:600 12px/16px system-ui,sans-serif;cursor:pointer;';

/** Video player (TAG-03): muted autoplay when half visible, pause when away. */
export function showVideo(el: HTMLElement, answer: Answer, video: Video): void {
  const token = answer.token ?? null;
  const width = Math.min(el.clientWidth || 640, 640);
  const height = Math.round((width * video.height) / Math.max(1, video.width));
  const wrap = box(el, width, height);
  const host = document.createElement('div');
  host.setAttribute('style', 'position:absolute;inset:0');
  wrap.appendChild(host);
  wrap.appendChild(badge());
  const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

  const player = document.createElement('video');
  player.muted = true;
  player.playsInline = true;
  player.setAttribute('playsinline', '');
  player.setAttribute('muted', '');
  player.preload = 'metadata';
  if (video.posterUrl) player.poster = video.posterUrl;
  player.src = video.url;
  player.setAttribute(
    'style',
    'width:100%;height:100%;display:block;background:#000;object-fit:contain',
  );
  root.appendChild(player);

  const make = (label: string, style: string, onClick: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('style', BUTTON + style);
    button.addEventListener(
      'click',
      safe((event: Event) => {
        event.stopPropagation();
        onClick();
      }),
    );
    root.appendChild(button);
    return button;
  };

  const close = (): void => {
    player.pause();
    el.style.display = 'none';
  };
  const play = make('❚❚', 'left:6px;bottom:6px;background:rgba(0,0,0,.6);color:#fff', () => {
    if (player.paused) void player.play().catch(() => undefined);
    else player.pause();
  });
  const mute = make('🔇', 'left:44px;bottom:6px;background:rgba(0,0,0,.6);color:#fff', () => {
    player.muted = !player.muted;
    mute.textContent = player.muted ? '🔇' : '🔊';
    track(token, player.muted ? 'video_mute' : 'video_unmute');
  });
  make('✕', 'right:6px;top:20px;background:rgba(0,0,0,.6);color:#fff', () => {
    track(token, 'ad_close');
    close();
  });
  const clickUrl = answer.clickUrl;
  if (clickUrl) {
    make(
      video.ctaText ?? 'Learn more',
      'right:6px;bottom:6px;background:#FF7A1A;color:#fff',
      () => {
        window.open(clickUrl, '_blank', 'noopener');
      },
    );
  }
  let skip: HTMLButtonElement | null = null;

  // Events: start, quartiles, view (watched long enough), skip.
  const viewSeconds = Math.min(
    answer.rules?.cpvViewSeconds ?? 10,
    video.durationMs > 0 ? video.durationMs / 1_000 : Infinity,
  );
  let watched = 0;
  let last = 0;
  let playingSince: number | null = null;
  let visible = false;
  player.addEventListener(
    'play',
    safe(() => {
      play.textContent = '❚❚';
      track(token, 'video_start');
    }),
  );
  player.addEventListener(
    'pause',
    safe(() => {
      play.textContent = '▶';
      playingSince = null;
    }),
  );
  player.addEventListener(
    'playing',
    safe(() => {
      track(token, 'rendered');
      playingSince = Date.now();
    }),
  );
  player.addEventListener(
    'timeupdate',
    safe(() => {
      const now = player.currentTime;
      if (now > last && now - last < 1.5) watched += now - last;
      last = now;
      const duration = player.duration || video.durationMs / 1_000;
      if (duration > 0) {
        const part = now / duration;
        if (part >= 0.25) track(token, 'video_q25');
        if (part >= 0.5) track(token, 'video_q50');
        if (part >= 0.75) track(token, 'video_q75');
      }
      if (watched >= viewSeconds - 0.25) track(token, 'video_view', Math.round(watched));
      // Viewable: 2 seconds of continuous play while half visible (G10).
      if (
        visible &&
        playingSince !== null &&
        Date.now() - playingSince >= (answer.rules?.viewableMs ?? 2_000)
      )
        track(token, 'viewable');
      if (video.skippable && !skip && now >= video.skipAfterSeconds) {
        skip = make('Skip ›', 'right:6px;bottom:40px;background:rgba(0,0,0,.75);color:#fff', () => {
          track(token, 'video_skip');
          close();
        });
      }
    }),
  );
  player.addEventListener(
    'ended',
    safe(() => {
      track(token, 'video_complete');
      track(token, 'video_view', Math.round(watched));
    }),
  );
  player.addEventListener(
    'error',
    safe(() => {
      log('video failed, showing the companion banner');
      if (video.companion) showBanner(el, answer, video.companion);
      else close();
    }),
  );

  watchHalfVisible(wrap, (isVisible) => {
    visible = isVisible;
    if (isVisible && document.visibilityState !== 'hidden') {
      void player.play().catch(() => undefined);
    } else if (!player.paused) {
      player.pause();
    }
  });
  el.setAttribute('data-adspherio-state', 'filled');
}
