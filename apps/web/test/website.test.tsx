/** Plan 08: the app side of the public website (signup role, attribution, website links). */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  attributionFromUrl,
  captureAttribution,
  clearAttribution,
  readAttribution,
} from '@/lib/attribution';
import { resetSessionForTests } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/router';

const json = (data: unknown, status = 200) =>
  Promise.resolve(
    Response.json(status < 400 ? { success: true, data } : { success: false, error: data }, {
      status,
    }),
  );

const requests: { url: string; body: unknown }[] = [];
function mockApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      requests.push({
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith('/auth/refresh'))
        return json({ code: 'UNAUTHORIZED', message: 'Please log in' }, 401);
      if (url.endsWith('/auth/signup')) return json({ message: 'Check your email' }, 202);
      return json({});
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
  clearAttribution();
  requests.length = 0;
  mockApi();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('signup role from the website (plan 08)', () => {
  it('preselects the role in ?role=', async () => {
    renderAt('/signup?role=publisher');
    const publisher = await screen.findByRole('radio', { name: /Publisher/ });
    expect(publisher.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /Advertiser/ }).getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it('ignores other values', async () => {
    renderAt('/signup?role=admin');
    const advertiser = await screen.findByRole('radio', { name: /Advertiser/ });
    expect(advertiser.getAttribute('aria-checked')).toBe('true');
  });

  it('links the logo and the consent texts to adspherio.com', async () => {
    renderAt('/signup');
    expect((await screen.findByLabelText('Adspherio website')).getAttribute('href')).toBe(
      'https://adspherio.com/',
    );
    expect(screen.getByRole('link', { name: 'Terms of Service' }).getAttribute('href')).toBe(
      'https://adspherio.com/legal/terms',
    );
    expect(screen.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe(
      'https://adspherio.com/legal/privacy',
    );
  });
});

describe('marketing attribution (plan 08)', () => {
  it('reads the tags, cut to the API limits, with the landing page', () => {
    expect(attributionFromUrl(new URL('https://app.adspherio.com/signup'))).toBeUndefined();
    const found = attributionFromUrl(
      new URL(
        `https://app.adspherio.com/signup?utm_source=google&utm_campaign=${'x'.repeat(250)}&landing=%2Fpricing&gclid=1`,
      ),
    );
    expect(found).toEqual({
      utm_source: 'google',
      utm_campaign: 'x'.repeat(200),
      landing: '/pricing',
    });
    expect(
      attributionFromUrl(new URL('https://app.adspherio.com/signup?ref=friend'))?.landing,
    ).toBe('/signup');
  });

  it('keeps the first touch only', () => {
    captureAttribution(new URL('https://app.adspherio.com/signup?utm_source=newsletter'));
    captureAttribution(new URL('https://app.adspherio.com/login?utm_source=google'));
    expect(readAttribution()).toEqual({ utm_source: 'newsletter', landing: '/signup' });
  });

  it('sends the tags with the signup', async () => {
    captureAttribution(
      new URL('https://app.adspherio.com/signup?role=publisher&utm_source=blog&landing=%2Fblog'),
    );
    const user = userEvent.setup();
    renderAt('/signup?role=publisher');
    await user.type(await screen.findByLabelText('Your name'), 'Arjun Nair');
    await user.type(screen.getByLabelText('Work email'), 'arjun@example.com');
    await user.type(screen.getByLabelText('Mobile number'), '9876543210');
    await user.type(screen.getByLabelText('Password'), 'Secret pass 9');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() =>
      expect(requests.find((request) => request.url.endsWith('/auth/signup'))).toBeTruthy(),
    );
    const signup = requests.find((request) => request.url.endsWith('/auth/signup'));
    expect(signup?.body).toMatchObject({
      role: 'publisher',
      email: 'arjun@example.com',
      attribution: { utm_source: 'blog', landing: '/blog' },
    });
  });
});

describe('legal pages (plan 08)', () => {
  it('point to the current version on adspherio.com', async () => {
    renderAt('/legal/ad-policy');
    expect(
      (await screen.findByRole('link', { name: /read the Ad content policy/ })).getAttribute(
        'href',
      ),
    ).toBe('https://adspherio.com/legal/ad-content-policy');
  });
});
