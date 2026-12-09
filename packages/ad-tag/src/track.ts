/**
 * Events (TAG-05) and viewability (TAG-04). Events are sent once per ad view, in small batches,
 * with sendBeacon (text/plain, no preflight) and a `fetch keepalive` fallback.
 */
import { botSignals, log, safe } from './util';

export type EventType =
  | 'rendered'
  | 'viewable'
  | 'video_start'
  | 'video_q25'
  | 'video_q50'
  | 'video_q75'
  | 'video_complete'
  | 'video_view'
  | 'video_skip'
  | 'video_mute'
  | 'video_unmute'
  | 'ad_close';

interface Pending {
  t: string;
  y: EventType;
  w?: number;
}

const ONCE: Record<string, true> = {};
const queue: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let endpoint = '';

export function setEventsEndpoint(origin: string): void {
  endpoint = `${origin}/ad/v1/events`;
}

const flush = safe((): void => {
  if (timer) clearTimeout(timer);
  timer = null;
  if (queue.length === 0 || !endpoint) return;
  // At most 20 events per request (the API's limit).
  while (queue.length > 0) {
    const batch = queue.splice(0, 20);
    const body = JSON.stringify({ url: window.location.href, ...botSignals(), e: batch });
    log('events', batch.map((event) => event.y).join(', '));
    let sent: boolean;
    try {
      sent = navigator.sendBeacon?.(endpoint, new Blob([body], { type: 'text/plain' })) ?? false;
    } catch {
      sent = false;
    }
    if (!sent) {
      fetch(endpoint, {
        method: 'POST',
        body,
        keepalive: true,
        headers: { 'Content-Type': 'text/plain' },
        credentials: 'omit',
      }).catch(() => undefined);
    }
  }
});

/** Queues one event; each type is sent at most once per token (ad view). */
export function track(token: string | null, type: EventType, watched?: number): void {
  if (!token) return;
  const key = `${token.slice(-24)}:${type}`;
  if (ONCE[key]) return;
  ONCE[key] = true;
  queue.push(watched === undefined ? { t: token, y: type } : { t: token, y: type, w: watched });
  timer ??= setTimeout(flush, 500);
}

/** Sends what is left when the page is hidden or closed. */
export function flushOnHide(): void {
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}

/** For tests. */
export function flushNow(): void {
  flush();
}

/**
 * Calls `onVisible(true|false)` when at least half of `el` enters or leaves the screen. Without
 * IntersectionObserver the element counts as visible.
 */
export function watchHalfVisible(el: Element, onVisible: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible(true);
    return () => undefined;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries)
        onVisible(entry.isIntersecting && entry.intersectionRatio >= 0.5);
    },
    { threshold: [0, 0.5, 1] },
  );
  observer.observe(el);
  return () => observer.disconnect();
}

/** Banner viewability: 50% on screen for `ms` without a break, while the page is visible. */
export function viewableAfter(el: Element, ms: number, done: () => void): void {
  let visibleTimer: ReturnType<typeof setTimeout> | null = null;
  let finished = false;
  const stop = watchHalfVisible(el, (visible) => {
    if (finished) return;
    if (visible && document.visibilityState !== 'hidden') {
      visibleTimer ??= setTimeout(() => {
        finished = true;
        stop();
        done();
      }, ms);
    } else if (visibleTimer) {
      clearTimeout(visibleTimer);
      visibleTimer = null;
    }
  });
}
