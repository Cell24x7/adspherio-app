/**
 * Plan 15 batch 4 (M13): publisher apps (menu, add-app dialog, app page, keys, SDK versions),
 * app units and their SDK code, the advertiser's channels, the admin app review and settings, and
 * the reports.
 */
import { fraudSettingsSchema, businessSettingsSchema } from '@adspherio/shared';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { rowLabel } from '@/lib/reports';
import { AdUnitFormDialog, UnitCodeDialog } from '@/pages/publisher/AdUnitDialogs';

import {
  campaign,
  fail,
  json,
  publicConfig,
  renderAt,
  renderWithProviders,
  site,
  stubApi,
} from './fixtures/m12';
import {
  FAKE_KEY_1,
  FAKE_KEY_2,
  app,
  appCode,
  appUnit,
  preview,
  sdkVersions,
} from './fixtures/m13';

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const bodyOf = <T,>(
  calls: { method: string; path: string; body: unknown }[],
  method: string,
  path: string,
) => calls.find((call) => call.method === method && call.path === path)?.body as T | undefined;

describe('publisher menu: Apps (plan 15 P15)', () => {
  it('shows Apps while apps are switched on', async () => {
    stubApi('publisher', () => null, { publicConfig: publicConfig({ appsEnabled: true }) });
    renderAt('/publisher/install-guide');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Apps' })).toBeTruthy();
  });

  it('hides Apps while switched off and the publisher has none', async () => {
    const calls = stubApi('publisher', ({ path }) =>
      path === '/publisher/apps' ? json([]) : null,
    );
    renderAt('/publisher/install-guide');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(calls.some((call) => call.path === '/publisher/apps')).toBe(true));
    expect(within(nav).queryByRole('link', { name: 'Apps' })).toBeNull();
  });

  it('keeps Apps while switched off when the publisher already has apps', async () => {
    stubApi('publisher', ({ path }) => (path === '/publisher/apps' ? json([app()]) : null));
    renderAt('/publisher/install-guide');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Apps' })).toBeTruthy();
  });
});

