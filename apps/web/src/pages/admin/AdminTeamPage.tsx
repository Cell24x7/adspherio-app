import { inviteAdminRequestSchema, type AdminUserListItem } from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column, type RowAction } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  SubmitButton,
  useZodForm,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList, apiRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';

function InviteDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const form = useZodForm(inviteAdminRequestSchema, { defaultValues: { email: '', name: '' } });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite an admin</DialogTitle>
          <DialogDescription>
            They get an email to set their password. Admins have full access in Phase 1 and must use
            two-factor login.
          </DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              await apiRequest('/admin/team/invite', { method: 'POST', body: values });
              toast.success(`Invitation sent to ${values.email}`);
              form.reset();
              onOpenChange(false);
              await client.invalidateQueries({ queryKey: ['admin', 'users'] });
            } catch (error) {
              if (!applyFieldErrors(error, form.setError, ['email', 'name'])) throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input {...field} type="email" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SubmitButton className="w-full" pendingLabel="Sending…">
            Send invitation
          </SubmitButton>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

type TeamAction = {
  kind: 'disable' | 'enable' | 'resend' | 'reset2fa';
  admin: AdminUserListItem;
} | null;

/** Admin team (AUTH-06): the super admin invites, disables and enables admins. */
export function AdminTeamPage() {
  const me = useCurrentUser();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [inviting, setInviting] = useState(false);
  const [action, setAction] = useState<TeamAction>(null);
  const list = useQuery({
    queryKey: ['admin', 'users', 'admins', page],
    queryFn: () =>
      apiList<AdminUserListItem>('/admin/users', { query: { role: 'admin', page, limit: 20 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<AdminUserListItem>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">
            {row.name}{' '}
            {row.isSuperAdmin ? (
              <Badge variant="accent" className="ml-1">
                Super admin
              </Badge>
            ) : null}
            {row.id === me.id ? (
              <Badge variant="outline" className="ml-1">
                You
              </Badge>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">{row.email}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => (
        <StatusBadge status={row.status === 'pending_email' ? 'pending' : row.status} />
      ),
    },
    {
      key: '2fa',
      header: 'Two-factor',
      cell: (row) =>
        row.twoFactorEnabled ? (
          <Badge variant="success">On</Badge>
        ) : (
          <Badge variant="warning">Not set up</Badge>
        ),
    },
    { key: 'lastLoginAt', header: 'Last login', cell: (row) => formatDateTime(row.lastLoginAt) },
  ];
  const superOnly = (row: AdminUserListItem) =>
    !me.isSuperAdmin || row.isSuperAdmin || row.id === me.id;
  const rowActions: RowAction<AdminUserListItem>[] = [
    { label: 'Open', onSelect: (row) => void navigate(`/admin/users/${row.id}`) },
    {
      label: 'Resend invitation',
      onSelect: (admin) => setAction({ kind: 'resend', admin }),
      hidden: (row) => superOnly(row) || row.status !== 'pending_email',
    },
    {
      label: 'Reset two-factor login',
      onSelect: (admin) => setAction({ kind: 'reset2fa', admin }),
      hidden: (row) => superOnly(row) || !row.twoFactorEnabled,
    },
    {
      label: 'Disable',
      destructive: true,
      onSelect: (admin) => setAction({ kind: 'disable', admin }),
      hidden: (row) => superOnly(row) || row.status === 'suspended',
    },
    {
      label: 'Enable',
      onSelect: (admin) => setAction({ kind: 'enable', admin }),
      hidden: (row) => superOnly(row) || row.status !== 'suspended',
    },
  ];
  const run = async () => {
    if (!action) return;
    const path =
      action.kind === 'reset2fa'
        ? `/admin/users/${action.admin.id}/reset-2fa`
        : `/admin/team/${action.admin.id}/${action.kind === 'resend' ? 'resend-invite' : action.kind}`;
    await apiRequest(path, { method: 'POST' });
    toast.success('Done');
    await client.invalidateQueries({ queryKey: ['admin', 'users'] });
  };
  const titles = {
    disable: 'Disable this admin?',
    enable: 'Enable this admin?',
    resend: 'Send the invitation again?',
    reset2fa: 'Reset their two-factor login?',
  } as const;
  return (
    <>
      <PageHeader
        title="Admin team"
        description="Everyone who can use the admin panel."
        actions={
          me.isSuperAdmin ? (
            <Button onClick={() => setInviting(true)}>
              <UserPlus /> Invite admin
            </Button>
          ) : undefined
        }
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={setPage}
        rowActions={rowActions}
      />
      <InviteDialog open={inviting} onOpenChange={setInviting} />
      <ConfirmDialog
        open={action !== null}
        onOpenChange={(open) => !open && setAction(null)}
        title={action ? titles[action.kind] : ''}
        description={
          action
            ? `${action.admin.name} (${action.admin.email})${action.kind === 'disable' ? ' is logged out at once and cannot log in until enabled.' : ''}`
            : undefined
        }
        destructive={action?.kind === 'disable' || action?.kind === 'reset2fa'}
        confirmLabel="Confirm"
        onConfirm={run}
      />
    </>
  );
}
