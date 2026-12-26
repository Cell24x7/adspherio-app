import type { AutoAdsInfo } from '@adspherio/shared';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { positionText } from '@/lib/autoAds';
import { queryClient } from '@/lib/queryClient';

import { json, me, renderAt, site, stubApi, unit, type ApiCall } from './fixtures/m12';

const S1 = 'aaaaaaaaaaaaaaaaaaaa0001';
const A1 = 'dddddddddddddddddddd0001';
const A2 = 'dddddddddddddddddddd0002';
const SCRIPT =
  '<script async src="https://ads.adspherio.com/tag.js" data-site="24F_LCag1IZH"></script>';

const autoInfo = (over: Partial<AutoAdsInfo> = {}): AutoAdsInfo => ({
  siteId: S1,
  enabled: true,
  slots: [
    {
      id: A1,
      publicId: 'autounit0001',
      name: 'Auto: inside the content',
      position: 'in_content',
      paragraph: 2,
      selector: null,
      sizes: ['300x250', '336x280'],
      active: true,
    },
    {
      id: A2,
      publicId: 'autounit0002',
      name: 'Auto: bottom anchor',
      position: 'anchor_bottom',
      paragraph: null,
      selector: null,
      sizes: ['320x50'],
      active: true,
    },
  ],
  siteScript: SCRIPT,
  ...over,
});

const ghoomo = site({ id: S1, name: 'Ghoomo Rajasthan', domain: 'ghoomorajasthan.com' });
const siteDetail = {
  site: {
    ...ghoomo,
    publisher: { id: 'p1', name: 'Riya', email: 'r@example.com', displayName: null },
  },
  otherPublishersWithDomain: 0,
  statusHistory: [],
  block: null,
  units: [],
};

function stubAdmin(
  superAdmin: boolean,
  answer: (call: ApiCall) => Promise<Response> | null = () => null,
) {
  return stubApi('admin', (call) => {
    const own = answer(call);
    if (own) return own;
    if (call.path === '/me') return json({ ...me('admin'), isSuperAdmin: superAdmin });
    if (call.path === `/admin/sites/${S1}/auto-ads` && call.method === 'GET')
      return json(autoInfo());
    if (call.path === `/admin/sites/${S1}`) return json(siteDetail);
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

describe('auto ads, admin', () => {
  it('shows the spaces read only to a normal admin', async () => {
    stubAdmin(false);
    renderAt(`/admin/sites/${S1}`);
    expect(await screen.findByText('Inside the content, after paragraph 2')).toBeTruthy();
    expect(screen.getByText('Bottom of the screen (sticky)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save auto ads' })).toBeNull();
  });

  it('lets the super admin change, add and remove spaces, and saves the whole setup', async () => {
    const calls = stubAdmin(true, ({ method, path }) =>
      method === 'PUT' && path === `/admin/sites/${S1}/auto-ads` ? json(autoInfo()) : null,
    );
    const user = userEvent.setup();
    renderAt(`/admin/sites/${S1}`);
    const save = await screen.findByRole('button', { name: 'Save auto ads' });
    const paragraph = screen.getByLabelText('After paragraph');
    await user.clear(paragraph);
    await user.type(paragraph, '3');
    await user.click(screen.getByRole('button', { name: 'Remove space 2' }));
    await user.click(screen.getByRole('button', { name: 'Add a space' }));
    await user.click(
      screen.getByRole('switch', { name: 'Place ads automatically on this website' }),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        enabled: false,
        slots: [
          {
            id: A1,
            name: 'Auto: inside the content',
            position: 'in_content',
            paragraph: 3,
            sizes: ['300x250', '336x280'],
            active: true,
          },
          {
            name: 'Auto: new space',
            position: 'end_of_content',
            sizes: ['300x250', '728x90'],
            active: true,
          },
        ],
      }),
    );
  });

  it('stops a space without a selector before sending it', async () => {
    const calls = stubAdmin(true, ({ path }) =>
      path === `/admin/sites/${S1}/auto-ads`
        ? json(
            autoInfo({
              slots: [
                {
                  ...autoInfo().slots[0]!,
                  position: 'after_selector',
                  paragraph: null,
                  selector: '#tours',
                },
              ],
            }),
          )
        : null,
    );
    const user = userEvent.setup();
    renderAt(`/admin/sites/${S1}`);
    const selector = await screen.findByLabelText('CSS selector');
    await user.clear(selector);
    await user.click(screen.getByRole('button', { name: 'Save auto ads' }));
    expect(
      await screen.findByText('Auto: inside the content: Enter a CSS selector, for example .hero'),
    ).toBeTruthy();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });
});

describe('auto ads, publisher', () => {
  it('shows only the one-line site script and the spaces, with no New ad unit button', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === `/publisher/sites/${S1}`) return json(ghoomo);
      if (path === `/publisher/sites/${S1}/auto-ads`) return json(autoInfo());
      if (path === `/publisher/sites/${S1}/units`) return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt(`/publisher/sites/${S1}`);
    await user.click(await screen.findByRole('tab', { name: 'Ads' }));
    expect(await screen.findByText(SCRIPT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy site script' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open with test ads' }).getAttribute('href')).toBe(
      'https://ghoomorajasthan.com/?adspherio_test=1',
    );
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Inside the content, after paragraph 2')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New ad unit' })).toBeNull();
    expect(screen.queryByText('Ad units you placed yourself')).toBeNull();
  });

  it('keeps units the publisher placed by hand before', async () => {
    stubApi('publisher', ({ path }) => {
      if (path === `/publisher/sites/${S1}`) return json(ghoomo);
      if (path === `/publisher/sites/${S1}/units`)
        return json([unit({ siteId: S1, name: 'Home banner' })]);
      return null;
    });
    const user = userEvent.setup();
    renderAt(`/publisher/sites/${S1}`);
    await user.click(await screen.findByRole('tab', { name: 'Ads' }));
    expect(await screen.findByText('Ad units you placed yourself')).toBeTruthy();
    expect(await screen.findByText('Home banner')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New ad unit' })).toBeNull();
  });
});

describe('positionText', () => {
  it('describes each position', () => {
    expect(positionText({ position: 'before_selector', paragraph: null, selector: '#tours' })).toBe(
      'Before #tours',
    );
    expect(positionText({ position: 'end_of_content', paragraph: null, selector: null })).toBe(
      'End of the content',
    );
  });
});
