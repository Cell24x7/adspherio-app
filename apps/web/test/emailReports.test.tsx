/** Plan 12 batch 3: Settings → Email reports and the public confirm / unsubscribe page (RPX-04). */
import type { Me, ReportScheduleDto } from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

const me: Me = {
  id: '1',
  email: 'publisher@example.com',
  name: 'Riya Sharma',
  phone: '+919876543210',
  role: 'publisher',
  status: 'active',
  isSuperAdmin: false,
  emailVerified: true,
  pendingEmail: null,
  twoFactorEnabled: true,
  twoFactorSetupRequired: false,
  rejection: null,
  suspension: null,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const json = (data: unknown, status = 200) =>
  Promise.resolve(Response.json({ success: true, data }, { status }));
const fail = (status: number, message: string) =>
  Promise.resolve(
    Response.json({ success: false, error: { code: 'BAD_REQUEST', message } }, { status }),
  );

const schedule = (over: Partial<ReportScheduleDto> = {}): ReportScheduleDto => ({
  id: 's1',
  name: 'Weekly earnings',
  query: { from: '2026-12-02', to: '2026-12-08', groupBy: 'site', page: 1, limit: 50 },
  frequency: 'weekly',
  weekday: 1,
  format: 'pdf',
  recipients: [
    { email: 'publisher@example.com', confirmed: true },
    { email: 'partner@example.com', confirmed: false },
  ],
  status: 'active',
  pausedReason: null,
  lastSentAt: '2026-12-08T02:30:00.000Z',
  failures: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const calls: { url: string; init?: RequestInit }[] = [];
function mockApi(
  user: Me | null,
  extra: (url: string, init?: RequestInit) => Promise<Response> | null,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, ...(init ? { init } : {}) });
      if (url.endsWith('/auth/refresh'))
        return user
          ? json({ accessToken: 't', expiresAt: new Date(Date.now() + 900_000).toISOString() })
          : fail(401, 'Please log in');
      if (url.endsWith('/me')) return user ? json(user) : fail(401, 'Please log in');
      if (url.endsWith('/me/summary')) return json({ wallet: { availablePaise: 0 } });
      if (url.includes('/notifications/unread-count')) return json({ unread: 0 });
      return extra(url, init) ?? json([]);
    }),
  );
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const bodyOf = (match: string, method: string) => {
  const sent = calls.find((call) => call.url.includes(match) && call.init?.method === method);
  return JSON.parse(typeof sent?.init?.body === 'string' ? sent.init.body : '{}') as Record<
    string,
    unknown
  >;
};

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
  calls.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Settings → Email reports', () => {
  it('lists schedules with their recipients, last send and status', async () => {
    mockApi(me, (url) =>
      url.endsWith('/reports/schedules')
        ? json([
            schedule(),
            schedule({
              id: 's2',
              name: 'Daily by country',
              frequency: 'daily',
              format: 'xlsx',
              query: {
                from: '2026-12-02',
                to: '2026-12-08',
                groupBy: 'country',
                page: 1,
                limit: 50,
              },
              recipients: [{ email: 'publisher@example.com', confirmed: true }],
              status: 'paused',
              pausedReason: 'failures',
              failures: 3,
              lastSentAt: null,
            }),
            schedule({ id: 's3', name: 'Old one', status: 'paused', pausedReason: 'user' }),
          ])
        : null,
    );
    renderAt('/settings/email-reports');
    expect(await screen.findByText('Weekly earnings')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Email reports' })).toBeTruthy();
    expect(screen.getAllByText('Waiting for confirmation')).toHaveLength(2);
    expect(screen.getAllByText('Active')).toHaveLength(1);
    expect(screen.getByText('Paused after failures')).toBeTruthy();
    expect(screen.getByText('Paused by you')).toBeTruthy();
    expect(screen.getByText(/Sending failed 3 times in a row/)).toBeTruthy();
    expect(
      screen.getAllByText(/Every Monday · PDF · by Website or app · last sent 8 Dec 2026/),
    ).toHaveLength(2);
    expect(
      screen.getByText(/Every day · Excel \(XLSX\) · by Country · last sent not yet/),
    ).toBeTruthy();
  });

  it('says which addresses wait for confirmation and which need the email sent again', async () => {
    mockApi(me, (url) =>
      url.endsWith('/reports/schedules')
        ? json([
            schedule({
              recipients: [
                { email: 'publisher@example.com', confirmed: true },
                { email: 'partner@example.com', confirmed: false, confirmEmailSent: true },
                { email: 'boss@example.com', confirmed: false, confirmEmailSent: false },
              ],
            }),
            schedule({ id: 's2', name: 'All sent' }),
          ])
        : null,
    );
    renderAt('/settings/email-reports');
    const list = await screen.findAllByRole('list', { name: 'Sent to' });
    const first = within(list[0]!);
    expect(
      within(first.getByText('partner@example.com').closest('li')!).getByText(
        'Waiting for confirmation',
      ),
    ).toBeTruthy();
    expect(
      within(first.getByText('boss@example.com').closest('li')!).getByText(
        'Confirmation email not sent yet',
      ),
    ).toBeTruthy();
    expect(
      within(first.getByText('publisher@example.com').closest('li')!).queryByText(/confirm/i),
    ).toBeNull();
    // How to resend shows once, only on the schedule that needs it.
    expect(screen.getAllByText('To resend it, choose Edit and save again later.')).toHaveLength(1);
    // Older answers without the field still read as waiting.
    expect(within(list[1]!).getByText('Waiting for confirmation')).toBeTruthy();
  });

  it('shows the confirmation state in the edit dialog and warns when an email was not sent', async () => {
    const warning = vi.spyOn(toast, 'warning');
    const saved = schedule({
      recipients: [
        { email: 'publisher@example.com', confirmed: true },
        { email: 'partner@example.com', confirmed: false, confirmEmailSent: true },
        { email: 'boss@example.com', confirmed: false, confirmEmailSent: false },
      ],
    });
    mockApi(me, (url, init) => {
      if (url.endsWith('/reports/schedules')) return json([saved]);
      if (url.endsWith('/reports/schedules/s1') && init?.method === 'PUT') return json(saved);
      return null;
    });
    renderAt('/settings/email-reports');
    await screen.findByText('Weekly earnings');
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Weekly earnings' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit email report' });

    const describedBy = (label: string) => {
      const ids = within(dialog).getByLabelText(label).getAttribute('aria-describedby') ?? '';
      return ids
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
    };
    expect(describedBy('Email address 1')).toBe('');
    expect(describedBy('Email address 2')).toBe('Waiting for confirmation');
    expect(describedBy('Email address 3')).toBe(
      'Confirmation email not sent yet. Save again later to resend.',
    );

    // A changed address is a new one: no saved state under it.
    const third = within(dialog).getByLabelText('Email address 3');
    await userEvent.clear(third);
    await userEvent.type(third, 'boss2@example.com');
    expect(describedBy('Email address 3')).toBe('');
    await userEvent.clear(third);
    await userEvent.type(third, 'Boss@Example.com');
    expect(describedBy('Email address 3')).toMatch(/not sent yet/);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(warning).toHaveBeenCalledWith(
        'Saved, but a confirmation email was not sent yet. Save again later from Settings → Email reports to resend it.',
      ),
    );
    warning.mockRestore();
  });

  it('shows how to add one when there are none', async () => {
    mockApi(me, (url) => (url.endsWith('/reports/schedules') ? json([]) : null));
    renderAt('/settings/email-reports');
    expect(await screen.findByText('No email reports yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open reports' }).getAttribute('href')).toBe(
      '/publisher/reports',
    );
  });

  it('pauses, resumes, edits and deletes', async () => {
    mockApi(me, (url, init) => {
      if (url.endsWith('/reports/schedules'))
        return json([
          schedule(),
          schedule({ id: 's2', name: 'Paused one', status: 'paused', pausedReason: 'user' }),
        ]);
      if (/\/reports\/schedules\/s\d\/(pause|resume)$/.test(url)) return json(schedule());
      if (url.endsWith('/reports/schedules/s1') && init?.method === 'PUT') return json(schedule());
      if (url.endsWith('/reports/schedules/s1') && init?.method === 'DELETE')
        return Promise.resolve(new Response(null, { status: 204 }));
      return null;
    });
    renderAt('/settings/email-reports');
    await screen.findByText('Weekly earnings');

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Weekly earnings' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pause' }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith('/reports/schedules/s1/pause'))).toBe(true),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Paused one' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Resume' }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith('/reports/schedules/s2/resume'))).toBe(true),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Weekly earnings' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit email report' });
    const name = within(dialog).getByLabelText('Name');
    expect((name as HTMLInputElement).value).toBe('Weekly earnings');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Email address 2').value).toBe(
      'partner@example.com',
    );
    await userEvent.clear(name);
    await userEvent.type(name, 'Monday earnings');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Excel (XLSX)' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bodyOf('/reports/schedules/s1', 'PUT').name).toBe('Monday earnings'),
    );
    expect(bodyOf('/reports/schedules/s1', 'PUT')).toMatchObject({
      frequency: 'weekly',
      weekday: 1,
      format: 'xlsx',
      recipients: ['publisher@example.com', 'partner@example.com'],
      query: { groupBy: 'site', from: '2026-12-02', to: '2026-12-08' },
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Weekly earnings' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.url.endsWith('/reports/schedules/s1') && call.init?.method === 'DELETE',
        ),
      ).toBe(true),
    );
  });
});

