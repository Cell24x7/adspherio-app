/**
 * Native ads (NAT-02, plan 14 N10–N13). The cards are drawn inside a shadow root on a host div
 * (a plain div with prefixed classes where shadow DOM is missing), so the page's CSS cannot reach
 * them and theirs cannot reach the page. Font and text colour are inherited from the page; the
 * link colour is read from a temporary link. Advertiser text goes in only through `textContent`.
 * Every card shows "Sponsored" or "Ad" with the info link. The label has its own fixed style
 * (colour, background, font and size, nothing inherited), in its own style element after the
 * publisher's (already sanitised) CSS (security review H1, L2). Each card has its own token:
 * `rendered` when its image loads (a card whose image fails is removed without events),
 * `viewable` after the banner rule while its label is on screen (L1), and its own click URL.
 */
import type { Answer } from './render';
import { track, viewableAfter } from './track';
import { ABOUT_ADS_URL, safe } from './util';

export interface NativeCard {
  token: string;
  clickUrl: string;
  headline: string;
  body: string;
  brandName: string;
  ctaLabel: string;
  imageUrl: string;
  imageSmallUrl: string;
  squareUrl: string | null;
  logoUrl: string;
}

export interface NativeAnswer {
  layout: 'in_feed' | 'content_recommendation' | 'side_card';
  label: 'sponsored' | 'ad';
  title: string | null;
  css: string | null;
  ads: NativeCard[];
}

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

/**
 * The label's own style element, always after the publisher's (N12, security review H1):
 * `all:initial` first, so it inherits nothing from the card (colour, font, decorations, spacing),
 * then a fixed grey on white at 11 px. As an inline block, the card's text decorations do not
 * reach it, and it sits above the card's content.
 */
const LABEL =
  '.adsp-label{all:initial!important;display:inline-block!important;position:relative!important;' +
  'z-index:2!important;visibility:visible!important;opacity:1!important;transform:none!important;' +
  'filter:none!important;box-sizing:border-box!important;margin:0 0 4px!important;' +
  'padding:1px 6px!important;border-radius:3px!important;background:#fff!important;' +
  'color:#5f6368!important;font:400 11px/16px system-ui,sans-serif!important;' +
  'text-decoration:none!important;white-space:nowrap!important}' +
  '.adsp-label a{all:initial!important;color:#5f6368!important;font:inherit!important;' +
  'text-decoration:none!important;cursor:pointer!important;visibility:visible!important}';

/** Only http(s) URLs (they always come from our storage or ad server). */
const httpUrl = (url: string | null | undefined): string =>
  /^https?:\/\//i.test(url || '') ? url! : '';

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
}

/** The page's link colour, read from a temporary link (an `rgb(…)` value or nothing). */
function linkColour(el: HTMLElement): string {
  const probe = document.createElement('a');
  probe.href = '#';
  el.appendChild(probe);
  const colour = window.getComputedStyle?.(probe).color || '';
  el.removeChild(probe);
  return /^rgb\([\d\s.,]+\)$/.test(colour) ? colour : '';
}

function card(ad: NativeCard, answer: NativeAnswer, wide: boolean): HTMLElement | null {
  const image = httpUrl(
    answer.layout === 'side_card'
      ? ad.squareUrl || ad.imageSmallUrl
      : answer.layout === 'in_feed' && wide
        ? ad.imageUrl
        : ad.imageSmallUrl,
  );
  const click = httpUrl(ad.clickUrl);
  if (!image || !click) return null;
  const box = node('div', 'adsp-card');
  const label = node('div', 'adsp-label', answer.label === 'ad' ? 'Ad ' : 'Sponsored ');
  const info = node('a', '', 'ⓘ');
  info.href = ABOUT_ADS_URL;
  info.target = '_blank';
  info.rel = 'noopener';
  info.title = 'About this ad';
  label.appendChild(info);

  const link = node('a', 'adsp-link');
  link.href = click;
  link.target = '_blank';
  link.rel = 'noopener sponsored';
  const img = node('img', 'adsp-img');
  img.alt = ad.headline;
  const text = node('span', 'adsp-text');
  const brand = node('span', 'adsp-brand');
  const logo = httpUrl(ad.logoUrl);
  if (logo) {
    const mark = node('img', 'adsp-logo');
    mark.alt = '';
    mark.src = logo;
    brand.appendChild(mark);
  }
  brand.appendChild(document.createTextNode(ad.brandName));
  text.appendChild(brand);
  text.appendChild(node('span', 'adsp-title', ad.headline));
  text.appendChild(node('span', 'adsp-body', ad.body));
  text.appendChild(node('span', 'adsp-cta', ad.ctaLabel));
  link.appendChild(img);
  link.appendChild(text);
  box.appendChild(label);
  box.appendChild(link);
  img.src = image;
  return box;
}

