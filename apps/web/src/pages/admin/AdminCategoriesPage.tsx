import type { CategoryInfo } from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';

const KEY = ['admin', 'categories'] as const;

/** ADM-06: the topic list used by websites, ads and campaigns. */
export function AdminCategoriesPage() {
  const client = useQueryClient();
  const list = useQuery({
    queryKey: KEY,
    queryFn: () => apiRequest<CategoryInfo[]>('/admin/categories'),
  });
  const [editing, setEditing] = useState<CategoryInfo | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CategoryInfo | null>(null);
  const [name, setName] = useState('');
  const [sensitive, setSensitive] = useState(false);
  const [sortOrder, setSortOrder] = useState('');
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: KEY });
    await client.invalidateQueries({ queryKey: ['categories'] });
  };
  const open = (category: CategoryInfo | 'new') => {
    setEditing(category);
    setName(category === 'new' ? '' : category.name);
    setSensitive(category === 'new' ? false : category.sensitive);
    setSortOrder(category === 'new' ? '' : String(category.sortOrder));
  };
  const save = async () => {
    const body = {
      name: name.trim(),
      sensitive,
      ...(sortOrder.trim() ? { sortOrder: Number(sortOrder) } : {}),
    };
    try {
      if (editing === 'new') await apiRequest('/admin/categories', { method: 'POST', body });
      else if (editing)
        await apiRequest(`/admin/categories/${editing.id}`, { method: 'PATCH', body });
      toast.success('Category saved');
      setEditing(null);
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const setActive = async (category: CategoryInfo, active: boolean) => {
    try {
      await apiRequest(`/admin/categories/${category.id}`, { method: 'PATCH', body: { active } });
      toast.success(active ? `${category.name} turned on` : `${category.name} turned off`);
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const columns: Column<CategoryInfo>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.slug}</p>
        </div>
      ),
    },
    {
      key: 'sensitive',
      header: 'Type',
      cell: (row) =>
        row.sensitive ? (
          <Badge variant="warning">Sensitive</Badge>
        ) : (
          <Badge variant="outline">Normal</Badge>
        ),
    },
    { key: 'order', header: 'Order', align: 'right', cell: (row) => row.sortOrder },
    {
      key: 'active',
      header: 'On',
      align: 'right',
      cell: (row) => (
        <Switch
          checked={row.active}
          aria-label={`${row.name} on`}
          onClick={(event) => event.stopPropagation()}
          onCheckedChange={(next) => void setActive(row, next)}
        />
      ),
    },
  ];
  return (
    <>
      <PageHeader
        title="Categories"
        description="Topics for websites, ads and campaigns. Sensitive topics are blocked on every website unless the publisher allows them. A category in use can only be turned off."
        actions={
          <Button onClick={() => open('new')}>
            <Plus /> Add category
          </Button>
        }
      />
      <DataTable
        columns={columns}
        rows={list.data}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        rowActions={[
          { label: 'Edit', onSelect: (row) => open(row) },
          { label: 'Delete', destructive: true, onSelect: (row) => setDeleting(row) },
        ]}
        empty={{ title: 'No categories' }}
      />
      <ConfirmDialog
        open={editing !== null}
        onOpenChange={(next) => !next && setEditing(null)}
        title={editing === 'new' ? 'Add category' : 'Edit category'}
        description={
          editing === 'new'
            ? 'The short code (slug) is made from the name and never changes.'
            : undefined
        }
        confirmLabel="Save"
        confirmDisabled={name.trim().length < 2}
        onConfirm={save}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="category-name">Name</Label>
            <Input
              id="category-name"
              value={name}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="category-order">Order (optional)</Label>
            <Input
              id="category-order"
              type="number"
              min={0}
              value={sortOrder}
              onChange={(event) => setSortOrder(event.target.value)}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="category-sensitive" className="font-normal">
              Sensitive (blocked unless a publisher allows it)
            </Label>
            <Switch id="category-sensitive" checked={sensitive} onCheckedChange={setSensitive} />
          </div>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`Delete ${deleting?.name ?? ''}?`}
        description="Only categories that nothing uses can be deleted. Otherwise turn it off."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await apiRequest(`/admin/categories/${deleting.id}`, { method: 'DELETE' });
            toast.success('Category deleted');
            setDeleting(null);
            await refresh();
          } catch (error) {
            toast.error(errorMessage(error));
          }
        }}
      />
    </>
  );
}
