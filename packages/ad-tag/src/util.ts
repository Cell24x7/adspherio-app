/** Small helpers shared by the tag. No dependencies: the tag must stay under 15 KB gzipped. */

declare const __TAG_VERSION__: string;
export const TAG_VERSION: string = typeof __TAG_VERSION__ === 'string' ? __TAG_VERSION__ : '0.0.0';

/** The page where publishers and visitors learn what these ads are (website plan 08). */
export const ABOUT_ADS_URL = 'https://adspherio.com/about-ads';

const params = (): URLSearchParams => {
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
};

/** `?adspherio_debug=1` logs what the tag does (TAG-07). */
export const debugOn = (): boolean => params().get('adspherio_debug') === '1';
/** `?adspherio_test=1` asks for a test ad (TAG-07, PUB-04). */
export const testOn = (): boolean => params().get('adspherio_test') === '1';

export function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console -- only with ?adspherio_debug=1
  if (debugOn()) console.info('[adspherio]', ...args);
}

/** Runs `fn` and swallows any error: the tag must never break the publisher's page. */
export function safe<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args: A) => {
    try {
      fn(...args);
    } catch (error) {
      log('error', error);
    }
  };
}

/**
 * Where the ad server is: `data-server` on the script, else the CDN's sibling `ads.` host, else
 * the script's own origin (the API serves /tag.js locally).
 */
export function serverOrigin(script: HTMLScriptElement | null): string {
  const explicit = script?.getAttribute('data-server');
  if (explicit) return explicit.replace(/\/+$/, '');
  try {
    const url = new URL(script?.src ?? '', window.location.href);
    if (url.hostname.startsWith('cdn.')) return `${url.protocol}//ads.${url.hostname.slice(4)}`;
    return url.origin;
  } catch {
    return 'https://ads.adspherio.com';
  }
}

/** First-party id for the frequency cap. Random, kept in localStorage; none if storage is off. */
export function firstPartyId(): string | undefined {
  try {
    const key = 'adsp_fp';
    let id = window.localStorage.getItem(key);
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      const bytes = new Uint8Array(12);
      window.crypto.getRandomValues(bytes);
      id = Array.from(bytes, (b) => (b % 36).toString(36)).join('') + Date.now().toString(36);
      window.localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return undefined;
  }
}

/** Bot signals (TAG-06): automation flag and headless hints. */
export function botSignals(): { wd: boolean; hl: boolean } {
  const nav = window.navigator as Navigator & { webdriver?: boolean };
  const ua = nav.userAgent || '';
  const headless =
    /HeadlessChrome|PhantomJS|Puppeteer/i.test(ua) || (nav.languages && nav.languages.length === 0);
  return { wd: nav.webdriver === true, hl: Boolean(headless) };
}

/** The page has been touched, scrolled or typed in (people do; simple bots often do not). */
let interacted = false;
export const hasInteracted = (): boolean => interacted;
export function watchInteraction(): void {
  const mark = (): void => {
    interacted = true;
  };
  for (const type of ['pointerdown', 'keydown', 'scroll', 'touchstart']) {
    window.addEventListener(type, mark, { passive: true, once: true, capture: true });
  }
}