/**
 * True when the label is drawn and on screen (security review L1): a size, inside the window,
 * visible, and neither it nor a parent faded out. Where shadow DOM is missing the page's own CSS
 * can reach the label, so this is checked before `viewable` is sent.
 */
export function labelShown(label: Element): boolean {
  const box = label.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return false;
  if (box.bottom <= 0 || box.right <= 0) return false;
  if (box.top >= window.innerHeight || box.left >= window.innerWidth) return false;
  let opacity = 1;
  // Up to the page's root, through the shadow host.
  for (
    let el: Element | null = label;
    el;
    el = el.parentElement || (el.getRootNode() as ShadowRoot).host || null
  ) {
    const style = window.getComputedStyle(el);
    if (el === label && (style.visibility === 'hidden' || style.visibility === 'collapse'))
      return false;
    if (style.display === 'none') return false;
    opacity *= Number(style.opacity || 1);
  }
  return opacity >= 0.5;
}

/** At most this many checks of the label per card (one per viewable period). */
const LABEL_CHECKS = 30;

/** `viewable` after the banner rule, once the card's label is shown too (L1). */
function whenSeen(box: HTMLElement, ms: number, token: string, tries = LABEL_CHECKS): void {
  viewableAfter(box, ms, () => {
    if (labelShown(box.querySelector('.adsp-label')!)) track(token, 'viewable');
    else if (tries > 1) whenSeen(box, ms, token, tries - 1);
  });
}

/** Shows a native answer: one to four cards, each tracked on its own (N13). */
export function showNative(el: HTMLElement, answer: Answer, native: NativeAnswer): void {
  el.innerHTML = '';
  el.style.display = '';
  const colour = linkColour(el);
  const host = document.createElement('div');
  el.appendChild(host);
  const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  const style = document.createElement('style');
  // Publisher CSS was checked and re-written by the server (N8); the label's own style comes after.
  style.textContent = BASE + (native.css || '');
  root.appendChild(style);
  const labelStyle = document.createElement('style');
  labelStyle.textContent = LABEL;
  root.appendChild(labelStyle);
  const unit = node('div', `adsp-unit adsp-${native.layout}`);
  if (colour) unit.style.setProperty('--adsp-link', colour);
  if (native.title) unit.appendChild(node('div', 'adsp-heading', native.title));
  const list = node('div', 'adsp-list');
  unit.appendChild(list);
  root.appendChild(unit);

  const viewableMs = answer.rules?.viewableMs ?? 1_000;
  const wide = (el.clientWidth || 0) > 600;
  let left = 0;
  const empty = (): void => {
    el.style.display = 'none';
    el.setAttribute('data-adspherio-state', 'empty');
  };
  for (const ad of native.ads || []) {
    const box = card(ad, native, wide);
    if (!box) continue;
    left += 1;
    const img = box.querySelector('img.adsp-img')!;
    img.addEventListener(
      'load',
      safe(() => {
        track(ad.token, 'rendered');
        whenSeen(box, viewableMs, ad.token);
      }),
      { once: true },
    );
    img.addEventListener(
      'error',
      safe(() => {
        list.removeChild(box);
        left -= 1;
        if (left === 0) empty();
      }),
      { once: true },
    );
    list.appendChild(box);
  }
  if (left === 0) empty();
  else el.setAttribute('data-adspherio-state', 'filled');
}
