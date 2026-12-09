/**
 * Marketing attribution (plan 08, website plan C3). adspherio.com adds the first-touch UTM tags,
 * `ref` and its landing page to every signup link. The first app page that has any of them keeps
 * them in sessionStorage; signup sends them with the account.
 */
import {
  ATTRIBUTION_KEYS,
  ATTRIBUTION_LANDING_MAX,
  ATTRIBUTION_MAX,
  type SignupAttribution,
} from '@adspherio/shared';

const STORAGE_KEY = 'adsp_attribution';

/** The tags in a URL; undefined when it has none. `landing` defaults to the page's own path. */
export function attributionFromUrl(url: URL): SignupAttribution | undefined {
  const result: SignupAttribution = {};
  for (const key of ATTRIBUTION_KEYS) {
    const value = url.searchParams.get(key)?.trim();
    if (value) result[key] = value.slice(0, ATTRIBUTION_MAX);
  }
  if (Object.keys(result).length === 0) return undefined;
  const landing = url.searchParams.get('landing')?.trim() || url.pathname;
  result.landing = landing.slice(0, ATTRIBUTION_LANDING_MAX);
  return result;
}

function storage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined; // storage blocked (private mode, strict settings)
  }
}

/** Keeps the tags of this page, unless an earlier page already did (first touch wins). */
export function captureAttribution(url: URL = new URL(window.location.href)): void {
  const store = storage();
  if (!store || store.getItem(STORAGE_KEY)) return;
  const found = attributionFromUrl(url);
  if (found) store.setItem(STORAGE_KEY, JSON.stringify(found));
}

/** The kept tags, for the signup request; undefined when there are none. */
export function readAttribution(): SignupAttribution | undefined {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result: SignupAttribution = {};
    for (const key of [...ATTRIBUTION_KEYS, 'landing'] as const) {
      const value = parsed[key];
      const max = key === 'landing' ? ATTRIBUTION_LANDING_MAX : ATTRIBUTION_MAX;
      if (typeof value === 'string' && value.trim()) result[key] = value.trim().slice(0, max);
    }
    return Object.keys(result).length > 0 ? result : undefined;
  } catch {
    return undefined;
  }
}

/** Test helper. */
export function clearAttribution(): void {
  storage()?.removeItem(STORAGE_KEY);
}
