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
    vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            // Auto ads (plan 19) are tested in auto.test.ts: no auto spaces here.
            url.includes('/ad/v1/auto') ? { slots: [] } : (answers.shift() ?? { fill: false }),
          ),
        ),
      ),
    ),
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
  vi.restoreAllMocks();
});

/** The event types sent for card `n`. */
const typesOf = (sent: { y: string; t: string }[], n: number) =>
  sent.filter((event) => event.t.startsWith(`native-token-${String(n)}-`)).map((event) => event.y);

/** happy-dom draws nothing; this gives every element a box (by default on screen). */
function showLabels(at: { top?: number; bottom?: number } = {}): void {
  const top = at.top ?? 10;
  const bottom = at.bottom ?? 26;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 10,
    y: top,
    top,
    bottom,
    left: 10,
    right: 90,
    width: 80,
    height: bottom - top,
    toJSON: () => ({}),
  });
}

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

  it('gives the label its own style element, after the publisher CSS, that inherits nothing', async () => {
    // Even CSS that reached the tag unsanitised could not hide the label: its own style comes
    // after it, starts from `all:initial` and sets a fixed colour on a fixed background.
    answers = [
      NATIVE([card(1)], { css: '.adsp-label{display:none!important;opacity:0!important}' }),
    ];
    const root = await boot();
    const styles = Array.from(root.querySelectorAll('style'));
    expect(styles).toHaveLength(2);
    expect(styles[0]!.textContent).toContain('.adsp-label{display:none');
    const label = styles[1]!.textContent;
    expect(label.startsWith('.adsp-label{all:initial!important')).toBe(true);
    for (const rule of [
      'display:inline-block!important',
      'position:relative!important',
      'z-index:2!important',
      'visibility:visible!important',
      'opacity:1!important',
      'transform:none!important',
      'background:#fff!important',
      'color:#5f6368!important',
      'font:400 11px/16px system-ui,sans-serif!important',
      'text-decoration:none!important',
    ])
      expect(label).toContain(rule);
    // Nothing in the label's own style comes from the card.
    expect(label).not.toMatch(/inherit(?!!important;text-decoration)/);
    const shown = window.getComputedStyle(root.querySelector('.adsp-label')!);
    if (shown.display) expect(shown.display).not.toBe('none');
  });

  it('keeps the label readable against white-on-white and line-through card CSS (review H1)', async () => {
    // The two attacks from the security review, as if the CSS reached the tag unsanitised.
    answers = [
      NATIVE([card(1)], {
        css: '.adsp-card{color:#fff;background-color:#fff}.adsp-card{text-decoration:line-through 30px #fff}',
      }),
    ];
    const root = await boot();
    const [publisher, own] = Array.from(root.querySelectorAll('style'));
    expect(publisher!.textContent).toContain('line-through');
    // The label's style is a later style element, so equal !important rules there win, and it
    // sets its own colour and background rather than inheriting the card's.
    expect(own!.compareDocumentPosition(publisher!) & Node.DOCUMENT_POSITION_PRECEDING).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
    expect(own!.textContent).not.toContain('color:inherit');
    expect(own!.textContent).toContain('display:inline-block!important');
    const label = root.querySelector('.adsp-label')!;
    const shown = window.getComputedStyle(label);
    if (shown.color) expect(shown.color.replace(/\s/g, '')).toMatch(/^(#5f6368|rgb\(95,99,104\))$/);
    if (shown.backgroundColor)
      expect(shown.backgroundColor.replace(/\s/g, '')).toMatch(/^(#fff|rgb\(255,255,255\))$/);
  });

  it('sends rendered when each image loads and one viewable per card', async () => {
    showLabels();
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

  it('sends no viewable while the label is not drawn or not on screen (review L1)', async () => {
    // Own tokens: tag instances loaded by earlier tests still watch the page and remember theirs.
    answers = [NATIVE([card(4), card(5)])];
    const root = await boot();
    const [first, second] = images(root);
    // happy-dom draws nothing: every box has no size, as a hidden label would.
    first!.dispatchEvent(new Event('load'));
    await settle(80);
    // The second card's label is drawn, but above the window.
    showLabels({ top: -40, bottom: -24 });
    second!.dispatchEvent(new Event('load'));
    await settle(80);
    const sent = await flushed();
    expect(typesOf(sent, 4)).toEqual(['rendered']);
    expect(typesOf(sent, 5)).toEqual(['rendered']);
  });

  it('sends viewable once the label comes on screen, checking again after each period', async () => {
    answers = [NATIVE([card(6)])];
    const root = await boot();
    images(root)[0]!.dispatchEvent(new Event('load'));
    await settle(50);
    showLabels();
    await settle(80);
    expect(typesOf(await flushed(), 6)).toEqual(['rendered', 'viewable']);
  });

  it('sends no viewable when a parent of the label is faded out (no shadow DOM)', async () => {
    showLabels();
    const proto = HTMLElement.prototype as { attachShadow?: unknown };
    const attach = proto.attachShadow;
    // Shadow DOM missing: the cards are drawn in the page itself.
    proto.attachShadow = undefined;
    try {
      answers = [NATIVE([card(7)])];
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
      expect(unit().querySelector('.adsp-label')).not.toBeNull();
      unit().style.opacity = '0.1';
      unit().querySelector<HTMLImageElement>('img.adsp-img')!.dispatchEvent(new Event('load'));
      await settle(80);
      expect(typesOf(await flushed(), 7)).toEqual(['rendered']);
    } finally {
      proto.attachShadow = attach;
    }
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
