import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { serverOrigin } from '../src/util';

type Answer = Record<string, unknown>;

const BANNER: Answer = {
  fill: true,
  kind: 'paid',
  format: 'banner',
  token: 'token-abc-1234567890',
  clickUrl: 'https://ads.adspherio.com/ad/v1/click?t=token-abc',
  banner: { url: 'https://cdn.example/b.png', width: 300, height: 250, alt: 'Sale' },
  rules: { viewableMs: 1000, cpvViewSeconds: 10 },
};

const requests: { url: string; body: Record<string, unknown> }[] = [];
let answers: (Answer | Error)[] = [];

function mockFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      // Auto ads (plan 19) are tested in auto.test.ts: no auto spaces here.
      if (url.includes('/ad/v1/auto'))
        return Promise.resolve(new Response(JSON.stringify({ slots: [] })));
      requests.push({
        url,
        body: JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >,
      });
      const next = answers.shift() ?? { fill: false, noFill: { behavior: 'collapse', html: null } };
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(new Response(JSON.stringify(next)));
    }),
  );
}

async function boot(html: string, search = ''): Promise<void> {
  window.history.replaceState(null, '', `/article${search}`);
  document.body.innerHTML = html;
  const script = document.createElement('script');
  // A type the test browser does not run: only the attributes matter here.
  script.type = 'text/x-test';
  script.src = 'https://cdn.adspherio.com/tag.js';
  script.setAttribute('data-site', 'SITE123');
  document.head.appendChild(script);
  vi.resetModules();
  await import('../src/index');
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  requests.length = 0;
  answers = [];
  delete (window as { adspherio?: unknown }).adspherio;
  // Without IntersectionObserver units load at once and count as visible.
  vi.stubGlobal('IntersectionObserver', undefined);
  mockFetch();
  document.head.innerHTML = '';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ad tag', () => {
  it('finds the ad server from the script', () => {
    const script = document.createElement('script');
    script.src = 'https://cdn.adspherio.com/tag.js';
    expect(serverOrigin(script)).toBe('https://ads.adspherio.com');
    script.src = 'http://localhost:4000/tag.js';
    expect(serverOrigin(script)).toBe('http://localhost:4000');
    script.setAttribute('data-server', 'https://ads.example/');
    expect(serverOrigin(script)).toBe('https://ads.example');
  });

  it('asks for an ad and shows the banner in a sandboxed iframe with the Ad label', async () => {
    answers = [BANNER];
    await boot('<div class="adspherio-unit" data-unit="UNIT1"></div>');
    await settle();
    expect(requests[0]?.url).toBe('https://ads.adspherio.com/ad/v1/request');
    expect(requests[0]?.body).toMatchObject({ s: 'SITE123', u: 'UNIT1' });
    expect(typeof requests[0]?.body.wd).toBe('boolean');
    expect(typeof requests[0]?.body.fp).toBe('string');
    expect(String(requests[0]?.body.url)).toContain('/article');
    const unit = document.querySelector<HTMLElement>('.adspherio-unit')!;
    expect(unit.getAttribute('data-adspherio-state')).toBe('filled');
    const iframe = unit.querySelector('iframe')!;
    expect(iframe.getAttribute('sandbox')).toContain('allow-popups');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(iframe.srcdoc).toContain('https://cdn.example/b.png');
    expect(iframe.srcdoc).toContain('/ad/v1/click?t=token-abc');
    const info = unit.querySelector<HTMLAnchorElement>('a[title="About this ad"]')!;
    expect(info.href).toBe('https://adspherio.com/about-ads');
    expect((window as unknown as { adspherio: { version: string } }).adspherio.version).toBe(
      '1.1.0',
    );
  });

  it('collapses on no ad, keeps fallback HTML sandboxed, and retries once', async () => {
    answers = [
      { fill: false, noFill: { behavior: 'collapse', html: null }, reason: 'no_eligible_ads' },
      { fill: false, noFill: { behavior: 'fallback_html', html: '<b>House</b>' } },
      new Error('network'),
      BANNER,
    ];
    await boot(
      '<div class="adspherio-unit" data-unit="A1"></div><div class="adspherio-unit" data-unit="B1"></div><div class="adspherio-unit" data-unit="C1"></div>',
    );
    await settle();
    const [a, b, c] = Array.from(document.querySelectorAll<HTMLElement>('.adspherio-unit'));
    expect(a!.style.display).toBe('none');
    const fallback = b!.querySelector('iframe')!;
    expect(fallback.srcdoc).toBe('<b>House</b>');
    expect(fallback.getAttribute('sandbox')).toContain('allow-scripts');
    expect(requests.filter((r) => r.body.u === 'C1')).toHaveLength(2);
    expect(c!.getAttribute('data-adspherio-state')).toBe('filled');
  });

  it('fills units added later and units pushed by the page; test mode asks for a test ad', async () => {
    answers = [BANNER, BANNER];
    await boot('', '?adspherio_test=1');
    const later = document.createElement('div');
    later.className = 'adspherio-unit';
    later.setAttribute('data-unit', 'LATER1');
    document.body.appendChild(later);
    const pushed = document.createElement('div');
    document.body.appendChild(pushed);
    (window as unknown as { adspherio: { push: (c: object) => void } }).adspherio.push({
      unit: 'PUSHED1',
      el: pushed,
    });
    await settle();
    expect(requests.map((r) => r.body.u).sort()).toEqual(['LATER1', 'PUSHED1']);
    expect(requests.every((r) => r.body.test === true)).toBe(true);
  });

  it('sends events once each with sendBeacon', async () => {
    const beacons: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      languages: ['en-IN'],
      sendBeacon: (_url: string, body: Blob) => {
        void body.text().then((text) => beacons.push(text));
        return true;
      },
    });
    await boot('');
    const { track, flushNow } = await import('../src/track');
    track('token-xyz-1234567890', 'rendered');
    track('token-xyz-1234567890', 'rendered');
    track('token-xyz-1234567890', 'viewable');
    track(null, 'viewable');
    flushNow();
    await settle();
    const sent = JSON.parse(beacons[0]!) as { e: { y: string }[] };
    expect(sent.e.map((event) => event.y)).toEqual(['rendered', 'viewable']);
  });

  it('sends the page address without query string or hash, and the page texts cut to size', async () => {
    const beacons: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      languages: ['en-IN'],
      sendBeacon: (_url: string, body: Blob) => {
        void body.text().then((text) => beacons.push(text));
        return true;
      },
    });
    document.title = `  India beat   Australia ${'x'.repeat(200)}`;
    const description = document.createElement('meta');
    description.setAttribute('name', 'description');
    description.setAttribute('content', 'd'.repeat(400));
    const keywords = document.createElement('meta');
    keywords.setAttribute('name', 'keywords');
    keywords.setAttribute('content', `cricket, ${'k'.repeat(300)}`);
    document.head.append(description, keywords);
    answers = [BANNER];
    await boot(
      '<div class="adspherio-unit" data-unit="UNIT1"></div>',
      '?q=private+search&email=a%40b.example#comments',
    );
    await settle();
    const body = requests[0]!.body;
    expect(body.url).toBe(`${window.location.origin}/article`);
    expect(JSON.stringify(body)).not.toContain('private');
    expect(JSON.stringify(body)).not.toContain('comments');
    expect(body.pt).toBe(`India beat Australia ${'x'.repeat(200)}`.slice(0, 150));
    expect(String(body.pd)).toHaveLength(300);
    expect(String(body.pk)).toHaveLength(200);
    expect(String(body.pk).startsWith('cricket, ')).toBe(true);

    const { track, flushNow } = await import('../src/track');
    track('token-url-1234567890', 'rendered');
    flushNow();
    await settle();
    const sent = JSON.parse(beacons[0]!) as { url: string };
    expect(sent.url).toBe(`${window.location.origin}/article`);
    expect(beacons[0]).not.toContain('private');
    // The texts go to the ad request only, never with events.
    expect(beacons[0]).not.toContain('Australia');
  });

  it('leaves out empty page texts and never cuts an emoji in half', async () => {
    document.title = `${'a'.repeat(149)}😀 more`;
    answers = [BANNER];
    await boot('<div class="adspherio-unit" data-unit="UNIT1"></div>');
    await settle();
    const body = requests[0]!.body;
    expect(body.pt).toBe('a'.repeat(149));
    expect(body).not.toHaveProperty('pd');
    expect(body).not.toHaveProperty('pk');
  });

  it('shows a video in a shadow root', async () => {
    answers = [
      {
        ...BANNER,
        format: 'video',
        banner: undefined,
        video: {
          url: 'https://cdn.example/v.mp4',
          posterUrl: null,
          durationMs: 15000,
          width: 16,
          height: 9,
          skippable: true,
          skipAfterSeconds: 5,
          ctaText: 'Shop now',
          companion: null,
        },
      },
    ];
    await boot('<div class="adspherio-unit" data-unit="V1"></div>');
    await settle();
    const unit = document.querySelector<HTMLElement>('.adspherio-unit')!;
    expect(unit.getAttribute('data-adspherio-state')).toBe('filled');
    const host = Array.from(unit.querySelectorAll('div')).find((div) => div.shadowRoot)!;
    const video = host.shadowRoot?.querySelector('video');
    expect(video?.getAttribute('src')).toBe('https://cdn.example/v.mp4');
    expect(video?.muted).toBe(true);
    expect(host.shadowRoot?.textContent).toContain('Shop now');
  });
});
