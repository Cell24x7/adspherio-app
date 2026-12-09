import { AccountStatus, type AdminUserListItem, type Role } from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';

import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DateRangePicker } from '@/components/ui/date-range-picker';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatusBadge, statusLabel } from '@/components/ui/status-badge';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiDownload, apiList } from '@/lib/api/client';
import { formatDate, formatDateTime, saveBlob } from '@/lib/format';

const ALL = 'all';

/** Advertiser or publisher list (ADM-02): search, status and signup-date filters, CSV export. */
export function AdminUsersPage({ role }: { role: Extract<Role, 'advertiser' | 'publisher'> }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const query = {
    role,
    page: Number(params.get('page') ?? 1),
    limit: 20,
    q: params.get('q') ?? undefined,
    status: params.get('status') ?? undefined,
    sort: params.get('sort') ?? undefined,
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
  };
  const set = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };
  const list = useQuery({
    queryKey: ['admin', 'users', query],
    queryFn: () => apiList<AdminUserListItem>('/admin/users', { query }),
    placeholderData: keepPreviousData,
  });

  const columns: Column<AdminUserListItem>[] = [
    {
      key: 'name',
      header: 'Name',
      sortKey: 'name',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.organisation ?? row.name}</p>
          <p className="text-xs text-muted-foreground">
            {row.organisation ? `${row.name} · ` : ''}
            {row.email}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortKey: 'status',
      cell: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: 'createdAt',
      header: 'Signed up',
      sortKey: 'createdAt',
      cell: (row) => formatDate(row.createdAt),
    },
    {
      key: 'lastLoginAt',
      header: 'Last login',
      sortKey: 'lastLoginAt',
      cell: (row) => formatDateTime(row.lastLoginAt),
    },
  ];
  const title = role === 'advertiser' ? 'Advertisers' : 'Publishers';

  return (
    <>
      <PageHeader title={title} description={`Every ${role} account. Click one to review it.`} />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        sort={query.sort}
        onSortChange={(sort) => set({ sort })}
        onPageChange={(page) => set({ page: String(page) })}
        search={query.q}
        onSearchChange={(q) => set({ q: q || undefined })}
        searchPlaceholder="Search name, email or business"
        onRowClick={(row) => void navigate(`/admin/users/${row.id}`)}
        rowActions={[{ label: 'Open', onSelect: (row) => void navigate(`/admin/users/${row.id}`) }]}
        filters={
          <>
            <Select
              value={query.status ?? ALL}
              onValueChange={(value) => set({ status: value === ALL ? undefined : value })}
            >
              <SelectTrigger className="sm:w-52" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All statuses</SelectItem>
                {Object.values(AccountStatus).map((status) => (
                  <SelectItem key={status} value={status}>
                    {statusLabel(status)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DateRangePicker
              value={{
                from: query.from ?? '2026-01-01',
                to: query.to ?? new Date().toISOString().slice(0, 10),
              }}
              onChange={(range) => set({ from: range.from, to: range.to })}
            />
            {query.from || query.to ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => set({ from: undefined, to: undefined })}
              >
                Clear dates
              </Button>
            ) : null}
          </>
        }
        toolbarActions={
          <Button
            variant="outline"
            onClick={() => {
              const { page: _page, limit: _limit, ...filters } = query;
              void apiDownload('/admin/users/export', { query: filters }).then(
                ({ blob, fileName }) => saveBlob(blob, fileName),
              );
            }}
          >
            <Download /> Export CSV
          </Button>
        }
        empty={{ title: `No ${role}s match`, description: 'Try another search or filter.' }}
      />
    </>
  );
}
