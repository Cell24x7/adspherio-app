import type { PlacementInfo, SitePlacements } from '@adspherio/shared';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { freeForCampaign } from '@/lib/placements';
import { queryClient } from '@/lib/queryClient';

import {
  campaign,
  fail,
  json,
  me,
  renderAt,
  site,
  stubApi,
  unit,
  type ApiCall,
} from './fixtures/m12';

const C1 = 'cccccccccccccccccccc0001';
const C2 = 'cccccccccccccccccccc0002';
const S1 = 'aaaaaaaaaaaaaaaaaaaa0001';
const U1 = 'bbbbbbbbbbbbbbbbbbbb0001';

const info = (over: Partial<PlacementInfo> = {}): PlacementInfo => ({
  campaignId: C1,
  campaignName: 'Diwali Sale',
  advertiserId: 'a1',
  advertiserName: 'Shree Travels',
  campaignStatus: 'active',
  sites: {
    mode: 'only',
    siteIds: [S1],
    siteRefs: [{ id: S1, name: 'Ghoomo Rajasthan', domain: 'ghoomorajasthan.com' }],
  },
  shares: [
    { siteId: S1, siteName: 'Ghoomo Rajasthan', unitId: U1, unitName: 'Home banner', percent: 60 },
  ],
  caps: [
    { siteId: S1, siteName: 'Ghoomo Rajasthan', dailyImpressions: 1_000, todayImpressions: 230 },
  ],
  note: 'Launch partner',
  hasRules: true,
  updatedAt: '2026-12-26T05:00:00.000Z',
  ...over,
});

const sitePlacements: SitePlacements = {
  siteId: S1,
  shares: [
    {
      campaignId: C1,
      campaignName: 'Diwali Sale',
      advertiserName: 'Shree Travels',
      unitId: U1,
      unitName: 'Home banner',
      percent: 60,
    },
    {
      campaignId: C2,
      campaignName: 'Winter trips',
      advertiserName: 'Hello My Cab',
      unitId: null,
      unitName: null,
      percent: 20,
    },
  ],
  freePercent: 80,
};

const ghoomo = site({ id: S1, name: 'Ghoomo Rajasthan', domain: 'ghoomorajasthan.com' });
const siteDetail = {
  site: {
    ...ghoomo,
    publisher: { id: 'p1', name: 'Riya', email: 'r@example.com', displayName: null },
  },
  otherPublishersWithDomain: 0,
  statusHistory: [],
  block: null,
  units: [unit({ id: U1, siteId: S1, name: 'Home banner' })],
};

