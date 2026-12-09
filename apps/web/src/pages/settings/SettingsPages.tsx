/** Account settings (AUTH-07): profile, email, password, 2FA, sessions and notification emails. */
import {
  changeEmailRequestSchema,
  changePasswordRequestSchema,
  personNameSchema,
  indianMobileSchema,
  regenerateBackupCodesRequestSchema,
  twoFactorDisableRequestSchema,
  type AccessTokenResponse,
  type Me,
  type NotificationTypeInfo,
  type SessionInfo,
} from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Laptop } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, Skeleton } from '@/components/ui/feedback';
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
import { Switch } from '@/components/ui/switch';
import { ProfileEditor } from '@/features/ProfileForm';
import { BackupCodes, TwoFactorSetup } from '@/features/TwoFactorSetup';
import { PageHeader } from '@/layouts/PanelLayout';
import { PasswordHint, PasswordInput } from '@/pages/auth/PasswordInput';
import { apiRequest, logoutRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';
import { ME_QUERY_KEY, signIn } from '@/lib/auth/session';
import { formatDateTime, timeAgo } from '@/lib/format';
import { cn } from '@/lib/utils';

const TABS = [
  { to: '/settings/profile', label: 'Profile' },
  { to: '/settings/security', label: 'Security' },
  { to: '/settings/notifications', label: 'Notifications' },
];

export function SettingsLayout() {
  return (
    <>
      <PageHeader title="Settings" description="Your account, security and email choices." />
      <nav className="mb-6 flex gap-1 border-b" aria-label="Settings sections">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            className={({ isActive }) =>
              cn(
                '-mb-px border-b-2 px-4 py-2 text-sm font-medium',
                isActive
                  ? 'border-brand-blue text-brand-navy'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}

// --- Profile ---

const basicsSchema = z.object({ name: personNameSchema, phone: indianMobileSchema });

function BasicsCard({ me }: { me: Me }) {
  const client = useQueryClient();
  const form = useZodForm(basicsSchema, {
    defaultValues: { name: me.name, phone: me.phone?.replace(/^\+91/, '') ?? '' },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your details</CardTitle>
      </CardHeader>
      <CardContent>
        <Form
          form={form}
          onSubmit={async (values) => {
            try {
              const updated = await apiRequest<Me>('/me', { method: 'PATCH', body: values });
              client.setQueryData(ME_QUERY_KEY, updated);
              form.reset({ name: updated.name, phone: updated.phone?.replace(/^\+91/, '') ?? '' });
              toast.success('Saved');
            } catch (error) {
              if (!applyFieldErrors(error, form.setError, ['name', 'phone'])) throw error;
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input {...field} autoComplete="name" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="phone"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Mobile</FormLabel>
                  <FormControl>
                    <Input {...field} type="tel" autoComplete="tel" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <SubmitButton>Save</SubmitButton>
        </Form>
      </CardContent>
    </Card>
  );
}

function EmailCard({ me }: { me: Me }) {
  const client = useQueryClient();
  const form = useZodForm(changeEmailRequestSchema, {
    defaultValues: { newEmail: '', password: '' },
  });
  const cancel = useMutation({
    mutationFn: () => apiRequest('/me/email', { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ME_QUERY_KEY }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Login email</CardTitle>
        <CardDescription>
          You log in with <strong className="text-foreground">{me.email}</strong>.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {me.pendingEmail ? (
          <Alert tone="info" title="Waiting for confirmation">
            We sent a link to {me.pendingEmail}. Your email changes once you open it.{' '}
            <Button variant="link" className="h-auto p-0" onClick={() => cancel.mutate()}>
              Cancel the change
            </Button>
          </Alert>
        ) : null}
        <Form
          form={form}
          onSubmit={async (values) => {
            try {
              await apiRequest('/me/email', { method: 'POST', body: values });
              form.reset({ newEmail: '', password: '' });
              await client.invalidateQueries({ queryKey: ME_QUERY_KEY });
              toast.success('Check the new inbox for a confirmation link');
            } catch (error) {
              if (!applyFieldErrors(error, form.setError, ['newEmail', 'password'])) throw error;
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="newEmail"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>New email</FormLabel>
                  <FormControl>
                    <Input {...field} type="email" autoComplete="email" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Your password</FormLabel>
                  <FormControl>
                    <PasswordInput {...field} autoComplete="current-password" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <SubmitButton pendingLabel="Sending…">Change email</SubmitButton>
        </Form>
      </CardContent>
    </Card>
  );
}

export function ProfileSettingsPage() {
  const me = useCurrentUser();
  return (
    <div className="space-y-6">
      <BasicsCard me={me} />
      <EmailCard me={me} />
      {me.role !== 'admin' ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {me.role === 'advertiser' ? 'Business details' : 'Publisher details'}
            </CardTitle>
            <CardDescription>Used on invoices and payouts.</CardDescription>
          </CardHeader>
          <CardContent>
            <ProfileEditor role={me.role} submitLabel="Save details" />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

// --- Security ---

const passwordFormSchema = changePasswordRequestSchema
  .safeExtend({ confirm: z.string() })
  .refine((value) => value.newPassword === value.confirm, {
    path: ['confirm'],
    message: 'The passwords do not match',
  });

function PasswordCard() {
  const form = useZodForm(passwordFormSchema, {
    defaultValues: { currentPassword: '', newPassword: '', confirm: '' },
  });
  const newPassword = form.watch('newPassword');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>Changing it logs you out on your other devices.</CardDescription>
      </CardHeader>
      <CardContent>
        <Form
          form={form}
          onSubmit={async ({ currentPassword, newPassword: next }) => {
            try {
              const token = await apiRequest<AccessTokenResponse>('/auth/change-password', {
                method: 'POST',
                body: { currentPassword, newPassword: next },
              });
              signIn(token);
              form.reset({ currentPassword: '', newPassword: '', confirm: '' });
              toast.success('Password changed');
            } catch (error) {
              if (!applyFieldErrors(error, form.setError, ['currentPassword', 'newPassword']))
                throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="currentPassword"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Current password</FormLabel>
                <FormControl>
                  <PasswordInput {...field} autoComplete="current-password" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="newPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>New password</FormLabel>
                  <FormControl>
                    <PasswordInput {...field} autoComplete="new-password" />
                  </FormControl>
                  <PasswordHint value={newPassword} />
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="confirm"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Repeat new password</FormLabel>
                  <FormControl>
                    <PasswordInput {...field} autoComplete="new-password" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <SubmitButton>Change password</SubmitButton>
        </Form>
      </CardContent>
    </Card>
  );
}

function DisableTwoFactorDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const form = useZodForm(twoFactorDisableRequestSchema, {
    defaultValues: { password: '', code: '' },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Turn off two-factor login?</DialogTitle>
          <DialogDescription>
            Your account will be protected by your password only.
          </DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              await apiRequest('/me/2fa/disable', { method: 'POST', body: values });
              await client.invalidateQueries({ queryKey: ME_QUERY_KEY });
              toast.success('Two-factor login is off');
              onOpenChange(false);
            } catch (error) {
              if (!applyFieldErrors(error, form.setError, ['password', 'code'])) throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <PasswordInput {...field} autoComplete="current-password" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="code"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Code from your app</FormLabel>
                <FormControl>
                  <Input {...field} inputMode="numeric" autoComplete="one-time-code" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SubmitButton variant="destructive" className="w-full">
            Turn off
          </SubmitButton>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

function BackupCodesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const form = useZodForm(regenerateBackupCodesRequestSchema, { defaultValues: { code: '' } });
  const close = (next: boolean) => {
    if (!next) {
      setCodes(null);
      form.reset();
    }
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New backup codes</DialogTitle>
          <DialogDescription>Your old backup codes stop working.</DialogDescription>
        </DialogHeader>
        {codes ? (
          <BackupCodes codes={codes} onDone={() => close(false)} />
        ) : (
          <Form
            form={form}
            warnOnLeave={false}
            onSubmit={async (values) => {
              try {
                setCodes(
                  (
                    await apiRequest<{ backupCodes: string[] }>('/me/2fa/backup-codes', {
                      method: 'POST',
                      body: values,
                    })
                  ).backupCodes,
                );
              } catch (error) {
                if (!applyFieldErrors(error, form.setError, ['code'])) throw error;
              }
            }}
          >
            <FormField
              control={form.control}
              name="code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Code from your app</FormLabel>
                  <FormControl>
                    <Input {...field} inputMode="numeric" autoComplete="one-time-code" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <SubmitButton className="w-full">Make new codes</SubmitButton>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TwoFactorCard({ me }: { me: Me }) {
  const client = useQueryClient();
  const [setupOpen, setSetupOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [codesOpen, setCodesOpen] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Two-factor login{' '}
          {me.twoFactorEnabled ? (
            <Badge variant="success">On</Badge>
          ) : (
            <Badge variant="warning">Off</Badge>
          )}
        </CardTitle>
        <CardDescription>
          A code from an authenticator app is needed at every login.
          {me.role === 'admin' ? ' Required for admin accounts.' : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {me.twoFactorEnabled ? (
          <>
            <Button variant="outline" onClick={() => setCodesOpen(true)}>
              New backup codes
            </Button>
            {me.role !== 'admin' ? (
              <Button variant="outline" onClick={() => setDisableOpen(true)}>
                Turn off
              </Button>
            ) : null}
          </>
        ) : (
          <Button onClick={() => setSetupOpen(true)}>Turn on</Button>
        )}
      </CardContent>
      <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set up two-factor login</DialogTitle>
          </DialogHeader>
          <TwoFactorSetup
            onDone={() => {
              setSetupOpen(false);
              void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
            }}
          />
        </DialogContent>
      </Dialog>
      <DisableTwoFactorDialog open={disableOpen} onOpenChange={setDisableOpen} />
      <BackupCodesDialog open={codesOpen} onOpenChange={setCodesOpen} />
    </Card>
  );
}

function SessionsCard() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [confirmAll, setConfirmAll] = useState(false);
  const sessions = useQuery({
    queryKey: ['me', 'sessions'],
    queryFn: () => apiRequest<SessionInfo[]>('/me/sessions'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest(`/me/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('That device was logged out');
      return client.invalidateQueries({ queryKey: ['me', 'sessions'] });
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Where you are logged in</CardTitle>
        <CardDescription>Log out any device you do not recognise.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {sessions.isPending ? <Skeleton className="h-14" /> : null}
        <ul className="divide-y rounded-control border">
          {sessions.data?.map((session) => (
            <li key={session.id} className="flex items-center gap-3 p-3">
              <Laptop className="size-5 text-muted-foreground" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium text-brand-navy">
                  {session.deviceLabel}{' '}
                  {session.current ? (
                    <Badge variant="success" className="ml-1">
                      This device
                    </Badge>
                  ) : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  Logged in {formatDateTime(session.createdAt)} · active{' '}
                  {timeAgo(session.lastUsedAt)}
                  {session.location ? ` · ${session.location}` : ''}
                </p>
              </div>
              {session.current ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(session.id)}
                >
                  Log out
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Button variant="outline" className="text-destructive" onClick={() => setConfirmAll(true)}>
          Log out of all devices
        </Button>
        <ConfirmDialog
          open={confirmAll}
          onOpenChange={setConfirmAll}
          title="Log out of all devices?"
          description="Every device, including this one, will need to log in again."
          confirmLabel="Log out everywhere"
          destructive
          onConfirm={async () => {
            await apiRequest('/auth/logout-all', { method: 'POST' });
            await logoutRequest();
            void navigate('/login');
          }}
        />
      </CardContent>
    </Card>
  );
}

export function SecuritySettingsPage() {
  const me = useCurrentUser();
  return (
    <div className="space-y-6">
      <PasswordCard />
      <TwoFactorCard me={me} />
      <SessionsCard />
    </div>
  );
}

// --- Notifications ---

const CATEGORY_LABELS: Record<NotificationTypeInfo['category'], string> = {
  security: 'Security',
  money: 'Money',
  account: 'Account',
  campaigns: 'Campaigns',
  publishing: 'Websites and ads',
  payouts: 'Payouts',
};

export function NotificationSettingsPage() {
  const client = useQueryClient();
  const prefs = useQuery({
    queryKey: ['me', 'notification-preferences'],
    queryFn: () => apiRequest<NotificationTypeInfo[]>('/me/notification-preferences'),
  });
  const update = useMutation({
    mutationFn: (change: Record<string, boolean>) =>
      apiRequest<NotificationTypeInfo[]>('/me/notification-preferences', {
        method: 'PUT',
        body: { prefs: change },
      }),
    onSuccess: (data) => client.setQueryData(['me', 'notification-preferences'], data),
  });
  const groups = (Object.keys(CATEGORY_LABELS) as NotificationTypeInfo['category'][])
    .map(
      (category) =>
        [category, (prefs.data ?? []).filter((item) => item.category === category)] as const,
    )
    .filter(([, items]) => items.length > 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Email notifications</CardTitle>
        <CardDescription>
          You always see notifications in the app. Security, money and account emails cannot be
          turned off.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {prefs.isPending ? <Skeleton className="h-40" /> : null}
        {groups.map(([category, items]) => (
          <section key={category}>
            <h3 className="mb-2 text-sm font-semibold">{CATEGORY_LABELS[category]}</h3>
            <ul className="divide-y rounded-control border">
              {items.map((item) => (
                <li key={item.type} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <label htmlFor={`pref-${item.type}`} className="flex-1">
                    {item.label}
                    {item.emailRequired ? (
                      <span className="ml-2 text-xs text-muted-foreground">Always on</span>
                    ) : null}
                  </label>
                  <Switch
                    id={`pref-${item.type}`}
                    checked={item.emailEnabled}
                    disabled={item.emailRequired || update.isPending}
                    onCheckedChange={(checked) => update.mutate({ [item.type]: checked })}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </CardContent>
    </Card>
  );
}
