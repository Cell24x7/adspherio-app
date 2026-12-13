/** Plan 14 batch 4: interest targeting in the wizard, the site's interests and the reports. */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MultiSelect } from '@/components/ui/combobox';
import { resetSessionForTests } from '@/lib/auth/session';
import { INTEREST_OPTIONS, interestTargetingOn } from '@/lib/interests';
import { queryClient } from '@/lib/queryClient';

import { campaign, json, limits, metrics, renderAt, site, stubApi } from './fixtures/m12';

beforeEach(() => {
  resetSessionForTests();
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('campaign wizard: interests (INT-02)', () => {
  it('offers the 25 interests with Hindi names, sends them to the reach estimate and saves them', async () => {
    const calls = stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1') return json(campaign());
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    const picker = await screen.findByRole('combobox', { name: 'Interests (optional)' });
    expect(picker.getAttribute('aria-describedby')).toBe('targeting-interests-hint');
    expect(screen.getByText(/never from the person/)).toBeTruthy();

    await user.click(picker);
    expect(screen.getAllByRole('option')).toHaveLength(25);
    const sports = screen.getByRole('option', { name: /^Sports/ });
    expect(within(sports).getByText('खेल').getAttribute('lang')).toBe('hi');
    await user.click(sports);
    // Search by the Hindi name too.
    await user.type(screen.getByPlaceholderText('Search interests (English or Hindi)'), 'खाना');
    await user.click(await screen.findByRole('option', { name: /^Food/ }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Remove Sports' })).toBeTruthy();

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.path === '/advertiser/campaigns/estimate' &&
            JSON.stringify(
              (call.body as { targeting: { interests: string[] } }).targeting.interests,
            ) === JSON.stringify(['sports', 'food']),
        ),
      ).toBe(true),
    );
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() =>
      expect(
        (
          calls.find((call) => call.method === 'PATCH')?.body as {
            targeting: { interests: string[] };
          }
        )?.targeting.interests,
      ).toEqual(['sports', 'food']),
    );
  });

  it('shows a note and lets a saved list be removed while interest targeting is off', async () => {
    const calls = stubApi(
      'advertiser',
      ({ path }) => {
        if (path === '/advertiser/campaigns/c1')
          return json(
            campaign({ targeting: { ...campaign().targeting, interests: ['sports', 'food'] } }),
          );
        if (path === '/advertiser/campaigns/c1/ads') return json([]);
        return null;
      },
      { limits: limits({ interestTargetingEnabled: false }) },
    );
    const user = userEvent.setup();
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    expect(await screen.findByText('Interest targeting is switched off for now')).toBeTruthy();
    expect(screen.getByText(/\(Sports, Food\) do not show until it is back on/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /Interests/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remove interests' }));
    expect(
      await screen.findByText(
        'Interest targeting is switched off for now. The ads show on pages about any topic.',
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() =>
      expect(
        (
          calls.find((call) => call.method === 'PATCH')?.body as {
            targeting: { interests: string[] };
          }
        )?.targeting.interests,
      ).toEqual([]),
    );
  });

  it('lists the interests in the review summary', async () => {
    stubApi('advertiser', ({ path }) => {
      if (path === '/advertiser/campaigns/c1')
        return json(
          campaign({
            wizardStep: 'review',
            targeting: { ...campaign().targeting, interests: ['health-fitness', 'travel'] },
          }),
        );
      if (path === '/advertiser/campaigns/c1/ads') return json([]);
      if (path === '/advertiser/wallet') return json({ availablePaise: 1_00_000_00 });
      return null;
    });
    renderAt('/advertiser/campaigns/c1/setup');
    expect(await screen.findByText('Health & Fitness, Travel')).toBeTruthy();
  });
});

describe('interest switch from the limits (plan 14 S7)', () => {
  it('follows interestTargetingEnabled, and counts as on while the limits load', () => {
    expect(interestTargetingOn(undefined)).toBe(true);
    expect(interestTargetingOn(limits())).toBe(true);
    expect(interestTargetingOn(limits({ interestTargetingEnabled: false }))).toBe(false);
  });

  it('hides the picker for a campaign without interests while it is off', async () => {
    stubApi(
      'advertiser',
      ({ path }) => {
        if (path === '/advertiser/campaigns/c1') return json(campaign());
        if (path === '/advertiser/campaigns/c1/ads') return json([]);
        return null;
      },
      { limits: limits({ interestTargetingEnabled: false }) },
    );
    renderAt('/advertiser/campaigns/c1/setup?step=targeting');
    expect(
      await screen.findByText(
        'Interest targeting is switched off for now. The ads show on pages about any topic.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /Interests/ })).toBeNull();
  });
});

describe('multi-select limit (UI-04)', () => {
  it('stops at the maximum and says so', async () => {
    const user = userEvent.setup();
    const picked = INTEREST_OPTIONS.slice(0, 5).map((option) => option.value);
    render(
      <MultiSelect
        id="pick"
        options={INTEREST_OPTIONS}
        value={picked}
        onChange={() => undefined}
        max={5}
      />,
    );
    const trigger = screen.getByRole('combobox');
    expect(trigger.textContent).toContain('5 selected (at most 5)');
    await user.click(trigger);
    expect(screen.getByRole('option', { name: /^News/ }).getAttribute('aria-disabled')).toBe(
      'false',
    );
    expect(screen.getByRole('option', { name: /^Travel/ }).getAttribute('aria-disabled')).toBe(
      'true',
    );
  });
});

describe('publisher: site interests (INT-01)', () => {
  it('explains automatic and saves a hand-set list', async () => {
    let saved = false;
    const calls = stubApi('publisher', ({ method, path }) => {
      if (path === '/publisher/sites/s1') {
        if (method === 'PATCH') saved = true;
        return json(site(saved ? { interests: ['music'] } : {}));
      }
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/sites/s1');
    const picker = await screen.findByRole('combobox', { name: 'Interests of this website' });
    expect(picker.textContent).toContain('Automatic');
    // Automatic = each page's topic plus the site's topics (Sports and Food here).
    expect(screen.getByText(/add your website’s topics \(Sports, Food\)/)).toBeTruthy();
    expect(screen.getByText('Now: automatic')).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save interests' });
    expect(save.hasAttribute('disabled')).toBe(true);

    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: /^Music/ }));
    await user.keyboard('{Escape}');
    await user.click(save);
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ interests: ['music'] }),
    );
    expect(await screen.findByText('Now: Music')).toBeTruthy();
  });

  it('puts the API error on the field', async () => {
    stubApi('publisher', ({ method, path }) => {
      if (method === 'PATCH' && path === '/publisher/sites/s1')
        return Promise.resolve(
          Response.json(
            {
              success: false,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Check the form',
                details: [{ path: 'interests', message: 'Choose at most 5 interests' }],
              },
            },
            { status: 400 },
          ),
        );
      if (path === '/publisher/sites/s1') return json(site());
      return null;
    });
    const user = userEvent.setup();
    renderAt('/publisher/sites/s1');
    await user.click(await screen.findByRole('combobox', { name: 'Interests of this website' }));
    await user.click(await screen.findByRole('option', { name: /^News/ }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save interests' }));
    expect(await screen.findByText('Choose at most 5 interests')).toBeTruthy();
    expect(
      screen
        .getByRole('combobox', { name: 'Interests of this website' })
        .getAttribute('aria-describedby'),
    ).toContain('site-interests-error');
  });
});

describe('reports: interest and unit type (plan 14 I11, V21)', () => {
  it('groups by interest with "Not matched" and explains it', async () => {
    const calls = stubApi('advertiser', ({ path, query }) => {
      if (path === '/advertiser/campaigns')
        return json([], { page: 1, limit: 100, total: 0, totalPages: 0 });
      if (path === '/reports' && query.get('groupBy') === 'interest')
        return json({
          groupBy: 'interest',
          from: '2026-12-02',
          to: '2026-12-08',
          rows: [
            { key: 'sports', label: 'Sports', ...metrics() },
            { key: 'none', label: 'none', ...metrics({ impressions: 10 }) },
          ],
          totals: metrics(),
          meta: { page: 1, limit: 25, total: 2, totalPages: 1 },
          lastUpdated: '2026-12-08T05:00:00.000Z',
        });
      if (path === '/reports')
        return json({
          groupBy: 'date',
          from: '2026-12-02',
          to: '2026-12-08',
          rows: [],
          totals: metrics(),
          meta: { page: 1, limit: 25, total: 0, totalPages: 0 },
          lastUpdated: null,
        });
      if (path === '/reports/views') return json([]);
      return null;
    });
    const user = userEvent.setup();
    renderAt('/advertiser/reports?groupBy=interest');
    expect(await screen.findByText('Not matched')).toBeTruthy();
    expect(screen.getByText(/never from the person\. “Not matched” means/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Unit type' })).toBeTruthy();
    expect(
      calls.some((call) => call.path === '/reports' && call.query.get('groupBy') === 'interest'),
    ).toBe(true);
    await user.click(screen.getByRole('tab', { name: 'Unit type' }));
    expect(await screen.findByText(/viewable \(played 2 s\)/)).toBeTruthy();
  });
});