/** The admin endpoints of these screens; `answer` goes first. */
function stubAdmin(
  superAdmin: boolean,
  answer: (call: ApiCall) => Promise<Response> | null = () => null,
) {
  return stubApi('admin', (call) => {
    const own = answer(call);
    if (own) return own;
    if (call.path === '/me') return json({ ...me('admin'), isSuperAdmin: superAdmin });
    if (call.path === '/admin/placements') return json([info()]);
    if (call.path.endsWith('/experiments')) return json([]);
    if (call.path === `/admin/campaigns/${C1}/placement` && call.method === 'GET')
      return json(info());
    if (call.path === `/admin/sites/${S1}/placements`) return json(sitePlacements);
    if (call.path === `/admin/sites/${S1}`) return json(siteDetail);
    if (call.path === '/admin/sites')
      return json([ghoomo], { page: 1, limit: 100, total: 1, totalPages: 1 });
    return null;
  });
}

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('placement rules', () => {
  it('is in the menu for every admin, and read only for a normal admin', async () => {
    stubAdmin(false);
    const user = userEvent.setup();
    renderAt('/admin/placements');
    expect(
      (await screen.findByRole('link', { name: 'Placement rules' })).getAttribute('href'),
    ).toBe('/admin/placements');

    expect(await screen.findByRole('heading', { level: 1, name: 'Placement rules' })).toBeTruthy();
    expect(await screen.findByText('Only: Ghoomo Rajasthan')).toBeTruthy();
    expect(screen.getByText('Ghoomo Rajasthan · Home banner · 60%')).toBeTruthy();
    expect(screen.getByText('Ghoomo Rajasthan · 1,000/day · 230 today')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add rule' })).toBeNull();
    expect(screen.getByText('Only the super admin can change this.')).toBeTruthy();

    await user.click(screen.getByText('Shree Travels'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Launch partner')).toBeTruthy();
    expect(within(dialog).getByText('Only the super admin can change this.')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Save rules' })).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
  });

  it('shows the rules read only on the campaign page for a normal admin', async () => {
    stubAdmin(false, ({ path }) =>
      path === `/admin/campaigns/${C1}`
        ? json({
            campaign: {
              ...campaign({ id: C1, status: 'active' }),
              advertiser: { id: 'a1', name: 'Riya', email: 'r@x.com', businessName: 'Shree' },
            },
            ads: [],
          })
        : null,
    );
    renderAt(`/admin/campaigns/${C1}`);
    expect(await screen.findByRole('heading', { name: 'Placement' })).toBeTruthy();
    expect(await screen.findByText('Ghoomo Rajasthan · Home banner · 60%')).toBeTruthy();
    expect(screen.getByText('Only the super admin can change this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save rules' })).toBeNull();
  });

  it('lets the super admin change a rule and saves the right body', async () => {
    const calls = stubAdmin(true, ({ method, path }) =>
      method === 'PUT' && path === `/admin/campaigns/${C1}/placement`
        ? json(info({ shares: [{ ...info().shares[0]!, percent: 70 }] }))
        : null,
    );
    const user = userEvent.setup();
    renderAt('/admin/placements');
    expect(await screen.findByRole('button', { name: 'Add rule' })).toBeTruthy();
    await user.click(await screen.findByText('Shree Travels'));
    const dialog = await screen.findByRole('dialog');

    const percent = await within(dialog).findByLabelText('Share (%)');
    expect((percent as HTMLInputElement).value).toBe('60');
    // Other campaigns hold 20% of the whole site, so 80% of the unit is free for this one.
    expect(await within(dialog).findByText('80% of this unit is still free')).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: /Only these websites/ })).toBeTruthy();
    expect(within(dialog).getByText('Today 230')).toBeTruthy();

    await user.clear(percent);
    await user.type(percent, '70');
    const note = within(dialog).getByLabelText('Note for admins (optional)');
    await user.clear(note);
    await user.type(note, 'Launch week');
    await user.click(within(dialog).getByRole('button', { name: 'Save rules' }));

    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        sites: { mode: 'only', siteIds: [S1] },
        shares: [{ siteId: S1, unitId: U1, percent: 70 }],
        caps: [{ siteId: S1, dailyImpressions: 1_000 }],
        note: 'Launch week',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('adds a rule for a campaign picked from the list', async () => {
    const calls = stubAdmin(true, ({ method, path }) => {
      if (path === '/admin/placements') return json([]);
      if (path === '/admin/campaigns')
        return json(
          [
            {
              ...campaign({ id: C2, name: 'Winter trips', status: 'active' }),
              advertiser: {
                id: 'a2',
                name: 'Amit',
                email: 'a@x.com',
                businessName: 'Hello My Cab',
              },
            },
          ],
          { page: 1, limit: 20, total: 1, totalPages: 1 },
        );
      if (path === `/admin/campaigns/${C2}/placement` && method === 'GET')
        return json(
          info({
            campaignId: C2,
            campaignName: 'Winter trips',
            sites: { mode: 'all', siteIds: [], siteRefs: [] },
            shares: [],
            caps: [],
            note: null,
            hasRules: false,
            updatedAt: null,
          }),
        );
      if (method === 'PUT') return json(info({ campaignId: C2 }));
      return null;
    });
    const user = userEvent.setup();
    renderAt('/admin/placements');
    expect(await screen.findByText('No rules yet')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    await user.click(await screen.findByRole('button', { name: /Winter trips/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Winter trips' });
    await user.click(await within(dialog).findByRole('button', { name: 'Add daily limit' }));
    await user.click(within(dialog).getByRole('combobox', { name: 'Website' }));
    await user.click(await screen.findByRole('option', { name: /^Ghoomo Rajasthan/ }));
    await user.type(within(dialog).getByLabelText('Impressions a day'), '5000');
    await user.click(within(dialog).getByRole('button', { name: 'Save rules' }));

    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
        path: `/admin/campaigns/${C2}/placement`,
        body: {
          sites: { mode: 'all', siteIds: [] },
          shares: [],
          caps: [{ siteId: S1, dailyImpressions: 5_000 }],
        },
      }),
    );
  });

  it('shows an API field error next to the right field', async () => {
    stubAdmin(true, ({ method }) =>
      method === 'PUT'
        ? fail(400, {
            code: 'VALIDATION_ERROR',
            message: 'Check the details',
            details: [{ path: 'shares.0.percent', message: 'Only 40% of this website is left' }],
          })
        : null,
    );
    const user = userEvent.setup();
    renderAt('/admin/placements');
    await user.click(await screen.findByText('Shree Travels'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText('Share (%)');
    await user.click(within(dialog).getByRole('button', { name: 'Save rules' }));

    const error = await within(dialog).findByText('Only 40% of this website is left');
    const percent = within(dialog).getByLabelText('Share (%)');
    expect(percent.getAttribute('aria-invalid')).toBe('true');
    expect(percent.getAttribute('aria-describedby')).toContain(error.id);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('removes the rules after asking', async () => {
    const calls = stubAdmin(true, ({ method }) =>
      method === 'DELETE' ? Promise.resolve(new Response(null, { status: 204 })) : null,
    );
    const user = userEvent.setup();
    renderAt('/admin/placements');
    await user.click(await screen.findByText('Shree Travels'));
    await user.click(await screen.findByRole('button', { name: 'Remove rules' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove the rules?' });
    await user.click(within(confirm).getByRole('button', { name: 'Remove rules' }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === 'DELETE' && call.path === `/admin/campaigns/${C1}/placement`,
        ),
      ).toBe(true),
    );
  });

  it('lists the fixed shares on the website review page', async () => {
    stubAdmin(false);
    renderAt(`/admin/sites/${S1}`);
    expect(
      await screen.findByRole('heading', { name: 'Fixed shares on this website' }),
    ).toBeTruthy();
    expect(
      await screen.findByText('80% of this website is still free for the auction.'),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Diwali Sale' }).getAttribute('href')).toBe(
      `/admin/campaigns/${C1}`,
    );
    expect(screen.getByText('Winter trips')).toBeTruthy();
    expect(screen.getAllByText('Home banner').length).toBeGreaterThan(0);
    expect(screen.getByText('All units')).toBeTruthy();
    expect(screen.getByText('60%')).toBeTruthy();
    expect(screen.getByText('20%')).toBeTruthy();
  });
});

describe('free share of a website (same rule as the API)', () => {
  const placements: SitePlacements = {
    siteId: 's1',
    shares: [
      {
        campaignId: 'a',
        campaignName: 'A',
        advertiserName: 'X',
        unitId: null,
        unitName: null,
        percent: 30,
      },
      {
        campaignId: 'b',
        campaignName: 'B',
        advertiserName: 'Y',
        unitId: 'u1',
        unitName: 'Header',
        percent: 50,
      },
    ],
    freePercent: 20,
  };

  it('leaves room for the fullest unit when the share is for the whole website', () => {
    expect(freeForCampaign(placements, 'c', null, 0)).toBe(20);
    // This campaign's own share of another unit in the form counts too.
    expect(freeForCampaign(placements, 'c', null, 0, [{ unitId: 'u2', percent: 60 }])).toBe(10);
    // Its own old shares do not count.
    expect(freeForCampaign(placements, 'b', null, 0)).toBe(70);
  });

  it('counts the site-wide shares and that unit for a unit share', () => {
    expect(freeForCampaign(placements, 'c', 'u1', 0)).toBe(20);
    expect(freeForCampaign(placements, 'c', 'u2', 10)).toBe(60);
  });
});
