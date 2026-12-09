import type { NotificationItem } from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, Skeleton } from '@/components/ui/feedback';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { NotificationRow, useOpenNotification } from '@/layouts/NotificationBell';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';

/** All notifications, with an unread filter and paging (NTF-02). */
export function NotificationsPage() {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(1);
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ['notifications', 'list', filter, page],
    queryFn: () =>
      apiList<NotificationItem>('/notifications', {
        query: { page, limit: 20, unread: filter === 'unread' ? 'true' : undefined },
      }),
    placeholderData: (previous) => previous,
  });
  const readAll = useMutation({
    mutationFn: () => apiRequest('/notifications/read-all', { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const open = useOpenNotification();
  const meta = list.data?.meta;
  return (
    <>
      <PageHeader
        title="Notifications"
        actions={
          <Button variant="outline" onClick={() => readAll.mutate()} disabled={readAll.isPending}>
            Mark all as read
          </Button>
        }
      />
      <Tabs
        value={filter}
        onValueChange={(value) => {
          setFilter(value as 'all' | 'unread');
          setPage(1);
        }}
      >
        <TabsList>
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="unread">Unread</TabsTrigger>
        </TabsList>
      </Tabs>
      <Card className="mt-4 p-2">
        {list.isPending ? (
          <div className="space-y-2 p-2">
            {[0, 1, 2].map((key) => (
              <Skeleton key={key} className="h-12" />
            ))}
          </div>
        ) : null}
        {list.data?.items.length === 0 ? (
          <EmptyState
            icon={Bell}
            title={filter === 'unread' ? 'You are all caught up' : 'No notifications yet'}
          />
        ) : null}
        {list.data?.items.map((item) => (
          <NotificationRow key={item.id} item={item} onOpen={open} />
        ))}
      </Card>
      {meta && meta.totalPages > 1 ? (
        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= meta.totalPages}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </Button>
        </div>
      ) : null}
    </>
  );
}