describe('publisher: add an app (plan 15 P5–P9)', () => {
  const enabled = { publicConfig: publicConfig({ appsEnabled: true }) };

  it('looks the link up, shows the store preview and adds the app', async () => {
    const calls = stubApi(
      'publisher',
      ({ method, path }) => {
        if (path === '/publisher/apps' && method === 'GET') return json([]);
        if (path === '/publisher/apps/lookup') return json(preview());
        if (path === '/publisher/apps' && method === 'POST') return json(app());
        if (path === '/publisher/apps/a1') return json(app());
        return null;
      },
      enabled,
    );
    const user = userEvent.setup();
    const router = renderAt('/publisher/apps');
    await user.click((await screen.findAllByRole('button', { name: /Add app/ }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Store link'), 'not a link');
    await user.click(within(dialog).getByRole('button', { name: /Look up/ }));
    expect(await within(dialog).findByText(/Paste a Google Play or App Store link/)).toBeTruthy();
    expect(calls.some((call) => call.path === '/publisher/apps/lookup')).toBe(false);

    await user.clear(within(dialog).getByLabelText('Store link'));
    await user.type(
      within(dialog).getByLabelText('Store link'),
      'https://play.google.com/store/apps/details?id=in.example.cricketquiz',
    );
    await user.click(within(dialog).getByRole('button', { name: /Look up/ }));
    expect(await within(dialog).findByText('Cricket Quiz')).toBeTruthy();
    expect(within(dialog).getByText(/Example Games · Sports/)).toBeTruthy();
    expect(within(dialog).getByText('Android')).toBeTruthy();
    expect(within(dialog).getByText('https://example-games.in/app-ads.txt')).toBeTruthy();
    // The category is suggested from the store genre.
    expect(within(dialog).getByText(/Suggested from the store genre/)).toBeTruthy();

    // The children's question must be answered.
    await user.click(within(dialog).getByRole('button', { name: 'Add app' }));
    expect(await within(dialog).findByText('Answer this question')).toBeTruthy();
    const question = within(dialog).getByRole('radiogroup', {
      name: 'Is this app made for children?',
    });
    await user.click(within(question).getByRole('radio', { name: 'No' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add app' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'POST', '/publisher/apps')).toEqual({
        store: 'https://play.google.com/store/apps/details?id=in.example.cricketquiz',
        primaryCategory: 'sports',
        language: 'en',
        forChildren: false,
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/publisher/apps/a1'));
  });

  it('refuses apps made for children with the reason', async () => {
    const calls = stubApi(
      'publisher',
      ({ method, path }) => {
        if (path === '/publisher/apps' && method === 'GET') return json([]);
        if (path === '/publisher/apps/lookup') return json(preview());
        return null;
      },
      enabled,
    );
    const user = userEvent.setup();
    renderAt('/publisher/apps');
    await user.click((await screen.findAllByRole('button', { name: /Add app/ }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Store link'), 'in.example.cricketquiz');
    await user.click(within(dialog).getByRole('button', { name: /Look up/ }));
    const question = await within(dialog).findByRole('radiogroup', {
      name: 'Is this app made for children?',
    });
    await user.click(within(question).getByRole('radio', { name: 'Yes' }));
    const refusal = await within(dialog).findByText(/cannot accept apps made for children/);
    expect(refusal.getAttribute('role')).toBe('alert');
    expect(question.getAttribute('aria-describedby')).toContain(refusal.id);
    expect(within(dialog).getByRole('button', { name: 'Add app' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(within(dialog).queryByText('Main topic')).toBeNull();
    expect(calls.some((call) => call.method === 'POST' && call.path === '/publisher/apps')).toBe(
      false,
    );
  });

  it('cannot add an app the store lists for children, or one already added', async () => {
    let answer = preview({ forChildren: true, storeGenre: 'FAMILY' });
    stubApi(
      'publisher',
      ({ method, path }) => {
        if (path === '/publisher/apps' && method === 'GET') return json([]);
        if (path === '/publisher/apps/lookup') return json(answer);
        return null;
      },
      enabled,
    );
    const user = userEvent.setup();
    renderAt('/publisher/apps');
    await user.click((await screen.findAllByRole('button', { name: /Add app/ }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Store link'), 'in.example.cricketquiz');
    await user.click(within(dialog).getByRole('button', { name: /Look up/ }));
    expect(await within(dialog).findByText('Apps for children cannot be added')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Add app' }).hasAttribute('disabled')).toBe(
      true,
    );

    answer = preview({ alreadyAdded: true });
    await user.click(within(dialog).getByRole('button', { name: /Look up/ }));
    expect(await within(dialog).findByText('You have already added this app')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Add app' }).hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('asks for the name when the store page cannot be read, and shows API field errors', async () => {
    const calls = stubApi(
      'publisher',
      ({ method, path }) => {
        if (path === '/publisher/apps' && method === 'GET') return json([]);
        if (path === '/publisher/apps/lookup')
          return json(
            preview({
              storeStatus: 'unknown',
              name: null,
              developerName: null,
              developerDomain: null,
              suggestedCategory: null,
            }),
          );
        if (path === '/publisher/apps' && method === 'POST')
          return fail(400, {
            code: 'BAD_REQUEST',
            message: 'We could not read the store page. Enter the app name.',
            details: [{ path: 'name', message: 'Enter the app name' }],
          });
        return null;
      },
      enabled,
    );
    const user = userEvent.setup();
    renderAt('/publisher/apps');
    await user.click((await screen.findAllByRole('button', { name: /Add app/ }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Store link'), 'in.example.cricketquiz');
    await user.click(within(dialog).getByRole('button', { name: /Look up/ }));
    expect(await within(dialog).findByText('Store page not read')).toBeTruthy();
    expect(within(dialog).getByText('The store lists no developer website')).toBeTruthy();
    expect(within(dialog).getByLabelText('App name')).toBeTruthy();
    expect(within(dialog).getByText('What most of the app is about.')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('App name'), 'Cricket Quiz');
    await user.click(
      within(
        within(dialog).getByRole('radiogroup', { name: 'Is this app made for children?' }),
      ).getByRole('radio', { name: 'No' }),
    );
    await user.click(within(dialog).getByLabelText('Main topic'));
    await user.click(await screen.findByRole('option', { name: 'Sports' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add app' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'POST', '/publisher/apps')).toMatchObject({
        name: 'Cricket Quiz',
        primaryCategory: 'sports',
      }),
    );
    // The API's field error goes back onto the field, linked to it.
    const error = await within(dialog).findByText('Enter the app name');
    expect(within(dialog).getByLabelText('App name').getAttribute('aria-describedby')).toContain(
      error.id,
    );
  });
});

describe('publisher: the app page (plan 15 P7, P13, R4, R9, R20)', () => {
  it('shows the store listing and refreshes it', async () => {
    const calls = stubApi('publisher', ({ path }) => {
      if (path === '/publisher/apps/a1') return json(app({ status: 'approved' }));
      if (path === '/publisher/apps/a1/refresh-store')
        return json(app({ status: 'approved', name: 'Cricket Quiz 2' }));
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/apps/a1');
    expect(await screen.findByRole('heading', { name: 'Store listing' })).toBeTruthy();
    expect(screen.getByText('in.example.cricketquiz')).toBeTruthy();
    expect(screen.getByText('Game trivia')).toBeTruthy();
    expect(screen.getByText('Live in the store')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/publisher/apps/a1/refresh-store')).toBe(true),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Cricket Quiz 2' })).toBeTruthy();
  });

  it('opens on app-ads.txt until verified: the line, the file and Check now', async () => {
    const verified = app({
      status: 'pending_approval',
      adsTxt: { status: 'found', lastCheckedAt: '2026-12-14T05:00:00Z', line: 'x' },
    });
    const calls = stubApi('publisher', ({ path }) => {
      if (path === '/publisher/apps/a1') return json(app());
      if (path === '/publisher/apps/a1/verify')
        return json({ ok: true, method: 'app_ads_txt', message: 'found', site: verified });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/apps/a1');
    expect(await screen.findByText('Prove this app is yours')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'app-ads.txt' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByText('adspherio.com, pub-123, DIRECT')).toBeTruthy();
    expect(screen.getByText('https://example-games.in/app-ads.txt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy the app-ads.txt line' })).toBeTruthy();
    expect(screen.getByText('Not checked yet')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'POST' && call.path === '/publisher/apps/a1/verify'),
      ).toBe(true),
    );
    expect(await screen.findByText(/Our team now reviews your app/)).toBeTruthy();
    expect(await screen.findAllByText('Line found')).not.toHaveLength(0);
  });

  it('explains what to do when the store lists no developer website', async () => {
    stubApi('publisher', ({ path }) =>
      path === '/publisher/apps/a1' ? json(app({ domain: '' })) : null,
    );
    renderAt('/publisher/apps/a1');
    expect(await screen.findByText('Your store listing has no developer website')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check now' }).hasAttribute('disabled')).toBe(true);
  });

  it('turns location on only after the consent question', async () => {
    const calls = stubApi('publisher', ({ method, path }) => {
      if (path === '/publisher/apps/a1' && method === 'GET')
        return json(app({ status: 'approved' }));
      if (path === '/publisher/apps/a1' && method === 'PATCH')
        return json(app({ status: 'approved', app: { ...app().app, shareLocation: true } }));
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/apps/a1');
    const toggle = await screen.findByRole('switch', { name: 'Use the phone’s location for ads' });
    const described = toggle
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(described).toMatch(/rounded to about 1 km/);
    expect(described).toMatch(/privacy policy/);
    await user.click(toggle);
    const confirm = await screen.findByRole('dialog', { name: 'Share location for ads?' });
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'I have consent: turn on' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'PATCH', '/publisher/apps/a1')).toEqual({ shareLocation: true }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole('switch', { name: 'Use the phone’s location for ads' })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    );
  });

  it('shows, copies, makes and revokes app keys, and explains the key is not a secret', async () => {
    const two = app({
      status: 'approved',
      keys: [
        { id: 'k1', key: FAKE_KEY_1, createdAt: '2026-12-01T10:00:00.000Z' },
        { id: 'k2', key: FAKE_KEY_2, createdAt: '2026-12-13T10:00:00.000Z' },
      ],
    });
    const calls = stubApi('publisher', ({ method, path }) => {
      if (path === '/publisher/apps/a1')
        return json(app({ status: 'approved', keys: [two.keys[0]!] }));
      if (path === '/publisher/apps/a1/keys' && method === 'POST') return json(two);
      if (path === '/publisher/apps/a1/keys/k1' && method === 'DELETE')
        return json(app({ status: 'approved', keys: [two.keys[1]!] }));
      if (path === '/publisher/apps/a1/sdk-versions') return json(sdkVersions());
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/apps/a1?tab=sdk');
    expect(await screen.findByText(/anyone who unpacks the app can read it/)).toBeTruthy();
    expect(screen.getByText('app1pub')).toBeTruthy();
    // Hidden until asked.
    expect(screen.queryByText(FAKE_KEY_1)).toBeNull();
    const show = screen.getByRole('button', { name: 'Show the key made on 1 Dec 2026' });
    expect(show.getAttribute('aria-pressed')).toBe('false');
    await user.click(show);
    expect(screen.getByText(FAKE_KEY_1)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy the key made on 1 Dec 2026' }));
    expect(await navigator.clipboard.readText()).toBe(FAKE_KEY_1);
    // One key: it cannot be revoked.
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /Make a new key/ }));
    expect(await screen.findByText(/Key made on 13 Dec 2026/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Make a new key/ }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(screen.getByText(/at most 2 keys. Revoke the old one first/)).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: 'Revoke' })[0]!);
    const confirm = await screen.findByRole('dialog', { name: 'Revoke this key?' });
    expect(within(confirm).getByText(/get no ads from now on/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Revoke key' }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === 'DELETE' && call.path === '/publisher/apps/a1/keys/k1',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText(/Key made on 1 Dec 2026/)).toBeNull());
  });

  it('warns about SDK versions older than the latest and below the minimum', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === '/publisher/apps/a1') return json(app({ status: 'approved' }));
      if (path === '/publisher/apps/a1/sdk-versions')
        return json(
          sdkVersions([
            { version: '1.2.0', requests: 900, lastSeen: '2026-12-14', warning: 'none' },
            { version: '1.1.0', requests: 80, lastSeen: '2026-12-13', warning: 'update' },
            { version: '1.0.0', requests: 20, lastSeen: '2026-12-12', warning: 'unsupported' },
          ]),
        );
      return null;
    });
    renderAt('/publisher/apps/a1?tab=sdk');
    expect(await screen.findByText('Some people use an SDK that is too old')).toBeTruthy();
    expect(screen.getByText(/older than 1.1.0 are no longer supported/)).toBeTruthy();
    // Each row says its state in words, not only in colour.
    expect(screen.getByText('Up to date')).toBeTruthy();
    expect(screen.getByText('Update available')).toBeTruthy();
    expect(screen.getByText('Too old: update now')).toBeTruthy();
  });

  it('shows a softer warning when only an update is out, and a note with no traffic', async () => {
    let versions = sdkVersions([
      { version: '1.1.0', requests: 80, lastSeen: '2026-12-13', warning: 'update' },
    ]);
    stubApi('publisher', ({ path }) => {
      if (path === '/publisher/apps/a1') return json(app({ status: 'approved' }));
      if (path === '/publisher/apps/a1/sdk-versions') return json(versions);
      return null;
    });
    renderAt('/publisher/apps/a1?tab=sdk');
    expect(await screen.findByText('A newer SDK is out')).toBeTruthy();
    expect(screen.queryByText('Some people use an SDK that is too old')).toBeNull();
    cleanup();
    queryClient.clear();
    versions = sdkVersions();
    renderAt('/publisher/apps/a1?tab=sdk');
    expect(await screen.findByText(/No SDK traffic in the last 7 days/)).toBeTruthy();
  });

  it('lists the app’s units with app wording', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === '/publisher/apps/a1') return json(app({ status: 'approved', adUnitCount: 2 }));
      if (path === '/publisher/sites/a1/units')
        return json([
          appUnit(),
          appUnit({
            id: 'u10',
            publicId: 'unit10',
            name: 'Level end',
            format: 'video',
            sizes: [],
            video: {
              placement: 'outstream',
              position: null,
              skipAfterSeconds: null,
              maxDurationSeconds: null,
            },
            interstitial: { minIntervalSeconds: 90 },
          }),
        ]);
      return null;
    });
    renderAt('/publisher/apps/a1?tab=units');
    expect(await screen.findByText('Home bottom')).toBeTruthy();
    expect(screen.getByText('Banner 320×50')).toBeTruthy();
    expect(screen.getByText('Interstitial · video · at most 1 every 90 s')).toBeTruthy();
    expect(screen.getAllByText('No ad views yet')).toHaveLength(2);
    expect(screen.getAllByText('Bottom of the screen')).toHaveLength(2);
  });
});

describe('publisher: app units (plan 15 U1–U6)', () => {
  const renderDialog = () =>
    renderWithProviders(
      <AdUnitFormDialog siteId="a1" app={{ platform: 'android' }} open onOpenChange={() => {}} />,
    );

  it('offers only the app banner sizes and no "when there is no ad" choice', async () => {
    const calls = stubApi('publisher', ({ method, path }) =>
      method === 'POST' && path === '/publisher/sites/a1/units' ? json(appUnit()) : null,
    );
    const user = userEvent.setup();
    renderDialog();
    const sizes = await screen.findByRole('radiogroup', { name: 'Size' });
    expect(within(sizes).getAllByRole('radio')).toHaveLength(4);
    expect(within(sizes).getByRole('radio', { name: /728×90 .*tablets/ })).toBeTruthy();
    expect(screen.queryByText(/300×600/)).toBeNull();
    expect(screen.queryByText('When there is no ad')).toBeNull();
    await user.type(screen.getByLabelText('Name'), 'Home bottom');
    await user.click(within(sizes).getByRole('radio', { name: /300×250/ }));
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'POST', '/publisher/sites/a1/units')).toMatchObject({
        name: 'Home bottom',
        format: 'banner',
        sizes: ['300x250'],
        placement: 'footer',
        noFill: { behavior: 'collapse' },
      }),
    );
  });

  it('creates a video interstitial with its interval', async () => {
    const calls = stubApi('publisher', ({ method, path }) =>
      method === 'POST' && path === '/publisher/sites/a1/units' ? json(appUnit()) : null,
    );
    const user = userEvent.setup();
    renderDialog();
    const types = await screen.findByRole('radiogroup', { name: 'Type' });
    await user.click(within(types).getByRole('radio', { name: /Interstitial/ }));
    const kind = await screen.findByRole('radiogroup', { name: 'Image or video' });
    await user.click(within(kind).getByRole('radio', { name: /Video/ }));
    const interval = screen.getByLabelText('At most one every (seconds)');
    expect(
      document.getElementById(interval.getAttribute('aria-describedby')!.split(' ')[0]!)
        ?.textContent,
    ).toMatch(/never as the app opens/);
    await user.clear(interval);
    await user.type(interval, '10');
    await user.type(screen.getByLabelText('Name'), 'Level end');
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    expect(await screen.findByText('At least 30 seconds')).toBeTruthy();
    await user.clear(screen.getByLabelText('At most one every (seconds)'));
    await user.type(screen.getByLabelText('At most one every (seconds)'), '120');
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'POST', '/publisher/sites/a1/units')).toMatchObject({
        format: 'video',
        sizes: [],
        video: { placement: 'outstream' },
        interstitial: { minIntervalSeconds: 120 },
      }),
    );
  });

  it('creates an image interstitial (the server picks the size)', async () => {
    const calls = stubApi('publisher', ({ method, path }) =>
      method === 'POST' && path === '/publisher/sites/a1/units' ? json(appUnit()) : null,
    );
    const user = userEvent.setup();
    renderDialog();
    const types = await screen.findByRole('radiogroup', { name: 'Type' });
    await user.click(within(types).getByRole('radio', { name: /Interstitial/ }));
    expect(screen.getByText(/Picks 320×480, 480×320, 768×1024 or 1024×768/)).toBeTruthy();
    await user.type(screen.getByLabelText('Name'), 'Between levels');
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'POST', '/publisher/sites/a1/units')).toMatchObject({
        format: 'banner',
        sizes: [],
        interstitial: { minIntervalSeconds: 60 },
      }),
    );
  });

  it('creates a native unit with a count and label, without layout choices or CSS', async () => {
    const calls = stubApi('publisher', ({ method, path }) =>
      method === 'POST' && path === '/publisher/sites/a1/units' ? json(appUnit()) : null,
    );
    const user = userEvent.setup();
    renderDialog();
    const types = await screen.findByRole('radiogroup', { name: 'Type' });
    await user.click(within(types).getByRole('radio', { name: /Native/ }));
    expect(screen.queryByText('Layout')).toBeNull();
    expect(screen.queryByLabelText(/Your CSS/)).toBeNull();
    const label = screen.getByRole('radiogroup', { name: 'Label on every ad' });
    await user.click(within(label).getByRole('radio', { name: 'Ad' }));
    await user.type(screen.getByLabelText('Name'), 'Feed');
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'POST', '/publisher/sites/a1/units')).toMatchObject({
        format: 'native',
        native: { layout: 'in_feed', count: 1, label: 'ad' },
      }),
    );
  });

  it('keeps the type fixed on edit and sends the interval', async () => {
    const calls = stubApi('publisher', ({ method, path }) =>
      method === 'PUT' && path === '/publisher/units/u9' ? json(appUnit()) : null,
    );
    const user = userEvent.setup();
    renderWithProviders(
      <AdUnitFormDialog
        siteId="a1"
        app={{ platform: 'android' }}
        unit={appUnit({
          sizes: ['320x480', '480x320', '768x1024', '1024x768'],
          interstitial: { minIntervalSeconds: 45 },
        })}
        open
        onOpenChange={() => {}}
      />,
    );
    const types = await screen.findByRole('radiogroup', { name: 'Type' });
    expect(
      within(types)
        .getByRole('radio', { name: /Interstitial/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      within(types)
        .getByRole('radio', { name: /Banner/ })
        .hasAttribute('disabled'),
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'PUT', '/publisher/units/u9')).toMatchObject({
        format: 'banner',
        interstitial: { minIntervalSeconds: 45 },
      }),
    );
  });
});

