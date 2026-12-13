/**
 * Plan 14 batch 4: the native format and the switches in the wizard, in-stream video (wizard,
 * unit dialog, VAST code, funnel filter) and the admin settings and dashboard.
 */
import { businessSettingsSchema, type AdminDashboard } from '@adspherio/shared';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { AdUnitFormDialog, UnitCodeDialog } from '@/pages/publisher/AdUnitDialogs';

import {
  campaign,
  fail,
  json,
  limits,
  publicConfig,
  renderAt,
  renderWithProviders,
  site,
  stubApi,
  unit,
} from './fixtures/m12';

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('campaign wizard: native format (NAT-01, plan 14 N5, S7)', () => {
  it('offers Native with its own floors for CPM and CPC', async () => {
    const calls = stubApi('advertiser', ({ method, path }) => {
      if (method === 'POST' && path === '/advertiser/campaigns')
        return json(campaign({ format: 'native', wizardStep: 'ads' }));
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/new');
    const formats = await screen.findByRole('radiogroup', { name: 'Ad format' });
    await user.click(within(formats).getByRole('radio', { name: /Native/ }));
    expect(await screen.findByText(/Minimum ₹20\.00\./)).toBeTruthy();
    const pricing = screen.getByRole('radiogroup', { name: 'You pay' });
    expect(within(pricing).getAllByRole('radio')).toHaveLength(2);
    expect(within(pricing).getByText('CPC')).toBeTruthy();
    await user.click(within(pricing).getByRole('radio', { name: /CPC/ }));
    expect(await screen.findByText(/Minimum ₹2\.50\./)).toBeTruthy();

    await user.type(screen.getByLabelText('Campaign name'), 'Monsoon native');
    await user.click(screen.getByRole('button', { name: 'Use suggested' }));
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/advertiser/campaigns')?.body,
      ).toMatchObject({ format: 'native', pricingModel: 'cpc' }),
    );
  });

  it('does not offer Native while native ads are switched off', async () => {
    stubApi('advertiser', () => null, { limits: limits({ nativeAdsEnabled: false }) });
    renderAt('/advertiser/campaigns/new');
    const formats = await screen.findByRole('radiogroup', { name: 'Ad format' });
    await waitFor(() => expect(within(formats).getAllByRole('radio')).toHaveLength(2));
    expect(within(formats).queryByRole('radio', { name: /Native/ })).toBeNull();
  });
});

