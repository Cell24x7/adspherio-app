import type { AuditLogItem } from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DateRangePicker, presetRange } from '@/components/ui/date-range-picker';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';

/** Audit log (ADM-08): who did what, read only, with filters. */
export function AuditLogPage() {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<AuditLogItem | null>(null);
  const defaults = presetRange('last30');
  const query = {
    page: Number(params.get('page') ?? 1),
    limit: 25,
    action: params.get('action') ?? undefined,
    targetType: params.get('targetType') ?? undefined,
    targetId: params.get('targetId') ?? undefined,
    actorId: params.get('actorId') ?? undefined,
    from: params.get('from') ?? defaults.from,
    to: params.get('to') ?? defaults.to,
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
    queryKey: ['admin', 'audit-logs', query],
    queryFn: () => apiList<AuditLogItem>('/admin/audit-logs', { query }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<AuditLogItem>[] = [
    {
      key: 'time',
      header: 'Time',
      cell: (row) => <span className="whitespace-nowrap">{formatDateTime(row.createdAt)}</span>,
    },
    {
      key: 'who',
      header: 'Who',
      cell: (row) =>
        row.actor ? (
          <span>
            {row.actor.name}
            <span className="block text-xs text-muted-foreground">{row.actor.email}</span>
          </span>
        ) : (
          <Badge variant="outline">{row.actorRole}</Badge>
        ),
    },
    {
      key: 'action',
      header: 'Action',
      cell: (row) => <code className="text-xs">{row.action}</code>,
    },
    {
      key: 'target',
      header: 'Target',
      cell: (row) =>
        row.targetType === 'user' && row.targetId ? (
          <Link
            to={`/admin/users/${row.targetId}`}
            className="text-brand-blue hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            user
          </Link>
        ) : (
          <span>{row.targetType}</span>
        ),
    },
    {
      key: 'note',
      header: 'Details',
      cell: (row) => (
        <span className="line-clamp-1 text-xs text-muted-foreground">
          {row.note ?? (row.changes ? 'Changed fields' : '')}
        </span>
      ),
    },
  ];
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every admin action and every money change. Entries cannot be edited."
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={(page) => set({ page: String(page) })}
        onRowClick={setOpen}
        filters={
          <>
            <Input
              className="sm:w-56"
              placeholder="Action, e.g. user.approve"
              defaultValue={query.action}
              onBlur={(event) => set({ action: event.target.value.trim() || undefined })}
              aria-label="Action"
            />
            <Input
              className="sm:w-40"
              placeholder="Target type"
              defaultValue={query.targetType}
              onBlur={(event) => set({ targetType: event.target.value.trim() || undefined })}
              aria-label="Target type"
            />
            <DateRangePicker
              value={{ from: query.from, to: query.to }}
              onChange={(range) => set({ from: range.from, to: range.to })}
            />
            {query.targetId || query.actorId ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => set({ targetId: undefined, actorId: undefined })}
              >
                Clear user filter
              </Button>
            ) : null}
          </>
        }
        empty={{ title: 'No entries', description: 'Nothing matches these filters.' }}
      />
      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{open?.action}</DialogTitle>
          </DialogHeader>
          {open ? (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                {formatDateTime(open.createdAt)} · {open.actor?.email ?? open.actorRole} · request{' '}
                {open.requestId ?? '—'}
              </p>
              {open.note ? <p>{open.note}</p> : null}
              {open.changes ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className="mb-1 text-xs font-semibold uppercase">Before</p>
                    <pre className="overflow-x-auto rounded-control bg-page p-3 text-xs">
                      {JSON.stringify(open.changes.before ?? {}, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-semibold uppercase">After</p>
                    <pre className="overflow-x-auto rounded-control bg-page p-3 text-xs">
                      {JSON.stringify(open.changes.after ?? {}, null, 2)}
                    </pre>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
