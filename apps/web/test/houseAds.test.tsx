import type { HouseAdsInfo } from '@adspherio/shared';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';

import { json, me, renderAt, stubApi, type ApiCall } from './fixtures/m12';

const wallet = {
  availablePaise: 0,
  paidPaise: 0,
  promoPaise: 0,
  heldPaise: 0,
  refundablePaise: 0,
  reservedTodayPaise: 0,
  lowBalanceAlertPaise: null,
};
const info: HouseAdsInfo = {
  advertiserId: 'h1',
  name: 'Adspherio house ads',
  wallet,
  campaigns: { total: 0, running: 0 },
};
const token = () =>
  json({ accessToken: 'house', expiresAt: new Date(Date.now() + 900_000).toISOString() });

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('house ads', () => {
  it('is in the menu only for the super admin', async () => {
    stubApi('admin', (call: ApiCall) =>
      call.path === '/me' ? json({ ...me('admin'), isSuperAdmin: false }) : null,
    );
    renderAt('/admin');
    await screen.findByRole('link', { name: 'Dashboard' });
    expect(screen.queryByRole('link', { name: 'House ads' })).toBeNull();
  });

  it('adds credit, opens the house account and comes back to the super admin', async () => {
    let inHouse = false;
    const calls = stubApi('admin', (call: ApiCall) => {
      if (call.path === '/me')
        return json(
          inHouse
            ? { ...me('advertiser'), name: 'Adspherio house ads', houseAccount: true }
            : { ...me('admin'), isSuperAdmin: true },
        );
      if (call.path === '/admin/house-ads') return json(info);
      if (call.path === '/admin/house-ads/credit')
        return json({ ...info, wallet: { ...wallet, availablePaise: 50_000, promoPaise: 50_000 } });
      if (call.path === '/admin/house-ads/open') {
        inHouse = true;
        return token();
      }
      if (call.path === '/auth/back-to-admin') {
        inHouse = false;
        return token();
      }
      if (call.path === '/advertiser/campaigns')
        return json([], { page: 1, limit: 20, total: 0, totalPages: 0 });
      return null;
    });
    renderAt('/admin/house-ads');
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Amount (₹)'), '500');
    await user.type(screen.getByLabelText('Reason'), 'Ghoomo launch campaign');
    await user.click(screen.getByRole('button', { name: 'Add credit' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/admin/house-ads/credit')?.body).toEqual({
        amountPaise: 50_000,
        reason: 'Ghoomo launch campaign',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Open house ads' }));
    expect(await screen.findByText(/as the super admin/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Back to Super Admin' }));
    await waitFor(() => expect(screen.queryByText(/as the super admin/)).toBeNull());
    expect(await screen.findByRole('button', { name: 'Open house ads' })).toBeTruthy();
  });
});