describe('publisher: SDK code of an app unit (plan 15 U8, R11)', () => {
  it('shows Gradle and Kotlin for Android with copy buttons and the test ids', async () => {
    const user = userEvent.setup();
    renderWithProviders(<UnitCodeDialog unit={appUnit()} onOpenChange={() => {}} />);
    expect(await screen.findByRole('heading', { name: 'Add the SDK to your app' })).toBeTruthy();
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toEqual(['Gradle', 'Kotlin']);
    expect(screen.getByText('implementation("com.adspherio:sdk:1.0.0")')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy Gradle: build.gradle.kts' }));
    expect(await navigator.clipboard.readText()).toBe('implementation("com.adspherio:sdk:1.0.0")');
    await user.click(screen.getByRole('tab', { name: 'Kotlin' }));
    expect(await screen.findByText(/BannerView\(this, "unit9"/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy Kotlin: 2. Ad unit: Home bottom' }));
    expect(await navigator.clipboard.readText()).toBe(appCode().kotlinUnit);
    expect(screen.getByText('YOUR_APP_KEY')).toBeTruthy();
    expect(screen.getByText('AdspherioConfig(testMode = true)')).toBeTruthy();
    expect(screen.getByText('adsp-test-app')).toBeTruthy();
    expect(screen.getByText('adsp-test-banner')).toBeTruthy();
  });

  it('shows SwiftPM, CocoaPods and Swift for iOS, and the interstitial test id', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <UnitCodeDialog
        unit={appUnit({
          interstitial: { minIntervalSeconds: 60 },
          code: appCode({ platform: 'ios' }),
        })}
        onOpenChange={() => {}}
      />,
    );
    const tabs = (await screen.findAllByRole('tab')).map((tab) => tab.textContent);
    expect(tabs).toEqual(['SwiftPM', 'CocoaPods', 'Swift']);
    expect(screen.getByText(appCode().spm)).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'CocoaPods' }));
    expect(await screen.findByText(appCode().podfile)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy CocoaPods: Podfile' })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Swift' }));
    expect(await screen.findByText(appCode().swiftInit)).toBeTruthy();
    expect(screen.getByText('AdspherioConfig(testMode: true)')).toBeTruthy();
    expect(screen.getByText('adsp-test-interstitial')).toBeTruthy();
  });

  it('keeps the website code as it was', async () => {
    renderWithProviders(
      <UnitCodeDialog
        unit={appUnit({
          code: {
            kind: 'web',
            siteScript: 'S',
            unitDiv: 'D',
            testUrl: 'https://x.in/?adspherio_test=1',
            vastUrl: null,
          },
        })}
        onOpenChange={() => {}}
      />,
    );
    expect(
      await screen.findByRole('heading', { name: 'Add the code to your website' }),
    ).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
  });
});