describe('campaign wizard: where the video plays (VST-01, plan 14 V2)', () => {
  it('asks for video campaigns and saves the choice', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1')
        return json(campaign({ format: 'video', wizardStep: 'placement' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=placement');
    const group = await screen.findByRole('radiogroup', { name: 'Where should the video play?' });
    expect(within(group).getByRole('radio', { name: /Both/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
    await user.click(within(group).getByRole('radio', { name: /^In pages/ }));
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() =>
      expect(
        (
          calls.find((call) => call.method === 'PATCH')?.body as {
            placement: { videoPlacements: string[] };
          }
        )?.placement.videoPlacements,
      ).toEqual(['outstream']),
    );
  });

  it('cannot newly add in-stream while it is switched off', async () => {
    stubApi(
      'advertiser',
      ({ path }) => {
        if (path === '/advertiser/campaigns/c1')
          return json(
            campaign({
              format: 'video',
              wizardStep: 'placement',
              placement: { ...campaign().placement, videoPlacements: ['outstream'] },
            }),
          );
        if (path === '/advertiser/campaigns/c1/ads') return json([]);
        return null;
      },
      { limits: limits({ instreamVideoEnabled: false }) },
    );
    renderAt('/advertiser/campaigns/c1/setup?step=placement');
    const group = await screen.findByRole('radiogroup', { name: 'Where should the video play?' });
    await waitFor(() =>
      expect(
        within(group)
          .getByRole('radio', { name: /Before or during videos/ })
          .hasAttribute('disabled'),
      ).toBe(true),
    );
    expect(within(group).getByRole('radio', { name: /Both/ }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/switched off for now, so the video plays in pages only/)).toBeTruthy();
  });

  it('is not asked for banner campaigns', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1') return json(campaign({ wizardStep: 'placement' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    renderAt('/advertiser/campaigns/c1/setup?step=placement');
    expect(await screen.findByRole('radiogroup', { name: 'Which websites' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup', { name: 'Where should the video play?' })).toBeNull();
  });
});

describe('publisher: in-stream video unit (VST-01, VST-02)', () => {
  it('creates an in-stream unit with its position, skip and length', async () => {
    const calls = stubApi('publisher', ({ method, path }) => {
      if (method === 'POST' && path === '/publisher/sites/s1/units')
        return json(unit({ format: 'video' }));
      return null;
    });
    const user = userEvent.setup();
    renderWithProviders(<AdUnitFormDialog siteId="s1" open onOpenChange={() => undefined} />);
    await user.type(await screen.findByLabelText('Name'), 'Pre-roll');
    await user.click(screen.getByRole('radio', { name: 'Video' }));
    const where = screen.getByRole('radiogroup', { name: 'Where does the video play?' });
    await user.click(within(where).getByRole('radio', { name: /In my own video player/ }));
    await user.click(screen.getByRole('radio', { name: /During the video/ }));
    expect(screen.getByLabelText<HTMLInputElement>('Skip button after (seconds)').value).toBe('5');
    await user.click(screen.getByRole('checkbox', { name: 'Viewers can skip the ad' }));
    expect(screen.queryByLabelText('Skip button after (seconds)')).toBeNull();
    const longest = screen.getByLabelText('Longest ad (seconds)');
    // happy-dom cannot select the text of a number input, so the value is set directly.
    fireEvent.focus(longest);
    fireEvent.change(longest, { target: { value: '90' } });
    fireEvent.blur(longest);
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    expect(await screen.findByText('At most 60 seconds')).toBeTruthy();
    expect(longest.getAttribute('aria-invalid')).toBe('true');

    fireEvent.focus(longest);
    fireEvent.change(longest, { target: { value: '' } });
    expect((longest as HTMLInputElement).value).toBe('');
    fireEvent.change(longest, { target: { value: '20' } });
    fireEvent.blur(longest);
    expect((longest as HTMLInputElement).value).toBe('20');
    await user.click(screen.getByRole('button', { name: 'Create unit' }));
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === 'POST' && call.path === '/publisher/sites/s1/units')
          ?.body,
      ).toMatchObject({
        name: 'Pre-roll',
        format: 'video',
        sizes: [],
        video: {
          placement: 'instream',
          position: 'mid_roll',
          skipAfterSeconds: null,
          maxDurationSeconds: 20,
        },
      }),
    );
  });

  it('keeps where the video plays fixed when editing', async () => {
    stubApi('publisher');
    renderWithProviders(
      <AdUnitFormDialog
        siteId="s1"
        open
        onOpenChange={() => undefined}
        unit={unit({
          format: 'video',
          sizes: [],
          video: {
            placement: 'instream',
            position: 'pre_roll',
            skipAfterSeconds: 5,
            maxDurationSeconds: 30,
          },
        })}
      />,
    );
    const where = await screen.findByRole('radiogroup', { name: 'Where does the video play?' });
    expect(
      within(where)
        .getByRole('radio', { name: /In the page/ })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      screen.getByText('This cannot change. Make a new unit to play video the other way.'),
    ).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Longest ad (seconds)').value).toBe('30');
  });

  it('shows the VAST tag, a test tag, player examples and the help link', async () => {
    const user = userEvent.setup();
    const vastUrl = 'https://ads.adspherio.com/ad/v1/vast?unit=unit9';
    renderWithProviders(
      <UnitCodeDialog
        unit={unit({
          name: 'Pre-roll',
          format: 'video',
          sizes: [],
          video: {
            placement: 'instream',
            position: 'pre_roll',
            skipAfterSeconds: 5,
            maxDurationSeconds: 30,
          },
          code: { kind: 'web', siteScript: 's', unitDiv: 'd', testUrl: 't', vastUrl },
        })}
        onOpenChange={() => undefined}
      />,
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Add the VAST tag to your video player',
    });
    expect(within(dialog).getByText(vastUrl)).toBeTruthy();
    expect(within(dialog).getByText(`${vastUrl}&test=1`)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Copy the VAST tag URL' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Copy the test tag URL' })).toBeTruthy();
    // The page address goes in &url= (origin and path only) with a cache buster.
    expect(
      within(dialog).getByText(/encodeURIComponent\(location\.origin \+ location\.pathname\)/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('tab', { name: 'JW Player' }));
    expect(
      await within(dialog).findByText(/unit9&url=__page-url__&cb=__random-number__/),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('tab', { name: 'Google IMA SDK' }));
    expect(await within(dialog).findByText(/adsRequest\.adTagUrl/)).toBeTruthy();
    expect(
      within(dialog)
        .getByRole('link', { name: /How to set up in-stream video/ })
        .getAttribute('href'),
    ).toBe('https://adspherio.com/help/vast-setup');
    expect(within(dialog).getByText(/viewable after it has played for 2 seconds/)).toBeTruthy();
    // The page snippets are not shown for in-stream units.
    expect(within(dialog).queryByText('Site script')).toBeNull();
  });

  it('shows in-stream units as such in the unit list, with a VAST tag button', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === '/publisher/sites/s1') return json(site());
      if (path === '/publisher/sites/s1/units')
        return json([
          unit({
            name: 'Pre-roll',
            format: 'video',
            sizes: [],
            video: {
              placement: 'instream',
              position: 'mid_roll',
              skipAfterSeconds: null,
              maxDurationSeconds: 30,
            },
            code: {
              kind: 'web',
              siteScript: 's',
              unitDiv: 'd',
              testUrl: 't',
              vastUrl: 'https://x/vast',
            },
          }),
        ]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/sites/s1');
    await user.click(await screen.findByRole('tab', { name: 'Ad units' }));
    expect(await screen.findByText('Video in the player (in-stream) · mid-roll')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Get VAST tag' })).toBeTruthy();
  });
});

describe('publisher unit dialog: the switches (plan 14 S7)', () => {
  it('offers no Native and no in-stream for new units while they are switched off', async () => {
    const calls = stubApi('publisher', () => null, {
      publicConfig: publicConfig({ nativeAdsEnabled: false, instreamVideoEnabled: false }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AdUnitFormDialog siteId="s1" open onOpenChange={() => undefined} />);
    expect(
      await screen.findByText(
        'Native ads are switched off for now, so new units can be banner or video.',
      ),
    ).toBeTruthy();
    const formats = screen.getByRole('radiogroup', { name: 'Format' });
    expect(within(formats).queryByRole('radio', { name: 'Native' })).toBeNull();
    expect(within(formats).getAllByRole('radio')).toHaveLength(2);
    // The note is linked to the choice.
    const noteId = formats.getAttribute('aria-describedby')!.split(' ')[0]!;
    expect(document.getElementById(noteId)?.textContent).toContain('switched off');

    await user.click(within(formats).getByRole('radio', { name: 'Video' }));
    const where = screen.getByRole('radiogroup', { name: 'Where does the video play?' });
    expect(
      within(where)
        .getByRole('radio', { name: /In my own video player/ })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      within(where)
        .getByRole('radio', { name: /In the page/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByText(/Video in your own player is switched off for now/)).toBeTruthy();
    expect(calls.some((call) => call.path === '/public/config')).toBe(true);
  });

  it('keeps saved native and in-stream units editable while switched off', async () => {
    stubApi('publisher', () => null, {
      publicConfig: publicConfig({ nativeAdsEnabled: false, instreamVideoEnabled: false }),
    });
    const { unmount } = renderWithProviders(
      <AdUnitFormDialog
        siteId="s1"
        open
        onOpenChange={() => undefined}
        unit={unit({
          name: 'Feed',
          format: 'native',
          sizes: [],
          native: { layout: 'in_feed', count: 1, label: 'sponsored', title: null, css: null },
        })}
      />,
    );
    const native = await screen.findByRole('radio', { name: 'Native' });
    expect(native.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radiogroup', { name: 'Layout' })).toBeTruthy();
    expect(screen.getByLabelText(/Your CSS/).hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText(/Native ads are switched off/)).toBeNull();
    unmount();

    renderWithProviders(
      <AdUnitFormDialog
        siteId="s1"
        open
        onOpenChange={() => undefined}
        unit={unit({
          format: 'video',
          sizes: [],
          video: {
            placement: 'instream',
            position: 'pre_roll',
            skipAfterSeconds: 5,
            maxDurationSeconds: 30,
          },
        })}
      />,
    );
    expect(await screen.findByRole('radiogroup', { name: 'When the ad plays' })).toBeTruthy();
    expect(screen.queryByText(/Video in your own player is switched off/)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Longest ad (seconds)').disabled).toBe(false);
  });

  it('offers both while the public settings cannot load (the API still checks)', async () => {
    stubApi('publisher', ({ path }) =>
      path === '/public/config' ? fail(500, { code: 'INTERNAL', message: 'Down' }) : null,
    );
    renderWithProviders(<AdUnitFormDialog siteId="s1" open onOpenChange={() => undefined} />);
    expect(await screen.findByRole('radio', { name: 'Native' })).toBeTruthy();
  });
});

describe('video funnel: where the video played (plan 14 V21)', () => {
  it('filters by in-stream and says when an in-stream ad is viewable', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1')
        return json(campaign({ format: 'video', pricingModel: 'cpm', status: 'active' }));
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/reports/video-funnel')
        return json({
          from: '2026-11-13',
          to: '2026-12-12',
          totals: {
            starts: 0,
            q25: 0,
            q50: 0,
            q75: 0,
            completes: 0,
            views: 0,
            skips: 0,
            mutes: 0,
            unmutes: 0,
            viewRate: null,
            completionRate: null,
            averageWatchedShare: null,
            averageWatchSeconds: null,
          },
          rows: [],
        });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Video funnel' })).toBeTruthy();
    expect(screen.getByText(/viewable \(played 2 s\) after 2 seconds of play/)).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Where the video played' }));
    await user.click(await screen.findByRole('option', { name: 'In players (in-stream)' }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.path === '/reports/video-funnel' &&
            call.query.get('unitType') === 'video_instream',
        ),
      ).toBe(true),
    );
  });
});

describe('admin settings: native and the switches (plan 14 N5, S7)', () => {
  it('shows the native floors, the image limit and the three switches, and saves them', async () => {
    const values = businessSettingsSchema.parse({});
    const calls = stubApi('admin', ({ method, path }) => {
      if (method === 'GET' && path === '/admin/settings')
        return json([{ key: 'business', values, version: 3, updatedAt: null, updatedBy: null }]);
      if (method === 'PUT' && path === '/admin/settings/business')
        return json({ key: 'business', values, version: 4, updatedAt: null, updatedBy: null });
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/settings');
    expect(await screen.findByRole('heading', { name: 'New features' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/Native CPM floor/).value).toBe('20');
    expect(screen.getByLabelText<HTMLInputElement>(/Native CPC floor/).value).toBe('2.50');
    expect(screen.getByLabelText<HTMLInputElement>(/Native image file limit/).value).toBe('300');
    const native = screen.getByRole('switch', { name: 'Native ads' });
    const interests = screen.getByRole('switch', { name: 'Interest targeting' });
    const instream = screen.getByRole('switch', { name: /in-stream/ });
    for (const toggle of [native, interests, instream])
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    // Each switch explains what "off" does, linked to the switch.
    expect(document.getElementById(native.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /no new native campaigns or native ad units/,
    );
    expect(
      document.getElementById(interests.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/campaigns that list interests stop showing/);

    // Query again right before clicking, in case the page re-rendered meanwhile.
    await user.click(screen.getByRole('switch', { name: 'Native ads' }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Native ads' }).getAttribute('aria-checked')).toBe(
        'false',
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(
        (calls.find((call) => call.method === 'PUT')?.body as { values: Record<string, unknown> })
          ?.values,
      ).toMatchObject({
        nativeAdsEnabled: false,
        interestTargetingEnabled: true,
        instreamVideoEnabled: true,
        floorNativeCpmPaise: 2_000,
        floorNativeCpcPaise: 250,
        nativeImageMaxBytes: 300 * 1024,
      }),
    );
  });
});

describe('admin dashboard: VAST errors (plan 14 V13)', () => {
  const dashboard = (vastErrors7: AdminDashboard['vastErrors7']): AdminDashboard => ({
    today: { spendPaise: 0, platformRevenuePaise: 0, publisherRevenuePaise: 0, topupsPaise: 0 },
    month: { spendPaise: 0, platformRevenuePaise: 0, publisherRevenuePaise: 0, topupsPaise: 0 },
    activeCampaigns: 0,
    activeSites: 0,
    waiting: {
      advertisers: 0,
      publishers: 0,
      sites: 0,
      ads: 0,
      kyc: 0,
      refunds: 0,
      payouts: 0,
      fraudAlerts: 0,
    },
    invalidRate7: null,
    vastErrors7,
    last30: [],
    lastUpdated: null,
  });

  it('lists the top codes with their meaning', async () => {
    stubApi('admin', ({ path }) => {
      if (path === '/admin/dashboard')
        return json(
          dashboard([
            { code: '402', count: 12 },
            { code: 'other', count: 3 },
          ]),
        );
      return null;
    });
    renderAt('/admin');
    const card = (
      await screen.findByRole('heading', { name: 'Video player errors (7 days)' })
    ).closest('[data-slot="card"], div')!.parentElement!;
    expect(within(card).getByText('The video file took too long to load')).toBeTruthy();
    expect(within(card).getByText('12')).toBeTruthy();
    expect(within(card).getByText('Other')).toBeTruthy();
  });

  it('shows nothing when there are no errors', async () => {
    stubApi('admin', ({ path }) => (path === '/admin/dashboard' ? json(dashboard([])) : null));
    renderAt('/admin');
    expect(await screen.findByText('Waiting for action')).toBeTruthy();
    expect(screen.queryByText('Video player errors (7 days)')).toBeNull();
  });
});
