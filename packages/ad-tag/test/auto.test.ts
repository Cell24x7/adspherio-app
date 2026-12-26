/**
 * Auto ads (plan 19): the site script places the spaces from `GET /ad/v1/auto` itself, once
 * each, puts them back after the page swaps its content, and honours the page's opt-out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_START_DELAY_MS,
  autoOffHere,
  fetchAutoSlots,
  placeAutoSlots,
  type AutoSlot,
} from '../src/auto';

const TEXT = 'This is a paragraph with enough words to count as real content.';
const article = (count: number) =>
  `<header><p>${TEXT}</p></header><article>${Array.from(
    { length: count },
    (_, i) => `<p id="p${String(i + 1)}">${TEXT}</p>`,
  ).join('')}</article><footer>Footer</footer>`;

const IN_CONTENT: AutoSlot = { u: 'AUTOUNIT0001', p: 'in_content', n: 2 };
const END: AutoSlot = { u: 'AUTOUNIT0002', p: 'end_of_content' };
const ANCHOR: AutoSlot = { u: 'AUTOUNIT0003', p: 'anchor_bottom' };

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('placing auto spaces', () => {
  it('puts the in-content space after paragraph N of the article and the end space last', () => {
    document.body.innerHTML = article(5);
    expect(placeAutoSlots([IN_CONTENT, END])).toBe(2);
    const inContent = document.querySelector('[data-unit="AUTOUNIT0001"]')!;
    expect(inContent.previousElementSibling?.id).toBe('p2');
    expect(inContent.className).toContain('adspherio-unit');
    expect(document.querySelector('article')!.lastElementChild?.getAttribute('data-unit')).toBe(
      'AUTOUNIT0002',
    );
  });

  it('never adds a space twice and skips the in-content space on a short page', () => {
    document.body.innerHTML = article(1);
    expect(placeAutoSlots([IN_CONTENT, END])).toBe(1);
    expect(placeAutoSlots([IN_CONTENT, END])).toBe(0);
    expect(document.querySelectorAll('[data-unit="AUTOUNIT0002"]')).toHaveLength(1);
    expect(document.querySelector('[data-unit="AUTOUNIT0001"]')).toBeNull();
  });

  it('puts the end space above the footer when there is no article', () => {
    document.body.innerHTML = `<div><p>${TEXT}</p></div><footer>Footer</footer>`;
    placeAutoSlots([END]);
    expect(
      document.querySelector('footer')!.previousElementSibling?.getAttribute('data-unit'),
    ).toBe('AUTOUNIT0002');
  });

  it('places before or after a selector, and ignores a selector that is wrong or missing', () => {
    document.body.innerHTML = '<div class="hero">Hero</div><div id="comments"></div>';
    expect(
      placeAutoSlots([
        { u: 'AUTOUNIT0004', p: 'after_selector', sel: '.hero' },
        { u: 'AUTOUNIT0005', p: 'before_selector', sel: '#comments' },
        { u: 'AUTOUNIT0006', p: 'after_selector', sel: '[[bad' },
        { u: 'AUTOUNIT0007', p: 'after_selector', sel: '.missing' },
      ]),
    ).toBe(2);
    const hero = document.querySelector('.hero')!;
    expect(hero.nextElementSibling?.getAttribute('data-unit')).toBe('AUTOUNIT0004');
    expect(
      document.querySelector('#comments')!.previousElementSibling?.getAttribute('data-unit'),
    ).toBe('AUTOUNIT0005');
  });

  it('shows the bottom anchor only with an ad, and a closed anchor stays closed', async () => {
    document.body.innerHTML = article(3);
    placeAutoSlots([ANCHOR]);
    const bar = document.querySelector<HTMLElement>('.adspherio-anchor')!;
    expect(bar.style.position).toBe('fixed');
    expect(bar.style.visibility).toBe('hidden');
    bar.querySelector('.adspherio-unit')!.setAttribute('data-adspherio-state', 'filled');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bar.style.visibility).toBe('visible');
    bar.querySelector('button')!.click();
    expect(document.querySelector('.adspherio-anchor')).toBeNull();
    expect(placeAutoSlots([ANCHOR])).toBe(1);
    expect(document.querySelector('.adspherio-anchor')).toBeNull();
  });

  it('removes the anchor when there is no ad', async () => {
    document.body.innerHTML = article(3);
    placeAutoSlots([ANCHOR]);
    document
      .querySelector('.adspherio-anchor .adspherio-unit')!
      .setAttribute('data-adspherio-state', 'empty');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('.adspherio-anchor')).toBeNull();
  });

  it('places nothing on a page that opts out', () => {
    document.head.innerHTML = '<meta name="adspherio-auto" content="off">';
    document.body.innerHTML = article(5);
    expect(autoOffHere()).toBe(true);
    expect(placeAutoSlots([IN_CONTENT, END, ANCHOR])).toBe(0);
  });
});

describe('fetching auto spaces', () => {
  it('asks the ad server without cookies and keeps only well-formed spaces', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ slots: [IN_CONTENT, { u: '<bad>', p: 'end_of_content' }] })),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchAutoSlots('https://ads.adspherio.com', 'SITE123')).toEqual([IN_CONTENT]);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://ads.adspherio.com/ad/v1/auto?s=SITE123',
      expect.objectContaining({ credentials: 'omit' }),
    );
  });

  it('answers no spaces when the server fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );
    expect(await fetchAutoSlots('https://ads.adspherio.com', 'SITE123')).toEqual([]);
  });
});

describe('the site script with auto ads', () => {
  it('places the spaces after the page loads, fills them, and puts them back after the page changes', async () => {
    const requests: string[] = [];
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.includes('/ad/v1/auto'))
          return Promise.resolve(new Response(JSON.stringify({ slots: [IN_CONTENT, END] })));
        requests.push((JSON.parse(init?.body as string) as { u: string }).u);
        return Promise.resolve(
          new Response(JSON.stringify({ fill: false, noFill: { behavior: 'blank', html: null } })),
        );
      }),
    );
    delete (window as { adspherio?: unknown }).adspherio;
    document.body.innerHTML = article(4);
    const script = document.createElement('script');
    script.type = 'text/x-test';
    script.src = 'https://cdn.adspherio.com/tag.js';
    script.setAttribute('data-site', 'SITE123');
    document.head.appendChild(script);
    vi.resetModules();
    await import('../src/index');
    await new Promise((resolve) => setTimeout(resolve, AUTO_START_DELAY_MS + 100));
    expect(document.querySelectorAll('.adspherio-auto')).toHaveLength(2);
    expect(requests.sort()).toEqual(['AUTOUNIT0001', 'AUTOUNIT0002']);

    // A single-page app swaps the content: the spaces come back.
    document.body.innerHTML = article(4);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(document.querySelectorAll('.adspherio-auto')).toHaveLength(2);
  });
});
