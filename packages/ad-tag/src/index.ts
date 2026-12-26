/**
 * Adspherio publisher ad tag (TAG-01..07). One script per page:
 *   <script async src="https://cdn.adspherio.com/tag.js" data-site="SITE_ID"></script>
 * With auto ads (plan 19) that is all: the script places the site's ad spaces itself (auto.ts).
 * Units placed by hand still work:
 *   <div class="adspherio-unit" data-unit="UNIT_ID"></div>
 * It finds the units (and new ones added later), asks the ad server for an ad when a unit comes
 * near the screen, shows it and reports events. Everything runs inside try/catch: the tag never
 * breaks the page. No dependencies; under 15 KB gzipped (CI checks).
 */
import { startAuto } from './auto';
import { showNative } from './native';
import { showBanner, showNoFill, showVideo, type Answer } from './render';
import { flushOnHide, setEventsEndpoint } from './track';
import {
  TAG_VERSION,
  botSignals,
  firstPartyId,
  log,
  pageTexts,
  pageUrl,
  safe,
  serverOrigin,
  testOn,
  watchInteraction,
} from './util';

export { TAG_VERSION };

interface Command {
  unit: string;
  el: HTMLElement;
  site?: string;
}

interface Global {
  version: string;
  push: (command: Command) => void;
}

const STATE = 'data-adspherio-state';
const TIMEOUT_MS = 3_000;

let origin = '';
let siteId = '';

/** POST /ad/v1/request with a 3-second timeout and one retry. */
async function requestAd(
  unit: string,
  site: string,
  el: HTMLElement,
  attempt = 1,
): Promise<Answer> {
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetch(`${origin}/ad/v1/request`, {
      method: 'POST',
      // text/plain: a "simple" request, so the browser sends no CORS preflight.
      headers: { 'Content-Type': 'text/plain' },
      credentials: 'omit',
      body: JSON.stringify({
        s: site,
        u: unit,
        url: pageUrl(),
        ...pageTexts(),
        w: Math.round(el.clientWidth || el.parentElement?.clientWidth || 0),
        l: Array.prototype.slice.call(navigator.languages || [navigator.language], 0, 10),
        fp: firstPartyId(),
        ...botSignals(),
        ...(testOn() ? { test: true } : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    return (await res.json()) as Answer;
  } catch (error) {
    if (attempt < 2) return requestAd(unit, site, el, attempt + 1);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fill(el: HTMLElement, unit: string, site: string): Promise<void> {
  el.setAttribute(STATE, 'loading');
  let answer: Answer;
  try {
    answer = await requestAd(unit, site, el);
  } catch (error) {
    log('request failed', error);
    showNoFill(el, {
      fill: false,
      noFill: { behavior: 'collapse', html: null },
      reason: 'network',
    });
    return;
  }
  log('answer', unit, answer.fill ? `${answer.kind ?? ''} ${answer.format ?? ''}` : answer.reason);
  if (!answer.fill) showNoFill(el, answer);
  else if (answer.format === 'native' && answer.native) showNative(el, answer, answer.native);
  else if (answer.format === 'video' && answer.video) showVideo(el, answer, answer.video);
  else if (answer.banner) showBanner(el, answer, answer.banner);
  else showNoFill(el, { ...answer, fill: false });
}

/** Starts a unit when it comes within 300 px of the screen (TAG-02 lazy loading). */
const start = safe((el: HTMLElement, unit: string, site: string): void => {
  if (el.getAttribute(STATE)) return;
  el.setAttribute(STATE, 'waiting');
  const go = (): void => {
    fill(el, unit, site).catch((error: unknown) => log('fill failed', error));
  };
  if (typeof IntersectionObserver === 'undefined') {
    go();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        go();
      }
    },
    { rootMargin: '300px 0px' },
  );
  observer.observe(el);
});

const scan = safe((root: ParentNode = document): void => {
  const units = root.querySelectorAll<HTMLElement>('.adspherio-unit[data-unit]');
  for (let i = 0; i < units.length; i += 1) {
    const el = units[i]!;
    const site = el.getAttribute('data-site') || siteId;
    const unit = el.getAttribute('data-unit') ?? '';
    if (site && unit) start(el, unit, site);
  }
});

/** The tag script element (the one with data-site), even when loaded async. */
function findScript(): HTMLScriptElement | null {
  const current = document.currentScript as HTMLScriptElement | null;
  if (current?.src) return current;
  return document.querySelector<HTMLScriptElement>('script[src*="tag"][data-site]');
}

export const boot = safe((): void => {
  const w = window as Window & { adspherio?: Global | Command[] };
  if (w.adspherio && !Array.isArray(w.adspherio) && w.adspherio.version) return; // loaded twice
  const script = findScript();
  origin = serverOrigin(script);
  siteId = script?.getAttribute('data-site') ?? '';
  setEventsEndpoint(origin);
  flushOnHide();
  watchInteraction();

  // Commands queued before the tag loaded: window.adspherio = window.adspherio || []; .push({...})
  const waiting = Array.isArray(w.adspherio) ? w.adspherio : [];
  const api: Global = {
    version: TAG_VERSION,
    push: safe((command: Command) => {
      if (command?.el && command.unit) start(command.el, command.unit, command.site ?? siteId);
    }),
  };
  w.adspherio = api;
  waiting.forEach((command) => api.push(command));
  log('tag', TAG_VERSION, 'server', origin, 'site', siteId);

  const run = (): void => {
    scan();
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(
        safe((mutations: MutationRecord[]) => {
          for (const mutation of mutations)
            mutation.addedNodes.forEach((node) => {
              if (node.nodeType === 1) {
                const el = node as HTMLElement;
                if (el.matches?.('.adspherio-unit[data-unit]')) scan(el.parentNode ?? document);
                else scan(el);
              }
            });
        }),
      ).observe(document.documentElement, { childList: true, subtree: true });
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
  // Auto ads (plan 19): the spaces the super admin set for this site.
  startAuto(origin, siteId);
});

boot();
