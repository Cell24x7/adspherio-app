import {
  BLOCKLIST_RULE_TYPES,
  blocklistValueError,
  type BlocklistItem,
  type BlocklistRuleType,
} from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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

const KEY = ['admin', 'blocklist'] as const;
const ALL = 'all';
const TYPE_LABEL: Record<BlocklistRuleType, string> = {
  ip: 'IP address',
  ip_range: 'IP range',
  user_agent: 'User agent',
  domain: 'Domain',
};
const PLACEHOLDER: Record<BlocklistRuleType, string> = {
  ip: '203.0.113.7',
  ip_range: '203.0.113.0/24',
  user_agent: 'SomeCrawler',
  domain: 'spam-site.example',
};

/**
 * Traffic block rules (FRD-02): blocked IPs, ranges, user agents and domains get no ads, and
 * their events are never billed. Data-centre ranges are loaded every week and hidden by default.
 */
export function AdminBlocklistPage() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<BlocklistRuleType>('ip');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const query = {
    page: Number(params.get('page') ?? 1),
    limit: 25,
    type: params.get('type') ?? undefined,
    source: params.get('source') ?? 'manual',
    q: params.get('q') ?? undefined,
  };
  const set = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, item] of Object.entries(changes)) {
      if (item) next.set(key, item);
      else next.delete(key);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };
  const list = useQuery({
    queryKey: [...KEY, query],
    queryFn: () => apiList<BlocklistItem>('/admin/fraud/blocklist', { query }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => client.invalidateQueries({ queryKey: KEY });

  const save = async () => {
    const problem = blocklistValueError(type, value);
    if (problem) {
      setError(problem);
      return;
    }
    try {
      await apiRequest('/admin/fraud/blocklist', {
        method: 'POST',
        body: {
          type,
          value: value.trim(),
          reason: reason.trim(),
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
        },
      });
      toast.success('Rule added. The ad server uses it within a few seconds.');
      setAdding(false);
      setValue('');
      setReason('');
      setExpiresAt('');
      setError(null);
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  const toggle = async (row: BlocklistItem) => {
    try {
      await apiRequest(`/admin/fraud/blocklist/${row.id}`, {
        method: 'PATCH',
        body: { active: !row.active },
      });
      toast.success(row.active ? 'Rule turned off' : 'Rule turned on');
      await refresh();
    } catch (failure) {
      toast.error(errorMessage(failure));
    }
  };

  const columns: Column<BlocklistItem>[] = [
    { key: 'type', header: 'Type', cell: (row) => TYPE_LABEL[row.type] },
    { key: 'value', header: 'Value', cell: (row) => <code className="text-xs">{row.value}</code> },
    {
      key: 'reason',
      header: 'Reason',
      cell: (row) => <span className="line-clamp-1 text-muted-foreground">{row.reason}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) =>
        row.active ? <Badge variant="error">Blocking</Badge> : <Badge variant="outline">Off</Badge>,
    },
    {
      key: 'expires',
      header: 'Until',
      cell: (row) => (row.expiresAt ? formatDateTime(row.expiresAt) : 'Always'),
    },
    {
      key: 'added',
      header: 'Added',
      cell: (row) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.createdAt)}
          {row.createdBy ? ` · ${row.createdBy.name}` : ''}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Blocklist"
        description="Traffic that gets no ads and is never billed. Cloud data-centre ranges are loaded every Thursday."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus /> Add rule
          </Button>
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={(page) => set({ page: String(page) })}
        search={query.q}
        onSearchChange={(q) => set({ q: q || undefined })}
        searchPlaceholder="Search values"
        rowActions={[
          {
            label: 'Turn off',
            onSelect: (row) => void toggle(row),
            hidden: (row) => !row.active,
          },
          {
            label: 'Turn on',
            onSelect: (row) => void toggle(row),
            hidden: (row) => row.active,
          },
        ]}
        filters={
          <>
            <Select
              value={query.type ?? ALL}
              onValueChange={(next) => set({ type: next === ALL ? undefined : next })}
            >
              <SelectTrigger className="sm:w-40" aria-label="Type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All types</SelectItem>
                {BLOCKLIST_RULE_TYPES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {TYPE_LABEL[item]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={query.source} onValueChange={(next) => set({ source: next })}>
              <SelectTrigger className="sm:w-48" aria-label="Source">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">Added by admins</SelectItem>
                <SelectItem value="datacenter">Data-centre ranges</SelectItem>
                <SelectItem value="all">Everything</SelectItem>
              </SelectContent>
            </Select>
          </>
        }
        empty={{ title: 'No rules', description: 'Nothing is blocked by hand yet.' }}
      />

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a block rule</DialogTitle>
            <DialogDescription>
              Blocked traffic gets no ads at once, and its clicks and views are never billed.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="rule-type">What to block</Label>
              <Select value={type} onValueChange={(next) => setType(next as BlocklistRuleType)}>
                <SelectTrigger id="rule-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BLOCKLIST_RULE_TYPES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {TYPE_LABEL[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-value">Value</Label>
              <Input
                id="rule-value"
                value={value}
                placeholder={PLACEHOLDER[type]}
                onChange={(event) => setValue(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-reason">Reason</Label>
              <Input
                id="rule-reason"
                value={reason}
                placeholder="For example: click farm seen on news-site.example"
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rule-expires">Until (optional)</Label>
              <Input
                id="rule-expires"
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
            {error ? <p className="text-sm text-error">{error}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void save()}
              disabled={!value.trim() || reason.trim().length < 3}
            >
              Add rule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
