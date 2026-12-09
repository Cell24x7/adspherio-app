import type { ContactMessageItem, ContactRole, ContactTopic } from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';

const ALL = 'all';
const ROLE_LABEL: Record<ContactRole, string> = {
  advertiser: 'Advertiser',
  publisher: 'Publisher',
  other: 'Something else',
};
const TOPIC_LABEL: Record<ContactTopic, string> = {
  general: 'General question',
  advertising: 'Advertising',
  publishing: 'Publishing',
  payments: 'Payments',
  report_ad: 'Report an ad',
  other: 'Other',
};

const StatusBadge = ({ status }: { status: ContactMessageItem['status'] }) =>
  status === 'new' ? <Badge variant="accent">New</Badge> : <Badge variant="outline">Handled</Badge>;

/**
 * Messages from the contact form on adspherio.com (plan 08). Each one is also emailed to support;
 * reply from the mail app, then mark it handled here.
 */
export function AdminMessagesPage() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<ContactMessageItem | null>(null);
  const [deleting, setDeleting] = useState<ContactMessageItem | null>(null);
  const query = {
    page: Number(params.get('page') ?? 1),
    limit: 25,
    status: params.get('status') ?? 'new',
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
    queryKey: ['admin', 'contact-messages', query],
    queryFn: () =>
      apiList<ContactMessageItem>('/admin/contact-messages', {
        query: { ...query, status: query.status === ALL ? undefined : query.status },
      }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'contact-messages'] });

  const markHandled = async (message: ContactMessageItem) => {
    try {
      await apiRequest(`/admin/contact-messages/${message.id}/handled`, { method: 'POST' });
      toast.success('Marked as handled');
      setOpen(null);
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const remove = async (message: ContactMessageItem) => {
    try {
      await apiRequest(`/admin/contact-messages/${message.id}`, { method: 'DELETE' });
      toast.success('Message deleted');
      setDeleting(null);
      setOpen(null);
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const columns: Column<ContactMessageItem>[] = [
    {
      key: 'time',
      header: 'Received',
      cell: (row) => <span className="whitespace-nowrap">{formatDateTime(row.createdAt)}</span>,
    },
    {
      key: 'from',
      header: 'From',
      cell: (row) => (
        <span>
          {row.name}
          <span className="block text-xs text-muted-foreground">{row.email}</span>
        </span>
      ),
    },
    { key: 'topic', header: 'Topic', cell: (row) => TOPIC_LABEL[row.topic] },
    {
      key: 'message',
      header: 'Message',
      cell: (row) => (
        <span className="line-clamp-1 max-w-md text-muted-foreground">{row.message}</span>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  ];

  return (
    <>
      <PageHeader
        title="Messages"
        description="Sent through the contact form on adspherio.com. Each one is also emailed to support: reply from your mail app, then mark it handled."
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={(page) => set({ page: String(page) })}
        onRowClick={setOpen}
        rowActions={[
          {
            label: 'Mark handled',
            onSelect: (row) => void markHandled(row),
            hidden: (row) => row.status === 'handled',
          },
          { label: 'Delete', destructive: true, onSelect: (row) => setDeleting(row) },
        ]}
        filters={
          <Select value={query.status} onValueChange={(value) => set({ status: value })}>
            <SelectTrigger className="sm:w-44" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="new">New</SelectItem>
              <SelectItem value="handled">Handled</SelectItem>
              <SelectItem value={ALL}>All messages</SelectItem>
            </SelectContent>
          </Select>
        }
        empty={{
          title: query.status === 'new' ? 'No new messages' : 'No messages',
          description: 'Messages from the website contact form show up here.',
        }}
      />

      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{open ? TOPIC_LABEL[open.topic] : ''}</DialogTitle>
            {open ? (
              <DialogDescription>
                {open.name} · {ROLE_LABEL[open.role]} · {formatDateTime(open.createdAt)}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          {open ? (
            <div className="space-y-3 text-sm">
              <p>
                <a className="text-brand-blue hover:underline" href={`mailto:${open.email}`}>
                  {open.email}
                </a>
                {open.phone ? (
                  <>
                    {' · '}
                    <a className="text-brand-blue hover:underline" href={`tel:${open.phone}`}>
                      {open.phone}
                    </a>
                  </>
                ) : null}
              </p>
              <p className="rounded-control bg-page p-3 whitespace-pre-wrap">{open.message}</p>
              <p className="text-muted-foreground">
                <StatusBadge status={open.status} />{' '}
                {open.handledAt
                  ? `${formatDateTime(open.handledAt)}${open.handledBy ? ` by ${open.handledBy.name}` : ''}`
                  : null}
              </p>
            </div>
          ) : null}
          <DialogFooter>
            {open ? (
              <Button variant="outline" onClick={() => setDeleting(open)}>
                Delete
              </Button>
            ) : null}
            {open?.status === 'new' ? (
              <Button onClick={() => void markHandled(open)}>Mark handled</Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        title="Delete this message?"
        description="It is removed for good. The email to support is not affected."
        confirmLabel="Delete"
        destructive
        onConfirm={() => (deleting ? remove(deleting) : Promise.resolve())}
      />
    </>
  );
}
