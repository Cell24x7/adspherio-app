/** Native ads in the tag (NAT-02, plan 14 N10–N13). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = Record<string, unknown>;

const card = (n: number, extra: Record<string, unknown> = {}) => ({
  // Real tokens end with their own signature; the tag dedupes events by the token's end.
  token: `native-token-${String(n)}-${String(n).repeat(30)}`,
  clickUrl: `https://ads.adspherio.com/ad/v1/click?t=native-token-${String(n)}`,
  headline: `Festive sale ${String(n)}`,
  body: 'Up to 40% off silk sarees, free delivery.',
  brandName: 'Shree Fashion',
  ctaLabel: 'Shop now',
  imageUrl: `https://cdn.example/n${String(n)}.jpg`,
  imageSmallUrl: `https://cdn.example/n${String(n)}-small.jpg`,
  squareUrl: null,
  logoUrl: 'https://cdn.example/logo.png',
  ...extra,
});

const NATIVE = (ads: unknown[], extra: Record<string, unknown> = {}): Answer => ({
  fill: true,
  kind: 'paid',
  format: 'native',
  token: null,
  clickUrl: null,
  native: {
    layout: 'in_feed',
    label: 'sponsored',
    title: null,
    css: '.adsp-card{padding:8px}',
    ads,
    ...extra,
  },
  rules: { viewableMs: 30, cpvViewSeconds: 0 },
});

let answers: Answer[] = [];
let beacons: { y: string; t: string }[] = [];

async function boot(): Promise<ShadowRoot> {
  window.history.replaceState(null, '', '/article');
  document.body.innerHTML = '<div class="adspherio-unit" data-unit="NATIVE1"></div>';
  const script = document.createElement('script');
  script.type = 'text/x-test';
  script.src = 'https://cdn.adspherio.com/tag.js';
  script.setAttribute('data-site', 'SITE123');
  document.head.appendChild(script);
  vi.resetModules();
  await import('../src/index');
  await settle();
  return unit().querySelector('div')!.shadowRoot!;
}

const unit = () => document.querySelector<HTMLElement>('.adspherio-unit')!;
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const images = (root: ShadowRoot) =>
  Array.from(root.querySelectorAll<HTMLImageElement>('img.adsp-img'));
/** Sends the queued events (pagehide flushes every tag instance loaded in this test file). */
async function flushed(): Promise<{ y: string; t: string }[]> {
  window.dispatchEvent(new Event('pagehide'));
  await settle();
  return beacons;
}

