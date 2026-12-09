import { describe, expect, it, vi } from 'vitest';

import { parseWebEnv } from '@/config/env';
import { initWebSentry, scrubEvent } from '@/lib/sentry';

describe('web Sentry', () => {
  it('stays off without a DSN', () => {
    expect(initWebSentry(parseWebEnv({}))).toBe(false);
  });

  it('rejects a DSN that is not a URL', () => {
    expect(() => parseWebEnv({ VITE_SENTRY_DSN: 'nope' })).toThrow();
  });

  it('removes cookies, bodies and query strings; keeps only the user id', () => {
    const event = scrubEvent({
      request: { url: '/x', cookies: { a: 'b' }, data: '{"email":"a@b.c"}', query_string: 't=1' },
      user: { id: 'u1', email: 'a@b.c' },
    });
    expect(event).toEqual({ request: { url: '/x' }, user: { id: 'u1' } });
  });
});

describe('error boundary', () => {
  it('shows the error screen when a child crashes, and reportError is safe with Sentry off', async () => {
    const { createElement } = await import('react');
    const { act } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { AppErrorBoundary } = await import('@/components/AppErrorBoundary');
    const { reportError } = await import('@/lib/sentry');
    expect(reportError(new Error('nothing loaded'))).toBeUndefined();
    const Broken = () => {
      throw new Error('boom');
    };
    const container = document.createElement('div');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
      createRoot(container).render(createElement(AppErrorBoundary, null, createElement(Broken)));
    });
    quiet.mockRestore();
    expect(container.textContent).toContain('Something went wrong');
  });
});
