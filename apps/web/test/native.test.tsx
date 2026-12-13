/** Plan 14 batch 4: native ads in the ad editor, the previews, ad review and the unit dialog. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  sanitiseNativeCss,
  type AdInfo,
  type AdNativeInfo,
  type AdUnitInfo,
} from '@adspherio/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import {
  NATIVE_CSS_EXAMPLE,
  checkNativeImage,
  nativeLength,
  nativeSizeProblem,
} from '@/lib/native';
import { queryClient } from '@/lib/queryClient';
import { AdEditor } from '@/pages/campaigns/AdEditor';
import { NativePreview } from '@/pages/campaigns/NativePreview';
import { AdUnitFormDialog } from '@/pages/publisher/AdUnitDialogs';

import {
  fail,
  json,
  previewText,
  renderAt,
  renderWithProviders as wrap,
  site,
  stubApi,
  unit,
} from './fixtures/m12';

const image = (key: string, width: number, height: number) => ({
  key,
  url: `https://cdn.adspherio.com/${key}`,
  smallUrl: `https://cdn.adspherio.com/small-${key}`,
  mime: 'image/jpeg',
  bytes: 120 * 1024,
  width,
  height,
});

const native = (overrides: Partial<AdNativeInfo> = {}): AdNativeInfo => ({
  headline: 'Monsoon sale: 40% off',
  body: 'Light rain jackets for the city.',
  brandName: 'Shree Fashion',
  ctaKey: 'shop_now',
  ctaLabel: 'Shop now',
  image: image('creatives/images/main.jpg', 1200, 628),
  squareImage: null,
  logo: image('creatives/images/logo.png', 256, 256),
  ...overrides,
});

const nativeAd = (overrides: Partial<AdInfo> = {}): AdInfo => ({
  id: 'a1',
  campaignId: 'c1',
  name: 'Monsoon native',
  format: 'native',
  status: 'draft',
  altText: null,
  categorySlug: 'fashion',
  appendClickId: true,
  policyAcceptedAt: '2026-12-08T00:00:00Z',
  review: null,
  pendingChange: null,
  adminHold: null,
  pausedBy: null,
  submittedAt: null,
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-08T00:00:00Z',
  banners: [],
  video: null,
  native: native(),
  landingUrl: 'https://shop.example.com/sale',
  landingDomain: 'shop.example.com',
  ...overrides,
});

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('native preview (plan 14 N6, N11, N12)', () => {
  it('shows the ad in all three layouts with the label, as text', () => {
    const { container } = render(
      <NativePreview
        ad={{
          headline: '<script>alert(1)</script> Sale',
          body: 'Light jackets',
          brandName: 'Shree',
          ctaLabel: 'Shop now',
          imageUrl: 'https://cdn.adspherio.com/main.jpg',
          squareUrl: null,
          logoUrl: 'https://cdn.adspherio.com/logo.png',
        }}
      />,
    );
    expect(screen.getByText('In the feed · in a sample page')).toBeTruthy();
    expect(screen.getByText('Recommended ads row · in a sample page')).toBeTruthy();
    expect(screen.getByText('Side card · in a sample page')).toBeTruthy();
    const hosts = container.querySelectorAll('[data-native-preview]');
    expect(hosts).toHaveLength(3);
    for (const host of hosts) {
      const root = host.shadowRoot!;
      expect(root.querySelector('.adsp-label')?.textContent).toContain('Sponsored');
      // Markup in advertiser text stays text.
      expect(root.querySelector('script')).toBeNull();
      expect(root.querySelector('.adsp-title')?.textContent).toBe('<script>alert(1)</script> Sale');
      // The label rule comes last and wins.
      const styles = root.querySelectorAll('style');
      expect(styles[styles.length - 1]?.textContent).toMatch(
        /^\.adsp-label\{all:initial!important/,
      );
    }
    expect(hosts[2]!.shadowRoot!.querySelector('.adsp-side_card')).toBeTruthy();
  });
});

describe('native preview styles match the ad tag (plan 14 N11, N12)', () => {
  it('uses the same base and label CSS as packages/ad-tag/src/native.ts', () => {
    const constant = (source: string, name: string) => {
      const match = new RegExp(`const ${name} =([\\s\\S]*?);\\n`).exec(source);
      return [...(match?.[1] ?? '').matchAll(/'([^']*)'/g)].map((part) => part[1]).join('');
    };
    const read = (path: string) =>
      readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    const tag = read('../../../packages/ad-tag/src/native.ts');
    const web = read('../src/pages/campaigns/NativePreview.tsx');
    for (const name of ['BASE', 'LABEL']) {
      expect(constant(web, name)).not.toBe('');
      expect(constant(web, name)).toBe(constant(tag, name));
    }
    // The label: own rule, all:initial, grey on white, 11 px system font, inline block, above the card.
    expect(constant(web, 'LABEL')).toMatch(
      /^\.adsp-label\{all:initial!important;display:inline-block!important;.*z-index:2!important;.*background:#fff!important;color:#5f6368!important;font:400 11px\/16px system-ui/,
    );
  });

  it('suggests CSS that the sanitiser accepts', () => {
    expect(sanitiseNativeCss(NATIVE_CSS_EXAMPLE)).toEqual({
      css: '.adsp-title{color:#1d4ed8}\n.adsp-cta{border-radius:8px}',
      errors: [],
    });
  });
});

describe('native image checks (plan 14 N2, N4)', () => {
  it('uses the same size rules and words as the API', () => {
    expect(nativeSizeProblem('image', 1200, 628)).toBeNull();
    expect(nativeSizeProblem('image', 1200, 630)).toBe(
      'This image is 1200×630. It must be exactly 1200×628.',
    );
    expect(nativeSizeProblem('logo', 200, 100)).toBe(
      'This image is 200×100. It must be square (1:1).',
    );
    expect(nativeSizeProblem('logo', 600, 600)).toBe(
      'This image is 600×600. It must be between 128 and 512 pixels wide.',
    );
    expect(nativeSizeProblem('squareImage', 800, 800)).toBeNull();
  });

  it('refuses GIFs and files over the limit before reading them', async () => {
    const gif = new File(['GIF89a'], 'a.gif', { type: 'image/gif' });
    expect(await checkNativeImage('image', gif, 300 * 1024)).toEqual({
      error: 'Use a JPG, PNG or WebP image. GIFs cannot be used in native ads.',
    });
    const big = new File([new Uint8Array(301 * 1024)], 'a.jpg', { type: 'image/jpeg' });
    expect(await checkNativeImage('image', big, 300 * 1024)).toEqual({
      error: 'The image is 301 KB. The limit is 300 KB.',
    });
  });

  it('counts characters like the API (spaces collapsed, emoji as one)', () => {
    expect(nativeLength('  Diwali   sale ')).toBe(11);
    expect(nativeLength('Sale 🎉')).toBe(6);
  });
});

describe('ad editor: native form (NAT-01)', () => {
  it('shows live counters, checks the texts and images, and sends the native fields', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (method === 'PUT' && path === '/advertiser/ads/a1') return json(nativeAd());
      return null;
    });
    const user = userEvent.setup();
    wrap(
      <AdEditor
        open
        onOpenChange={() => undefined}
        campaignId="c1"
        format="native"
        ad={nativeAd()}
      />,
    );
    const headline = await screen.findByLabelText('Headline');
    expect(screen.getByText('21 of 50 characters')).toBeTruthy();
    // The counter and hint are linked to the field.
    expect(headline.getAttribute('aria-describedby')).toContain('native-headline-count');

    await user.clear(headline);
    await user.type(headline, 'x'.repeat(53));
    expect(screen.getByText('53 of 50 characters: 3 too many')).toBeTruthy();
    expect(headline.getAttribute('aria-invalid')).toBe('true');

    // The button list and the uploads.
    expect(screen.getByRole('combobox', { name: 'Button' }).textContent).toContain('Shop now');
    expect(screen.getByRole('button', { name: 'Replace the main image' })).toBeTruthy();
    expect(screen.getByText('Square image')).toBeTruthy();
    // The live preview has the three layouts.
    expect(previewText()).toContain('Shree Fashion');

    await user.click(screen.getByRole('checkbox', { name: /ad content policy/ }));
    await user.click(screen.getByRole('button', { name: 'Save ad' }));
    expect(await screen.findByText('Use 2–50 characters')).toBeTruthy();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);

    await user.clear(headline);
    await user.type(headline, '  Monsoon   sale ');
    await user.click(screen.getByRole('button', { name: 'Save ad' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        format: 'native',
        name: 'Monsoon native',
        native: {
          headline: '  Monsoon   sale ',
          body: 'Light rain jackets for the city.',
          brandName: 'Shree Fashion',
          ctaKey: 'shop_now',
          imageKey: 'creatives/images/main.jpg',
          logoKey: 'creatives/images/logo.png',
        },
      }),
    );
    const sent = calls.find((call) => call.method === 'PUT')?.body as Record<string, unknown>;
    expect(sent).not.toHaveProperty('altText');
    expect(sent.native).not.toHaveProperty('squareImageKey');
  });

  it('asks for the main image and the logo on a new ad, and shows API field errors', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (method === 'POST' && path === '/advertiser/campaigns/c1/ads')
        return fail(400, {
          code: 'VALIDATION_ERROR',
          message: 'This image cannot be used',
          details: [{ path: 'native.imageKey', message: 'Animated images cannot be used' }],
        });
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdEditor open onOpenChange={() => undefined} campaignId="c1" format="native" />);
    expect(await screen.findByRole('heading', { name: 'New native ad' })).toBeTruthy();
    // No separate image description: the headline is the alt text.
    expect(screen.queryByLabelText(/Image description/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add ad' }));
    expect(await screen.findByText('Upload the main image (1200×628)')).toBeTruthy();
    expect(screen.getByText('Upload the logo')).toBeTruthy();
    expect(screen.getAllByText('Use 2–50 characters').length).toBeGreaterThan(0);
    expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/ads'))).toBe(false);
    // The upload box names its image.
    expect(screen.getByLabelText(/Drop the main image here/)).toBeTruthy();
  });
});

describe('admin ad review: native (plan 14 N6)', () => {
  it('shows the three layouts, the texts and each image with its size', async () => {
    stubApi('admin', ({ path }) => {
      if (path === '/admin/ads/a1')
        return json({
          ad: {
            ...nativeAd({ status: 'pending_review' }),
            advertiser: { id: 'u1', name: 'Riya', email: 'r@x.com', businessName: 'Shree' },
            campaign: { id: 'c1', name: 'Monsoon', status: 'pending_review' },
            queuedAt: '2026-12-08T00:00:00Z',
            isChange: false,
          },
          category: { name: 'Fashion', sensitive: false },
          statusHistory: [],
        });
      return null;
    });
    renderAt('/admin/ads/a1');
    expect(await screen.findByText('Main image: 1200×628 · 120 KB ·')).toBeTruthy();
    expect(screen.getByText('Logo: 256×256 · 120 KB ·')).toBeTruthy();
    expect(screen.getByText('Square image: none')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'open main image' }).getAttribute('href')).toBe(
      'https://cdn.adspherio.com/creatives/images/main.jpg',
    );
    expect(screen.getByText('Light rain jackets for the city.')).toBeTruthy();
    await waitFor(() => expect(previewText()).toContain('Sponsored'));
    expect(document.querySelectorAll('[data-native-preview]')).toHaveLength(3);
  });
});

describe('publisher: native ad unit (NAT-02)', () => {
  it('checks the CSS while typing, previews it, and saves only clean CSS', async () => {
    const created: AdUnitInfo = unit({ name: 'Feed', format: 'native' });
    const calls = stubApi('publisher', ({ method, path }) => {
      if (method === 'POST' && path === '/publisher/sites/s1/units') return json(created);
      return null;
    });
    const user = userEvent.setup();
    wrap(<AdUnitFormDialog siteId="s1" open onOpenChange={() => undefined} />);
    await user.type(await screen.findByLabelText('Name'), 'Feed');
    await user.click(screen.getByRole('radio', { name: 'Native' }));

    expect(screen.getByRole('radiogroup', { name: 'Layout' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Label on every ad' })).toBeTruthy();
    const css = screen.getByLabelText(/Your CSS/);
    await user.click(css);
    await user.paste('.adsp-label { display: none }');
    expect(
      await screen.findByText('The "Sponsored"/"Ad" label (.adsp-label) cannot be styled'),
    ).toBeTruthy();
    expect(css.getAttribute('aria-invalid')).toBe('true');
    expect(css.getAttribute('aria-describedby')).toContain('unit-native-css-errors');
    expect(
      screen.getByText('Shown without your CSS until the problems above are fixed.'),
    ).toBeTruthy();

    await user.clear(css);
    await user.paste('.adsp-title { color: #123456 !important }');
    expect(await screen.findByText('The CSS is allowed.')).toBeTruthy();
    const host = document.querySelector('[data-native-preview]')!;
    await waitFor(() =>
      expect(host.shadowRoot?.querySelector('style')?.textContent).toContain(
        '.adsp-title{color:#123456}',
      ),
    );
    expect(host.shadowRoot?.textContent).toContain('Sponsored');

    // A row of recommended ads starts with 4 ads, and the label can be "Ad".
    await user.click(screen.getByRole('radio', { name: /Recommended ads row/ }));
    await user.click(screen.getByRole('radio', { name: 'Ad' }));
    await waitFor(() => expect(host.shadowRoot?.querySelectorAll('.adsp-card')).toHaveLength(4));
    expect(host.shadowRoot?.querySelector('.adsp-label')?.textContent).toContain('Ad');

    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/publisher/sites/s1/units')
          ?.body,
      ).toMatchObject({
        name: 'Feed',
        format: 'native',
        sizes: [],
        native: {
          layout: 'content_recommendation',
          count: 4,
          label: 'ad',
          title: null,
          css: '.adsp-title{color:#123456}',
        },
      }),
    );
  });

  it('shows native units by layout in the unit list', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === '/publisher/sites/s1') return json(site());
      if (path === '/publisher/sites/s1/units')
        return json([
          unit({
            name: 'Feed',
            format: 'native',
            sizes: [],
            native: { layout: 'in_feed', count: 2, label: 'sponsored', title: null, css: null },
          }),
        ]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/sites/s1');
    await user.click(await screen.findByRole('tab', { name: 'Ad units' }));
    const table = await screen.findByRole('table');
    expect(await within(table).findByText('Native · In the feed · 2 ads')).toBeTruthy();
  });
});