describe('/report-email (public link)', () => {
  const TOKEN = `${'b'.repeat(24)}.cGFydG5lckBleGFtcGxlLmNvbQ.1765500000.signature`;

  it('confirms only when the button is pressed, signed out', async () => {
    mockApi(null, (url) =>
      url.includes('/public/report-links/confirm') ? json({ done: true }) : null,
    );
    renderAt(`/report-email?action=confirm&token=${encodeURIComponent(TOKEN)}`);
    const button = await screen.findByRole('button', { name: 'Confirm' });
    expect(screen.getByText(/Someone added this email address/)).toBeTruthy();
    // Mail scanners open links: nothing is sent on page load.
    expect(calls.some((call) => call.url.includes('/public/report-links'))).toBe(false);
    await userEvent.click(button);
    expect(await screen.findByText('Confirmed')).toBeTruthy();
    expect(bodyOf('/public/report-links/confirm', 'POST')).toEqual({ token: TOKEN });
  });

  it('unsubscribes, and says when the link is not valid', async () => {
    mockApi(null, (url) =>
      url.includes('/public/report-links/unsubscribe')
        ? fail(400, 'This link is not valid or has expired')
        : null,
    );
    renderAt(`/report-email?action=unsubscribe&token=${encodeURIComponent(TOKEN)}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Unsubscribe' }));
    expect(await screen.findByText('Link not valid')).toBeTruthy();
    expect(screen.getByText(/not valid or has expired/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).toBeNull();
  });

  it('keeps the button after a temporary error', async () => {
    mockApi(null, (url) =>
      url.includes('/public/report-links/confirm')
        ? fail(429, 'Too many tries. Wait a little')
        : null,
    );
    renderAt(`/report-email?action=confirm&token=${encodeURIComponent(TOKEN)}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Too many tries. Wait a little')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('rejects a link without a token or action', async () => {
    mockApi(null, () => null);
    renderAt('/report-email?action=delete');
    expect(await screen.findByText('Link not valid')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
