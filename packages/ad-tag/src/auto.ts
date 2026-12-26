/**
 * Auto ads (plan 19): the site script places the ad spaces itself, so the publisher pastes one
 * line once. The spaces (where, which sizes) come from `GET /ad/v1/auto`, set by the Adspherio
 * super admin. Placing is idempotent: a space already on the page is never added twice, and the
 * spaces come back after a single-page app swaps the content. A page opts out with
 * <meta name="adspherio-auto" content="off">.
 */
import { log, safe } from './util';

export interface AutoSlot {
  /** Unit public id. */
  u: string;
  /** Position. */
  p: string;
  /** `in_content`: after this paragraph. */
  n?: number;
  /** `before_selector` / `after_selector`. */
  sel?: string;
}

const PUBLIC_ID = /^[A-Za-z0-9_-]{8,24}$/;
const ANCHOR_CLOSED_KEY = 'adspherio_anchor_closed';
const TIMEOUT_MS = 3_000;
/** Wait after the page loads before changing it, so a framework has hydrated its page. */
export const AUTO_START_DELAY_MS = 800;
const REPLACE_DEBOUNCE_MS = 400;

/** Pages that say no: <meta name="adspherio-auto" content="off">. */
export function autoOffHere(): boolean {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="adspherio-auto"]');
  return (meta?.content ?? '').trim().toLowerCase() === 'off';
}

