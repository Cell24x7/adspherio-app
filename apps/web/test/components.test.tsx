import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataTable } from '@/components/ui/data-table';
import { istDay, presetRange } from '@/components/ui/date-range-picker';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { Stepper } from '@/components/ui/stepper';

afterEach(cleanup);

describe('date range presets (IST)', () => {
  // 7 Dec 2026, 20:00 UTC = 8 Dec 2026, 01:30 IST
  const now = new Date('2026-12-07T20:00:00Z');
  it('uses the Indian calendar day', () => {
    expect(istDay(now)).toBe('2026-12-08');
    expect(presetRange('today', now)).toEqual({ from: '2026-12-08', to: '2026-12-08' });
    expect(presetRange('yesterday', now)).toEqual({ from: '2026-12-07', to: '2026-12-07' });
    expect(presetRange('last7', now)).toEqual({ from: '2026-12-02', to: '2026-12-08' });
    expect(presetRange('last30', now)).toEqual({ from: '2026-11-09', to: '2026-12-08' });
    expect(presetRange('thisMonth', now)).toEqual({ from: '2026-12-01', to: '2026-12-08' });
    expect(presetRange('lastMonth', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(presetRange('lastMonth', new Date('2026-01-15T06:00:00Z'))).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });
});

describe('status badges', () => {
  it('labels and colours statuses', () => {
    expect(statusLabel('pending_approval')).toBe('Waiting for approval');
    expect(statusLabel('active')).toBe('Active');
    render(<StatusBadge status="rejected" />);
    expect(screen.getByText('Rejected').className).toContain('text-error');
  });
});

describe('DataTable', () => {
  const rows = [
    { id: '1', name: 'Alpha' },
    { id: '2', name: 'Beta' },
  ];
  const columns = [
    {
      key: 'name',
      header: 'Name',
      sortKey: 'name',
      cell: (row: { id: string; name: string }) => row.name,
    },
  ];

  it('renders rows, sorts, pages and runs row actions', async () => {
    const user = userEvent.setup();
    const onSort = vi.fn();
    const onPage = vi.fn();
    const onAction = vi.fn();
    render(
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        sort="-name"
        onSortChange={onSort}
        onPageChange={onPage}
        meta={{ page: 1, limit: 2, total: 5, totalPages: 3 }}
        rowActions={[{ label: 'Open', onSelect: onAction }]}
      />,
    );
    expect(screen.getByText('Alpha')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /name/i }));
    expect(onSort).toHaveBeenCalledWith('name');
    await user.click(screen.getByRole('button', { name: /next/i }));
    expect(onPage).toHaveBeenCalledWith(2);
    expect(screen.getByText('1–2 of 5')).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'Row actions' })[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Open' }));
    expect(onAction).toHaveBeenCalledWith(rows[0]);
  });

  it('shows the empty state and loading skeletons', () => {
    const { rerender } = render(
      <DataTable
        columns={columns}
        rows={[]}
        rowKey={(row) => row.id}
        empty={{ title: 'No campaigns yet' }}
      />,
    );
    expect(screen.getByText('No campaigns yet')).toBeTruthy();
    rerender(<DataTable columns={columns} rows={undefined} loading rowKey={(row) => row.id} />);
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBe(5);
  });
});

describe('StatCard and Stepper', () => {
  it('colours a change by whether higher is better', () => {
    render(<StatCard label="Spend" value="₹10" changePercent={12} higherIsBetter={false} />);
    expect(screen.getByText('12%').className).toContain('text-error');
  });

  it('marks finished and current steps', () => {
    render(
      <Stepper
        steps={[
          { key: 'a', label: 'One' },
          { key: 'b', label: 'Two' },
        ]}
        current={1}
      />,
    );
    expect(screen.getByText('Two').closest('li')?.getAttribute('aria-current')).toBe('step');
  });
});
