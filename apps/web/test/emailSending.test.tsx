import type { EmailSendingInfo } from '@adspherio/shared';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';

import { json, me, renderAt, stubApi, type ApiCall } from './fixtures/m12';

const notSetUp: EmailSendingInfo = {
  configured: false,
  apiUrl: 'https://mail.veloxaio.com/api/v1/send',
  fromName: null,
  fromEmail: null,
  keyLast4: null,
  updatedAt: null,
};

function api(superAdmin: boolean) {
  return (call: ApiCall) =>
    call.path === '/me'
      ? json({ ...me('admin'), isSuperAdmin: superAdmin })
      : call.path === '/admin/settings'
        ? json([])
        : call.path === '/admin/email-sending' && call.method === 'GET'
          ? json(notSetUp)
          : call.path === '/admin/email-sending' && call.method === 'PUT'
            ? json({
                ...notSetUp,
                configured: true,
                fromName: 'Adspherio',
                fromEmail: 'sales@cell24x7.in',
                keyLast4: 'abcd',
                updatedAt: '2026-12-21T05:00:00.000Z',
              })
            : null;
}

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('email sending (MailFlow) in platform settings', () => {
  it('lets the super admin save the API key and sender', async () => {
    const calls = stubApi('admin', api(true));
    renderAt('/admin/settings');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Paste the MailFlow API key')).toBeTruthy();

    await user.type(screen.getByLabelText('API key'), 'mf_live_test_abcd'); // gitleaks:allow
    await user.type(screen.getByLabelText('Sender address'), 'sales@cell24x7.in');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
        apiUrl: 'https://mail.veloxaio.com/api/v1/send',
        apiKey: 'mf_live_test_abcd', // gitleaks:allow
        fromName: 'Adspherio',
        fromEmail: 'sales@cell24x7.in',
      }),
    );
  });

  it('shows other admins the state without a form', async () => {
    stubApi('admin', api(false));
    renderAt('/admin/settings');
    expect(await screen.findByText(/Only the super admin can change this/)).toBeTruthy();
    expect(screen.queryByLabelText('API key')).toBeNull();
  });
});