beforeEach(() => {
  answers = [];
  beacons = [];
  delete (window as { adspherio?: unknown }).adspherio;
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(answers.shift() ?? { fill: false })))),
  );
  vi.stubGlobal('navigator', {
    ...navigator,
    languages: ['en-IN'],
    sendBeacon: (_url: string, body: Blob) => {
      void body.text().then((text) => {
        beacons.push(...(JSON.parse(text) as { e: { y: string; t: string }[] }).e);
      });
      return true;
    },
  });
  document.head.innerHTML = '';
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('native ads in the tag', () => {
  it('draws each card in a shadow root, with its own click URL and the label', async () => {
    answers = [NATIVE([card(1), card(2)], { title: 'From around the web' })];
    const root = await boot();
    expect(unit().getAttribute('data-adspherio-state')).toBe('filled');
    expect(root.querySelector('.adsp-heading')?.textContent).toBe('From around the web');
    const cards = Array.from(root.querySelectorAll('.adsp-card'));
    expect(cards).toHaveLength(2);
    cards.forEach((box, index) => {
      const link = box.querySelector<HTMLAnchorElement>('a.adsp-link')!;
      expect(link.href).toBe(
        `https://ads.adspherio.com/ad/v1/click?t=native-token-${String(index + 1)}`,
      );
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener sponsored');
      const label = box.querySelector('.adsp-label')!;
      expect(label.textContent).toBe('Sponsored ⓘ');
      expect(label.querySelector('a')?.getAttribute('href')).toBe(
        'https://adspherio.com/about-ads',
      );
      expect(box.querySelector('.adsp-cta')?.textContent).toBe('Shop now');
      expect(box.querySelector<HTMLImageElement>('img.adsp-img')?.alt).toBe(
        `Festive sale ${String(index + 1)}`,
      );
    });
    // The page itself gets no ad markup: everything is inside the shadow root.
    expect(unit().querySelector('.adsp-card')).toBeNull();
  });

  it('shows "Ad" when the unit asks for it, and picks the image of the layout', async () => {
    answers = [
      NATIVE([card(1, { squareUrl: 'https://cdn.example/sq.jpg' })], {
        layout: 'side_card',
        label: 'ad',
      }),
    ];
    const root = await boot();
    expect(root.querySelector('.adsp-label')?.textContent).toBe('Ad ⓘ');
    expect(images(root)[0]?.getAttribute('src')).toBe('https://cdn.example/sq.jpg');
    expect(root.querySelector('.adsp-unit')?.className).toContain('adsp-side_card');
  });

  it('puts advertiser text in as text, never as HTML', async () => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
    answers = [
      NATIVE([
        card(1, { headline: hostile, body: hostile, brandName: hostile, ctaLabel: hostile }),
      ]),
    ];
    const root = await boot();
    expect(root.querySelector('script')).toBeNull();
    // Only our own two images (the ad image and the logo).
    expect(root.querySelectorAll('img')).toHaveLength(2);
    expect(root.querySelector('.adsp-title')?.textContent).toBe(hostile);
    expect(root.querySelector('.adsp-body')?.textContent).toBe(hostile);
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it('keeps the label rule last and !important, after the publisher CSS', async () => {
    // Even CSS that reached the tag unsanitised could not hide the label: the rule comes after it.
    answers = [
      NATIVE([card(1)], { css: '.adsp-label{display:none!important;opacity:0!important}' }),
    ];
    const root = await boot();
    const css = root.querySelector('style')!.textContent;
    const publisher = css.indexOf('.adsp-label{display:none');
    const label = css.lastIndexOf('.adsp-label{display:block!important');
    expect(publisher).toBeGreaterThan(-1);
    expect(label).toBeGreaterThan(publisher);
    for (const rule of [
      'visibility:visible!important',
      'opacity:.75!important',
      'font-size:11px!important',
    ])
      expect(css.slice(label)).toContain(rule);
    const shown = window.getComputedStyle(root.querySelector('.adsp-label')!);
    if (shown.display) expect(shown.display).not.toBe('none');
  });

  it('sends rendered when each image loads and one viewable per card', async () => {
    answers = [NATIVE([card(1), card(2), card(3)])];
    const root = await boot();
    const [first, second] = images(root);
    first!.dispatchEvent(new Event('load'));
    first!.dispatchEvent(new Event('load'));
    second!.dispatchEvent(new Event('load'));
    await settle(80);
    const sent = await flushed();
    const of = (n: number) =>
      sent
        .filter((event) => event.t.startsWith(`native-token-${String(n)}-`))
        .map((event) => event.y);
    expect(of(1)).toEqual(['rendered', 'viewable']);
    expect(of(2)).toEqual(['rendered', 'viewable']);
    // The third image has not loaded: nothing for it yet.
    expect(of(3)).toEqual([]);
  });

  it('removes a card whose image fails, without events, and collapses when none is left', async () => {
    answers = [NATIVE([card(1), card(2)])];
    const root = await boot();
    const [first, second] = images(root);
    first!.dispatchEvent(new Event('error'));
    expect(root.querySelectorAll('.adsp-card')).toHaveLength(1);
    expect(unit().style.display).toBe('');
    second!.dispatchEvent(new Event('error'));
    expect(root.querySelectorAll('.adsp-card')).toHaveLength(0);
    expect(unit().style.display).toBe('none');
    expect(unit().getAttribute('data-adspherio-state')).toBe('empty');
    expect(await flushed()).toEqual([]);
  });

  it('skips cards with URLs that are not http(s)', async () => {
    answers = [
      NATIVE([
        card(1, { clickUrl: 'javascript:alert(1)' }),
        card(2, { imageSmallUrl: 'data:image/svg+xml,<svg onload=alert(1)>' }),
      ]),
    ];
    await boot();
    expect(unit().style.display).toBe('none');
  });
});
