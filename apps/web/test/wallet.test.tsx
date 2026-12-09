import type { Me } from '@adspherio/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RupeeInput } from '@/components/ui/rupee-input';
import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

const advertiser: Me = {
  id: '1',
  email: 'riya@example.com',
  name: 'Riya Sharma',
  phone: '+919876543210',
  role: 'advertiser',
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
const json = (data: unknown, meta?: unknown) =>
  Promise.resolve(Response.json({ success: true, data, ...(meta ? { meta } : {}) }));

beforeEach(() => resetSessionForTests());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RupeeInput', () => {
  function Harness({ onValue }: { onValue: (value: number | null) => void }) {
    const [value, setValue] = useState<number | null>(50_000);
    return (
      <RupeeInput
        aria-label="Amount"
        value={value}
        onChange={(next) => {
          setValue(next);
          onValue(next);
        }}
      />
    );
  }

  it('shows rupees and reports whole paise, null for bad input', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    const input = screen.getByLabelText('Amount');
    expect((input as HTMLInputElement).value).toBe('500');
    await user.clear(input);
    await user.type(input, '1,234.50');
    expect(onValue).toHaveBeenLastCalledWith(1_23_450);
    await user.type(input, '9');
    expect(onValue).toHaveBeenLastCalledWith(null);
  });
});

describe('wallet page (WAL-03) with the test gateway (WAL-02)', () => {
  it('adds funds: quote with GST, test payment, success page', async () => {
    let captured = false;
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url}`);
        if (url.endsWith('/auth/refresh'))
          return json({
            accessToken: 't',
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
          });
        if (url.endsWith('/me')) return json(advertiser);
        if (url.endsWith('/public/config'))
          return json({
            supportEmail: 'help@adspherio.com',
            supportPhone: '+91 1',
            termsVersion: 'x',
            privacyVersion: 'x',
            minTopupPaise: 50_000,
            gstRateBps: 1800,
          });
        if (url.endsWith('/advertiser/wallet'))
          return json({
            availablePaise: captured ? 5_00_000 : 0,
            paidPaise: captured ? 5_00_000 : 0,
            promoPaise: 0,
            heldPaise: 0,
            refundablePaise: captured ? 5_00_000 : 0,
            reservedTodayPaise: 0,
            lowBalanceAlertPaise: null,
          });
        if (url.includes('/advertiser/wallet/transactions'))
          return json([], { page: 1, limit: 20, total: 0, totalPages: 0 });
        if (url.endsWith('/topups/quote'))
          return json({
            creditPaise: 5_00_000,
            taxablePaise: 5_00_000,
            cgstPaise: 45_000,
            sgstPaise: 45_000,
            igstPaise: 0,
            gstPaise: 90_000,
            totalPaise: 5_90_000,
            gstRateBps: 1800,
            type: 'intra',
          });
        if (url.endsWith('/advertiser/wallet/topups') && method === 'POST') {
          return json({
            orderId: 'order_test_abc123',
            provider: 'test',
            keyId: null,
            amountPaise: 5_90_000,
            currency: 'INR',
            name: 'Adspherio',
            description: 'x',
            prefill: { name: 'Riya', email: 'r@x.com', contact: null },
            quote: {},
          });
        }
        if (url.endsWith('/test-complete')) {
          captured = true;
          return json({});
        }
        if (url.endsWith('/topups/order_test_abc123')) {
          return json({
            id: 'p1',
            orderId: 'order_test_abc123',
            status: 'captured',
            creditPaise: 5_00_000,
            gstPaise: 90_000,
            totalPaise: 5_90_000,
            method: 'test',
            failureReason: null,
            invoiceId: 'i1',
            invoiceNumber: 'ADS/2026-27/000001',
            createdAt: '2026-12-08T00:00:00Z',
            capturedAt: '2026-12-08T00:00:00Z',
          });
        }
        return json({});
      }),
    );

    const user = userEvent.setup();
    const router = createMemoryRouter(routes, { initialEntries: ['/advertiser/wallet'] });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Wallet' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /add funds/i }));
    expect(await screen.findByText('CGST (9%)')).toBeTruthy();
    expect(screen.getAllByText('₹5,900.00').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: /^pay/i }));
    expect(await screen.findByText('Test payment')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /pay ₹5,900.00/i }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/advertiser/wallet/payments/order_test_abc123'),
    );
    expect(await screen.findByText('Payment successful')).toBeTruthy();
    expect(screen.getByText('ADS/2026-27/000001')).toBeTruthy();
    expect(calls).toContain(
      'POST /api/v1/advertiser/wallet/topups/order_test_abc123/test-complete',
    );
  });
});
