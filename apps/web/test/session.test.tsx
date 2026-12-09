import type { Me } from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiRequest, refreshSession, tokenStore } from '@/lib/api/client';
import { homePath, resetSessionForTests, safeNextPath, statusPath } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

const baseUser: Me = {
  id: '1',
  email: 'riya@example.com',
  name: 'Riya Sharma',
  phone: '+919876543210',
  role: 'advertiser',
  status: 'active',
  isSuperAdmin: false,
  emailVerified: true,
  pendingEmail: null,
  twoFactorEnabled: false,
  twoFactorSetupRequired: false,
  rejection: null,
  suspension: null,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const token = () => ({
  accessToken: 'token-1',
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
});
const json = (data: unknown, status = 200) =>
  Promise.resolve(
    Response.json(status < 400 ? { success: true, data } : { success: false, error: data }, {
      status,
    }),
  );

beforeEach(() => resetSessionForTests());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('status and home paths (UI-02)', () => {
  it('sends each account state to its page', () => {
    expect(statusPath(baseUser)).toBeNull();
    expect(homePath(baseUser)).toBe('/advertiser');
    expect(homePath({ ...baseUser, role: 'publisher' })).toBe('/publisher');
    expect(homePath({ ...baseUser, role: 'admin', twoFactorSetupRequired: true })).toBe(
      '/setup-2fa',
    );
    expect(homePath({ ...baseUser, role: 'admin', twoFactorEnabled: true })).toBe('/admin');
    expect(statusPath({ ...baseUser, status: 'pending_email' })).toBe('/verify-email-pending');
    expect(statusPath({ ...baseUser, status: 'pending_profile' })).toBe('/onboarding');
    expect(statusPath({ ...baseUser, status: 'pending_approval' })).toBe('/pending');
    expect(statusPath({ ...baseUser, status: 'rejected' })).toBe('/rejected');
    expect(statusPath({ ...baseUser, status: 'suspended' })).toBe('/suspended');
  });

  it('only accepts same-site next paths', () => {
    expect(safeNextPath('/settings')).toBe('/settings');
    expect(safeNextPath('//evil.example')).toBeNull();
    expect(safeNextPath('/\\evil.example')).toBeNull();
    expect(safeNextPath('https://evil.example')).toBeNull();
    expect(safeNextPath(null)).toBeNull();
  });
});

describe('API client (UI-02)', () => {
  it('refreshes once on 401, repeats the call, and sends the CSRF header to refresh', async () => {
    tokenStore.set({ accessToken: 'old', expiresAt: new Date(Date.now() + 900_000).toISOString() });
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.endsWith('/auth/refresh')) return json(token());
        const auth = (init.headers as Record<string, string>).Authorization;
        return auth === 'Bearer token-1'
          ? json({ ok: true })
          : json({ code: 'UNAUTHORIZED', message: 'expired' }, 401);
      }),
    );
    await expect(apiRequest('/me')).resolves.toEqual({ ok: true });
    const refresh = calls.find((call) => call.url.endsWith('/auth/refresh'))!;
    expect((refresh.init.headers as Record<string, string>)['X-Requested-With']).toBe('adspherio');
    expect(refresh.init.credentials).toBe('include');
    expect(calls.filter((call) => call.url.endsWith('/me'))).toHaveLength(2);
  });

  it('shares one refresh between parallel calls', async () => {
    let refreshes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.endsWith('/auth/refresh')) {
          refreshes++;
          return json(token());
        }
        return json({ ok: true });
      }),
    );
    await Promise.all([apiRequest('/a'), apiRequest('/b'), apiRequest('/c')]);
    expect(refreshes).toBe(1);
  });

  it('turns API errors into ApiError with field details, and failed refresh into logout', async () => {
    tokenStore.set(token());
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        json(
          {
            code: 'VALIDATION_ERROR',
            message: 'Some fields are invalid',
            details: [{ path: 'email', message: 'Invalid email' }],
          },
          400,
        ),
      ),
    );
    const error = await apiRequest('/x').catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: [{ path: 'email', message: 'Invalid email' }],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ code: 'UNAUTHORIZED', message: 'Please log in' }, 401)),
    );
    expect(await refreshSession()).toBe(false);
    expect(tokenStore.get()).toBeNull();
  });
});

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function mockApi(user: Me | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.endsWith('/auth/refresh'))
        return user ? json(token()) : json({ code: 'UNAUTHORIZED', message: 'Please log in' }, 401);
      if (url.endsWith('/me')) return json(user);
      if (url.endsWith('/me/summary')) return json({ wallet: { availablePaise: 12_345 } });
      if (url.endsWith('/advertiser/dashboard'))
        return json({
          walletPaise: 12_345,
          lowBalanceAlertPaise: null,
          today: { spendPaise: 0, impressions: 0, viewableImpressions: 0, clicks: 0 },
          last30: [],
          activeCampaigns: [],
          adsInReview: 0,
          alerts: [],
          lastUpdated: null,
        });
      if (url.includes('/notifications/unread-count')) return json({ unread: 3 });
      if (url.includes('/advertiser/profile')) return json(null);
      return json({});
    }),
  );
}

describe('route guards (UI-02, UI-03)', () => {
  it('sends logged-out visitors to login, keeping where they wanted to go', async () => {
    mockApi(null);
    const router = renderAt('/settings/security');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fsettings%2Fsecurity');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
  });

  it('sends an active advertiser to their home, with the panel and wallet balance', async () => {
    mockApi(baseUser);
    const router = renderAt('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/advertiser'));
    expect(await screen.findByText('Welcome, Riya')).toBeTruthy();
    expect((await screen.findAllByText('₹123.45')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Notifications, 3 unread')).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('Home · Adspherio'));
  });

  it('keeps users in their account state and out of other roles', async () => {
    mockApi({ ...baseUser, status: 'pending_profile' });
    const router = renderAt('/advertiser');
    await waitFor(() => expect(router.state.location.pathname).toBe('/onboarding'));
    expect(await screen.findByText('Tell us about your business')).toBeTruthy();
  });

  it('an advertiser opening an admin page gets 403', async () => {
    mockApi(baseUser);
    const router = renderAt('/admin/advertisers');
    await waitFor(() => expect(router.state.location.pathname).toBe('/403'));
    expect(await screen.findByText('You do not have access')).toBeTruthy();
  });

  it('admins without 2FA must set it up first', async () => {
    mockApi({ ...baseUser, role: 'admin', twoFactorSetupRequired: true });
    const router = renderAt('/admin');
    await waitFor(() => expect(router.state.location.pathname).toBe('/setup-2fa'));
  });

  it('logged-in users skip the login page', async () => {
    mockApi(baseUser);
    const router = renderAt('/login?next=%2Fsettings');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/profile'));
  });

  it('unknown pages show 404', async () => {
    mockApi(null);
    renderAt('/no-such-page');
    expect(await screen.findByText('Page not found')).toBeTruthy();
  });
});