describe('website verification (fix)', () => {
  it('offers only the three website methods, not app-ads.txt', async () => {
    stubApi('publisher', ({ path }) =>
      path === '/publisher/sites/s1' ? json(site({ status: 'pending_verification' })) : null,
    );
    renderAt('/publisher/sites/s1');
    await screen.findByRole('heading', { name: /Ownership/ });
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toContain('Meta tag');
    expect(tabs).not.toContain('app-ads.txt');
  });
});

describe('advertiser: websites, apps or both (plan 15 R18)', () => {
  it('says an older campaign shows on websites only, and saves Both', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1') return json(campaign({ wizardStep: 'placement' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=placement');
    const group = await screen.findByRole('radiogroup', { name: 'Where should ads show?' });
    expect(
      within(group)
        .getByRole('radio', { name: /^Websites/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    const note = document.getElementById('channel-websites-only');
    expect(note?.textContent).toMatch(/made before apps were added show on websites only/);
    expect(group.getAttribute('aria-describedby')).toContain('channel-websites-only');
    await user.click(within(group).getByRole('radio', { name: /Both/ }));
    expect(screen.getByRole('radiogroup', { name: 'Which websites and apps' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() =>
      expect(
        (
          calls.find((call) => call.method === 'PATCH')?.body as {
            placement: { channels: string[] };
          }
        )?.placement.channels,
      ).toEqual(['web', 'app']),
    );
  });

  it('starts new campaigns on both', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1')
        return json(
          campaign({
            wizardStep: 'placement',
            placement: { ...campaign().placement, channels: ['web', 'app'] },
          }),
        );
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    renderAt('/advertiser/campaigns/c1/setup?step=placement');
    const group = await screen.findByRole('radiogroup', { name: 'Where should ads show?' });
    expect(within(group).getByRole('radio', { name: /Both/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(document.getElementById('channel-websites-only')).toBeNull();
  });

  it('lists apps with a platform badge in the site picker, for the chosen channels', async () => {
    const calls = stubApi('advertiser', ({ path, query }) => {
      if (path === '/advertiser/campaigns/c1')
        return json(
          campaign({
            wizardStep: 'placement',
            placement: { ...campaign().placement, type: 'sites', channels: ['app'] },
          }),
        );
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/advertiser/directory/sites' && !query.get('ids'))
        return json(
          [
            {
              id: 'a1',
              name: 'Cricket Quiz (Android)',
              domain: 'example-games.in',
              kind: 'app',
              platform: 'android',
              iconUrl: null,
              primaryCategory: 'sports',
              secondaryCategory: null,
              language: 'en',
              approxDailyImpressions: 5000,
            },
          ],
          { page: 1, limit: 10, total: 1, totalPages: 1 },
        );
      return null;
    });
    renderAt('/advertiser/campaigns/c1/setup?step=placement');
    expect(await screen.findByText('Cricket Quiz')).toBeTruthy();
    expect(screen.getByText('Android')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Search apps' })).toBeTruthy();
    expect(
      calls.find((call) => call.path === '/advertiser/directory/sites')?.query.get('channels'),
    ).toBe('app');
  });

  it('marks the interstitial sizes as apps only in the ad editor', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1') return json(campaign({ wizardStep: 'ads' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=ads');
    await user.click(await screen.findByRole('button', { name: /Add banner ad/ }));
    const sizes = await screen.findByLabelText('Sizes');
    await user.click(sizes);
    await user.click(
      await screen.findByRole('option', { name: /320×480 Interstitial .*apps only/ }),
    );
    const note = await screen.findByText(/320×480 shows only in apps, full screen/);
    expect(note.textContent).toMatch(/This campaign shows on websites only/);
  });
});

describe('admin: apps in review (plan 15 P9–P11)', () => {
  it('filters the list to apps', async () => {
    const calls = stubApi('admin', ({ path }) =>
      path === '/admin/sites'
        ? json(
            [
              {
                ...app({ status: 'pending_approval' }),
                publisher: { id: 'p1', name: 'Riya', email: 'r@example.com', displayName: null },
              },
            ],
            {
              page: 1,
              limit: 20,
              total: 1,
              totalPages: 1,
            },
          )
        : null,
    );
    const user = userEvent.setup();
    renderAt('/admin/sites');
    expect(await screen.findByText('Cricket Quiz')).toBeTruthy();
    expect(screen.getByText('App · Example Games')).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Websites or apps' }));
    await user.click(await screen.findByRole('option', { name: 'Apps' }));
    await waitFor(() =>
      expect(
        calls
          .filter((call) => call.path === '/admin/sites')
          .at(-1)
          ?.query.get('kind'),
      ).toBe('app'),
    );
  });

  it('shows the store details, other claims, and sets the developer domain', async () => {
    const calls = stubApi('admin', ({ method, path }) => {
      if (path === '/admin/sites/a1' && method === 'GET')
        return json({
          site: {
            ...app({
              status: 'pending_approval',
              domain: '',
              adsTxt: { status: 'error', lastCheckedAt: null, line: 'x' },
              app: { ...app().app, storeStatus: 'unknown', developerUrl: null },
            }),
            publisher: { id: 'p1', name: 'Riya', email: 'r@example.com', displayName: null },
          },
          otherPublishersWithDomain: 0,
          otherClaims: [{ siteId: 'a2', publisherId: 'p2', status: 'pending_verification' }],
          statusHistory: [],
          block: null,
          units: [],
        });
      if (path === '/admin/sites/a1/developer-domain')
        return Promise.resolve(new Response(null, { status: 204 }));
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/sites/a1');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Cricket Quiz (Android)' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open store page/ }).getAttribute('href')).toBe(
      app().app.storeUrl,
    );
    expect(screen.getAllByText('in.example.cricketquiz').length).toBeGreaterThan(0);
    expect(screen.getByText('Could not read app-ads.txt')).toBeTruthy();
    expect(screen.getByText('Other publishers claim this app')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open their record' }).getAttribute('href')).toBe(
      '/admin/sites/a2',
    );
    const domain = screen.getByLabelText('Domain');
    await user.type(domain, 'not a domain');
    expect(screen.getByRole('button', { name: 'Save domain' }).hasAttribute('disabled')).toBe(true);
    await user.clear(domain);
    await user.type(domain, 'example-games.in');
    // The note is required (security review L1).
    const note = screen.getByLabelText(/How you checked it/);
    await user.type(note, 'short');
    expect(screen.getByRole('button', { name: 'Save domain' }).hasAttribute('disabled')).toBe(true);
    await user.clear(note);
    await user.type(note, 'Checked the Play page by hand');
    await user.click(screen.getByRole('button', { name: 'Save domain' }));
    const confirm = await screen.findByRole('dialog', { name: 'Set the developer domain?' });
    await user.click(within(confirm).getByRole('button', { name: 'Save domain' }));
    await waitFor(() =>
      expect(bodyOf(calls, 'PUT', '/admin/sites/a1/developer-domain')).toEqual({
        domain: 'example-games.in',
        note: 'Checked the Play page by hand',
      }),
    );
  });

  it('hides the developer domain form when the store gives the developer website', async () => {
    stubApi('admin', ({ method, path }) =>
      path === '/admin/sites/a1' && method === 'GET'
        ? json({
            site: {
              ...app({ status: 'approved' }),
              publisher: { id: 'p1', name: 'Riya', email: 'r@example.com', displayName: null },
            },
            otherPublishersWithDomain: 0,
            otherClaims: [],
            statusHistory: [],
            block: null,
            units: [],
          })
        : null,
    );
    renderAt('/admin/sites/a1');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Cricket Quiz (Android)' }),
    ).toBeTruthy();
    expect(screen.queryByText('Developer domain')).toBeNull();
    expect(screen.queryByLabelText('Domain')).toBeNull();
  });

  it('has the apps switch and the app fraud settings, each explained', async () => {
    stubApi('admin', ({ method, path }) => {
      if (method === 'GET' && path === '/admin/settings')
        return json([
          {
            key: 'business',
            values: businessSettingsSchema.parse({}),
            version: 1,
            updatedAt: null,
            updatedBy: null,
          },
          {
            key: 'fraud',
            values: fraudSettingsSchema.parse({}),
            version: 1,
            updatedAt: null,
            updatedBy: null,
          },
        ]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/settings');
    const apps = await screen.findByRole('switch', { name: 'Publisher apps and the SDKs' });
    expect(apps.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(apps.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /publishers cannot add apps/,
    );
    await user.click(screen.getByRole('tab', { name: /Fraud/ }));
    const emulators = await screen.findByRole('switch', { name: 'Mark emulators invalid' });
    expect(emulators.getAttribute('aria-checked')).toBe('true');
    const rooted = screen.getByRole('switch', { name: 'Mark rooted or jailbroken phones invalid' });
    expect(rooted.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(rooted.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /many real people in India use rooted phones/,
    );
    expect(
      screen
        .getByRole('switch', { name: 'Bill app events from a new IP address' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      screen.getByLabelText<HTMLInputElement>('Ad requests per app install per minute').value,
    ).toBe('30');
    expect(screen.getByLabelText<HTMLInputElement>('Clicks per app install per hour').value).toBe(
      '10',
    );
    expect(
      screen.getByLabelText<HTMLInputElement>('New app installs per IP address per hour').value,
    ).toBe('100');
  });

  it('names the app invalid reasons on the fraud page', async () => {
    stubApi('admin', ({ path }) =>
      path === '/admin/fraud/overview'
        ? json({
            days: 7,
            totals: {
              impressions: 0,
              invalidImpressions: 0,
              clicks: 0,
              invalidClicks: 0,
              invalidRate: null,
            },
            trend: [],
            sites: [],
            publishers: [],
            suspiciousIps: [
              {
                ipHash: 'abcdef123456',
                invalidEvents: 9,
                reasons: ['emulator', 'app_mismatch', 'interstitial_too_often'],
                sites: 1,
              },
            ],
            alerts: [],
          })
        : null,
    );
    renderAt('/admin/fraud');
    expect(await screen.findByText('Emulator')).toBeTruthy();
    expect(screen.getByText('App or install does not match')).toBeTruthy();
    expect(screen.getByText('Interstitial shown too often')).toBeTruthy();
  });
});

describe('reports: websites and apps (plan 15 R19)', () => {
  it('names the channel and interstitial rows', () => {
    expect(rowLabel('channel', { key: 'web', label: 'web' })).toBe('Websites');
    expect(rowLabel('channel', { key: 'app', label: 'app' })).toBe('Apps');
    expect(rowLabel('channel', { key: 'unknown', label: 'Removed website or app' })).toBe(
      'Removed website or app',
    );
    expect(rowLabel('unitType', { key: 'interstitial', label: 'interstitial' })).toBe(
      'Interstitial',
    );
  });

  it('offers the Websites / apps grouping and lists apps in the publisher filter', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === '/publisher/sites') return json([site()]);
      if (path === '/publisher/apps') return json([app({ status: 'approved' })]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/reports');
    expect(await screen.findByRole('tab', { name: 'Websites / apps' })).toBeTruthy();
    const filter = await screen.findByRole('combobox', { name: 'Website or app' });
    await user.click(filter);
    expect(await screen.findByRole('option', { name: 'Cricket Quiz (Android)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'news.example.in' })).toBeTruthy();
  });
});
