import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '@/App';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ThemePreview } from '@/dev/ThemePreview';
import { BRAND_COLORS, CHART_COLORS } from '@/lib/brand';
import { createQueryClient, shouldRetry } from '@/lib/queryClient';
import { cn } from '@/lib/utils';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('cn', () => {
  it('joins classes and lets the last Tailwind class win', () => {
    const hidden = false as boolean;
    expect(cn('px-2 py-1', hidden && 'hidden', 'px-4')).toBe('py-1 px-4');
    expect(cn('rounded-md', 'rounded-card')).toBe('rounded-card');
    expect(cn('bg-primary', { 'bg-destructive': true })).toBe('bg-destructive');
  });
});

describe('query client', () => {
  it('retries network and server errors, never client errors', () => {
    expect(shouldRetry(0, new Error('offline'))).toBe(true);
    expect(shouldRetry(0, { status: 503 })).toBe(true);
    expect(shouldRetry(0, { status: 429 })).toBe(true);
    expect(shouldRetry(0, { status: 400 })).toBe(false);
    expect(shouldRetry(0, { status: 401 })).toBe(false);
    expect(shouldRetry(0, { status: 404 })).toBe(false);
    expect(shouldRetry(2, { status: 503 })).toBe(false);
  });

  it('never retries mutations', () => {
    expect(createQueryClient().getDefaultOptions().mutations?.retry).toBe(false);
  });
});

describe('brand', () => {
  it('uses the colours from the brand page, charts blue → orange → navy', () => {
    expect(BRAND_COLORS).toMatchObject({ blue: '#2563EB', navy: '#0B1F3A', orange: '#FF7A1A' });
    expect(CHART_COLORS).toEqual(['#2563EB', '#FF7A1A', '#0B1F3A']);
  });
});

describe('components', () => {
  it('Button and Badge apply variants', () => {
    render(
      <>
        <Button variant="outline">Save</Button>
        <Badge variant="success">Active</Badge>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('border-input');
    expect(screen.getByText('Active').className).toContain('text-success');
  });

  it('Button asChild renders the child element', () => {
    render(
      <Button asChild>
        <a href="/x">Go</a>
      </Button>,
    );
    expect(screen.getByRole('link', { name: 'Go' }).className).toContain('bg-primary');
  });

  it('theme page shows every token and the components', () => {
    render(<ThemePreview />);
    for (const name of [
      'Primary Blue',
      'Deep Navy',
      'Accent Orange',
      'Muted Text',
      'Success',
      'Error',
    ]) {
      expect(screen.getByText(name)).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: /create campaign/i })).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
  });
});

describe('home page', () => {
  it('shows API health through TanStack Query', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))),
    );
    render(
      <QueryClientProvider client={createQueryClient()}>
        <App />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('health').textContent).toContain('"status":"ok"'),
    );
    expect(screen.getByText('up')).toBeTruthy();
    expect(screen.getByTestId('money').textContent).toBe('₹1,180.00');
  });
});
