import type { NotificationItem } from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { apiList, apiRequest } from '@/lib/api/client';
import { timeAgo } from '@/lib/format';
import { cn } from '@/lib/utils';

export const NOTIFICATION_KEYS = {
  count: ['notifications', 'unread-count'] as const,
  latest: ['notifications', 'latest'] as const,
};

const LEVEL_DOT = {
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-error',
} as const;

export function NotificationRow({
  item,
  onOpen,
}: {
  item: NotificationItem;
  onOpen: (item: NotificationItem) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className={cn(
        'flex w-full gap-3 rounded-control px-3 py-2.5 text-left hover:bg-accent',
        !item.readAt && 'bg-brand-light-blue/60',
      )}
    >
      <span
        className={cn(
          'mt-1.5 size-2 shrink-0 rounded-full',
          item.readAt ? 'bg-transparent' : LEVEL_DOT[item.level],
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-brand-navy">{item.title}</span>
        {item.body ? (
          <span className="block truncate text-xs text-muted-foreground">{item.body}</span>
        ) : null}
        <span className="block text-xs text-muted-foreground">{timeAgo(item.createdAt)}</span>
      </span>
    </button>
  );
}

/** Opens a notification: marks it read and goes to its page (NTF-02). */
export function useOpenNotification() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const markRead = useMutation({
    mutationFn: (id: string) => apiRequest(`/notifications/${id}/read`, { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['notifications'] }),
    meta: { silent: true },
  });
  return (item: NotificationItem) => {
    if (!item.readAt) markRead.mutate(item.id);
    if (item.link) void navigate(item.link);
  };
}

/** Bell with the unread count and the latest notifications (NTF-02). */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const count = useQuery({
    queryKey: NOTIFICATION_KEYS.count,
    queryFn: () => apiRequest<{ unread: number }>('/notifications/unread-count'),
    refetchInterval: 60_000,
    meta: { silent: true },
  });
  const latest = useQuery({
    queryKey: NOTIFICATION_KEYS.latest,
    queryFn: () => apiList<NotificationItem>('/notifications', { query: { limit: 8 } }),
    enabled: open,
  });
  const readAll = useMutation({
    mutationFn: () => apiRequest('/notifications/read-all', { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const openItem = useOpenNotification();
  const unread = count.data?.unread ?? 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        >
          <Bell />
          {unread ? (
            <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-brand-orange px-1 text-[10px] leading-4 font-bold text-white">
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-0">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <span className="font-heading font-semibold text-brand-navy">Notifications</span>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            disabled={!unread || readAll.isPending}
            onClick={() => readAll.mutate()}
          >
            Mark all as read
          </Button>
        </div>
        <div className="max-h-96 overflow-y-auto p-1">
          {latest.isPending ? <p className="p-4 text-sm text-muted-foreground">Loading…</p> : null}
          {latest.data?.items.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">No notifications yet</p>
          ) : null}
          {latest.data?.items.map((item) => (
            <NotificationRow
              key={item.id}
              item={item}
              onOpen={(clicked) => {
                setOpen(false);
                openItem(clicked);
              }}
            />
          ))}
        </div>
        <div className="border-t p-2 text-center">
          <Link
            to="/notifications"
            className="text-sm text-brand-blue hover:underline"
            onClick={() => setOpen(false)}
          >
            See all notifications
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
