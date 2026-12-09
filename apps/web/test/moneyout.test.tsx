/** Plan 10 batch 2: refunds on the wallet, publisher payouts and KYC, the finance centre. */
import type { Me } from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

const user = (role: Me['role']): Me => ({
  id: '1',
  email: `${role}@example.com`,
  name: 'Riya Sharma',
  phone: '+919876543210',
  role,
  status: 'active',
  isSuperAdmin: false,
  emailVerified: true,
  pendingEmail: null,
  twoFactorEnabled: true,
  twoFactorSetupRequired: false,
  rejection: null,
  suspension: null,
  createdAt: '2026-12-01T00:00:00.000Z',
});
const json = (data: unknown, meta?: unknown) =>
  Promise.resolve(Response.json(meta ? { success: true, data, meta } : { success: true, data }));
const page = { page: 1, limit: 25, total: 1, totalPages: 1 };

const calls: { url: string; method: string; body: unknown }[] = [];
function mockApi(me: Me, extra: (url: string, method: string) => Promise<Response> | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith('/auth/refresh'))
        return json({ accessToken: 't', expiresAt: new Date(Date.now() + 900_000).toISOString() });
      if (url.endsWith('/me')) return json(me);
      if (url.endsWith('/me/summary')) return json({ wallet: { availablePaise: 2_50_000 } });
      if (url.includes('/notifications/unread-count')) return json({ unread: 0 });
      return extra(url, method) ?? json([]);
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

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
  calls.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('refund request (WAL-06)', () => {
  it('asks for a refund up to the refundable balance', async () => {
    mockApi(user('advertiser'), (url, method) => {
      if (url.endsWith('/advertiser/wallet'))
        return json({
          availablePaise: 2_50_000,
          paidPaise: 2_50_000,
          promoPaise: 0,
          heldPaise: 0,
          refundablePaise: 2_50_000,
          reservedTodayPaise: 0,
          lowBalanceAlertPaise: null,
        });
      if (url.endsWith('/advertiser/refunds') && method === 'POST')
        return json({ id: 'r1', status: 'requested' });
      if (url.endsWith('/advertiser/refunds')) return json([], page);
      return null;
    });
    renderAt('/advertiser/wallet');
    const button = await screen.findByRole('button', { name: 'Request refund' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(button);
    await userEvent.click(await screen.findByRole('button', { name: 'Refund everything' }));
    await userEvent.type(
      screen.getByLabelText('Why do you want a refund?'),
      'We are closing the campaign for now',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Request refund' }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.endsWith('/advertiser/refunds') && call.method === 'POST'),
      ).toBe(true),
    );
    expect(
      calls.find((call) => call.method === 'POST' && call.url.endsWith('/advertiser/refunds'))
        ?.body,
    ).toEqual({ amountPaise: 2_50_000, reason: 'We are closing the campaign for now' });
  });
});

describe('publisher payouts (PAY-01, PAY-05)', () => {
  it('shows balances, the KYC status and the payout history', async () => {
    mockApi(user('publisher'), (url) => {
      if (url.endsWith('/publisher/payouts/balances'))
        return json({
          pendingPaise: 12_345,
          availablePaise: 50_000,
          inPayoutPaise: 0,
          onHoldPaise: 0,
          paidPaise: 1_18_800,
          thresholdPaise: 1_00_000,
          nextPayoutDay: 21,
          kycStatus: 'not_submitted',
          earningsHold: false,
        });
      if (url.endsWith('/publisher/payouts'))
        return json(
          [
            {
              id: 'p1',
              publisher: null,
              month: '2026-11',
              grossPaise: 1_19_999,
              tdsPaise: 1_199,
              netPaise: 1_18_800,
              method: 'bank_transfer',
              destination: 'HDFC Bank ••••9012',
              status: 'paid',
              utr: 'HDFCN5202611',
              paidAt: '2026-11-21T10:00:00.000Z',
              failureReason: null,
              periods: ['2026-10'],
              createdAt: '2026-11-21T03:00:00.000Z',
            },
          ],
          page,
        );
      return null;
    });
    renderAt('/publisher/payouts');
    expect(await screen.findByText('HDFCN5202611')).toBeTruthy();
    expect(screen.getByText(/We can only pay you once your KYC is approved/)).toBeTruthy();
    expect(screen.getAllByText('₹1,188.00').length).toBeGreaterThan(0);
    expect(screen.getByText(/Paid once it reaches/)).toBeTruthy();
  });

  it('checks the KYC form before sending it', async () => {
    mockApi(user('publisher'), (url) =>
      url.endsWith('/publisher/kyc')
        ? json({
            status: 'not_submitted',
            pan: null,
            gstin: null,
            bank: null,
            upi: null,
            preferredMethod: null,
            documents: [],
            submittedAt: null,
            reviewedAt: null,
            rejectionNote: null,
          })
        : null,
    );
    renderAt('/publisher/payouts/kyc');
    await userEvent.type(await screen.findByLabelText('PAN number'), 'ABC');
    await userEvent.type(screen.getByLabelText('Account number'), '123456789012');
    await userEvent.type(screen.getByLabelText('Account number again'), '123456789000');
    await userEvent.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(await screen.findByText('PAN looks like ABCDE1234F')).toBeTruthy();
    expect(screen.getByText('The account numbers do not match')).toBeTruthy();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });
});

describe('finance centre (ADM-07)', () => {
  it('reviews a KYC and approves it', async () => {
    const item = {
      status: 'pending_review',
      pan: { last4: '234F', name: 'Ravi Kumar' },
      gstin: null,
      bank: {
        accountLast4: '9012',
        ifsc: 'HDFC0001234',
        holderName: 'Ravi Kumar',
        bankName: 'HDFC Bank',
      },
      upi: null,
      preferredMethod: 'bank_transfer',
      documents: [{ type: 'pan_card', uploadedAt: '2026-12-08T00:00:00.000Z' }],
      submittedAt: '2026-12-08T00:00:00.000Z',
      reviewedAt: null,
      rejectionNote: null,
      userId: 'u1',
      publisher: { name: 'Ravi', email: 'ravi@example.com', displayName: 'Ravi Media' },
      samePanElsewhere: true,
    };
    mockApi(user('admin'), (url, method) => {
      if (url.includes('/admin/kyc?')) return json([item], page);
      if (url.endsWith('/admin/kyc/u1/approve') && method === 'POST')
        return json({ ...item, status: 'approved' });
      return null;
    });
    renderAt('/admin/finance?tab=kyc');
    const row = (await screen.findByText('Ravi Media')).closest('tr')!;
    expect(within(row).getByText('PAN on another account')).toBeTruthy();
    await userEvent.click(within(row).getByText('Ravi Media'));
    expect(await screen.findByText('This PAN is also on another publisher account.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith('/admin/kyc/u1/approve'))).toBe(true),
    );
  });
});