/** GET /ad/v1/auto?s=: the site's auto spaces; [] on any problem. */
export async function fetchAutoSlots(origin: string, site: string): Promise<AutoSlot[]> {
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetch(`${origin}/ad/v1/auto?s=${encodeURIComponent(site)}`, {
      credentials: 'omit',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { slots?: unknown };
    if (!Array.isArray(body.slots)) return [];
    return (body.slots as AutoSlot[]).filter(
      (slot) =>
        slot && typeof slot.u === 'string' && PUBLIC_ID.test(slot.u) && typeof slot.p === 'string',
    );
  } catch (error) {
    log('auto ads request failed', error);
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The page's main content: the article, the main area, or the body. */
function contentRoot(): HTMLElement {
  return (
    document.querySelector<HTMLElement>('article') ??
    document.querySelector<HTMLElement>('main') ??
    document.querySelector<HTMLElement>('[role="main"]') ??
    document.body
  );
}

/** Paragraphs of the content with real text, not in menus, footers, side bars or our units. */
function paragraphs(root: HTMLElement): HTMLElement[] {
  const list = root.querySelectorAll<HTMLElement>('p');
  const out: HTMLElement[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i]!;
    if (p.closest('nav,header,footer,aside,form,.adspherio-unit,.adspherio-anchor')) continue;
    if ((p.textContent ?? '').trim().length < 20) continue;
    out.push(p);
  }
  return out;
}

function unitDiv(slot: AutoSlot): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'adspherio-unit adspherio-auto';
  el.setAttribute('data-unit', slot.u);
  el.setAttribute('data-adspherio-auto', slot.p);
  el.style.cssText = 'display:block;clear:both;margin:16px auto;text-align:center;max-width:100%';
  return el;
}

function anchorClosed(): boolean {
  try {
    return sessionStorage.getItem(ANCHOR_CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** The bottom anchor: fixed to the bottom of the screen, with a close button. */
function placeAnchor(slot: AutoSlot): void {
  if (anchorClosed() || document.querySelector('.adspherio-anchor')) return;
  const bar = document.createElement('div');
  bar.className = 'adspherio-anchor';
  bar.style.cssText =
    'position:fixed;left:0;right:0;bottom:0;z-index:2147483000;background:#fff;box-shadow:0 -2px 8px rgba(0,0,0,.15);text-align:center;padding:4px 0;visibility:hidden';
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close ad');
  close.textContent = '×';
  close.style.cssText =
    'position:absolute;top:-24px;right:8px;width:28px;height:24px;border:0;border-radius:6px 6px 0 0;background:#fff;box-shadow:0 -2px 6px rgba(0,0,0,.12);font:18px/24px sans-serif;cursor:pointer;color:#333;padding:0';
  close.addEventListener(
    'click',
    safe(() => {
      bar.remove();
      try {
        sessionStorage.setItem(ANCHOR_CLOSED_KEY, '1');
      } catch {
        // private mode: closed for this page only
      }
    }),
  );
  const el = unitDiv(slot);
  el.style.margin = '0 auto';
  bar.appendChild(close);
  bar.appendChild(el);
  // Shown only once an ad is in it; gone when there is none. Hidden, not display:none, so the
  // unit still counts as on screen and loads.
  if (typeof MutationObserver !== 'undefined') {
    const watch = new MutationObserver(
      safe(() => {
        const state = el.getAttribute('data-adspherio-state');
        if (state === 'filled') bar.style.visibility = 'visible';
        if (state === 'empty') {
          watch.disconnect();
          bar.remove();
        }
      }),
    );
    watch.observe(el, { attributes: true, attributeFilter: ['data-adspherio-state'] });
  } else bar.style.visibility = 'visible';
  document.body.appendChild(bar);
}

function placeEnd(el: HTMLElement): void {
  const root = contentRoot();
  if (root !== document.body) {
    root.appendChild(el);
    return;
  }
  // The whole body: above the site's footer when there is one.
  const footer = document.querySelector('body > footer, body > * > footer');
  if (footer?.parentNode) footer.parentNode.insertBefore(el, footer);
  else document.body.appendChild(el);
}

function placeOne(slot: AutoSlot): boolean {
  if (document.querySelector(`[data-unit="${slot.u}"]`)) return false;
  if (slot.p === 'anchor_bottom') {
    placeAnchor(slot);
    return true;
  }
  if (slot.p === 'in_content') {
    const list = paragraphs(contentRoot());
    const after = list[Math.max(1, slot.n ?? 2) - 1];
    // Too short a page: no space inside the content (the end space still shows).
    if (!after) return false;
    after.insertAdjacentElement('afterend', unitDiv(slot));
    return true;
  }
  if (slot.p === 'end_of_content') {
    placeEnd(unitDiv(slot));
    return true;
  }
  if ((slot.p === 'before_selector' || slot.p === 'after_selector') && slot.sel) {
    let target: Element | null;
    try {
      target = document.querySelector(slot.sel);
    } catch {
      log('auto ads: bad selector', slot.sel);
      return false;
    }
    if (!target || target.closest('.adspherio-unit')) return false;
    target.insertAdjacentElement(
      slot.p === 'before_selector' ? 'beforebegin' : 'afterend',
      unitDiv(slot),
    );
    return true;
  }
  return false;
}

/** Puts every auto space that is not on the page yet; returns how many were added. */
export function placeAutoSlots(slots: readonly AutoSlot[]): number {
  if (!document.body || autoOffHere()) return 0;
  let added = 0;
  for (const slot of slots) {
    try {
      if (placeOne(slot)) added += 1;
    } catch (error) {
      log('auto ads: could not place', slot.u, error);
    }
  }
  if (added) log('auto ads placed', added);
  return added;
}

/**
 * Fetches the spaces, places them once the page has settled, and places them again (debounced)
 * when the page changes, as single-page apps swap their content on navigation.
 */
export function startAuto(origin: string, site: string): void {
  if (!site || autoOffHere()) return;
  const begin = safe(() => {
    fetchAutoSlots(origin, site)
      .then(
        safe((slots: AutoSlot[]) => {
          if (!slots.length) return;
          placeAutoSlots(slots);
          if (typeof MutationObserver === 'undefined') return;
          let timer: ReturnType<typeof setTimeout> | null = null;
          new MutationObserver(
            safe(() => {
              if (timer) return;
              timer = setTimeout(
                safe(() => {
                  timer = null;
                  placeAutoSlots(slots);
                }),
                REPLACE_DEBOUNCE_MS,
              );
            }),
          ).observe(document.body, { childList: true, subtree: true });
        }),
      )
      .catch((error: unknown) => log('auto ads failed', error));
  });
  const later = () => setTimeout(begin, AUTO_START_DELAY_MS);
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later, { once: true });
}
