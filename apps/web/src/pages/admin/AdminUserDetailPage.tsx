import {
  ACCOUNT_REJECTION_REASON_LABELS,
  ANONYMISE_CONFIRM_WORD,
  AccountRejectionReason,
  addAdminNoteRequestSchema,
} from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router';
import { toast } from 'sonner';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, PageSpinner } from '@/components/ui/feedback';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
  SubmitButton,
  useZodForm,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Money } from '@/components/ui/money';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { NotFoundPage } from '@/pages/errors/ErrorPages';

import { WalletAdjustDialog } from './WalletAdjustDialog';
import { ApiError, apiRequest } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/lib/format';

interface Address {
  line1: string;
  line2: string | null;
  city: string;
  stateCode: string;
  pincode: string;
}
interface Detail {
  user: {
    id: string;
    name: string;
    email: string;
    phone: string | null;
    role: 'admin' | 'advertiser' | 'publisher';
    status: string;
    isSuperAdmin: boolean;
    emailVerified: boolean;
    twoFactorEnabled: boolean;
    createdAt: string;
    lastLoginAt: string | null;
    termsAccepted: { version: string; at: string } | null;
    /** UTM tags and landing page from the website (plan 08). */
    signupAttribution: Record<string, string> | null;
    rejection: { reason: AccountRejectionReason; note: string | null; at: string } | null;
    suspension: { reason: string; at: string } | null;
    anonymisedAt: string | null;
  };
  notes: {
    id: string;
    text: string;
    author: { name: string; email: string } | null;
    createdAt: string;
  }[];
  loginHistory: {
    id: string;
    deviceLabel: string;
    location: string | null;
    startedAt: string;
    lastUsedAt: string;
    endedAt: string | null;
    endReason: string | null;
  }[];
  advertiser?: {
    profile: {
      businessName: string;
      contactPerson: string;
      phone: string;
      address: Address;
      website: string | null;
      industry: string;
      gstin: string | null;
      submittedAt: string | null;
    } | null;
    wallet: {
      paidPaise: number;
      promoPaise: number;
      heldPaise: number;
      availablePaise: number;
    } | null;
    ledger: {
      id: string;
      type: string;
      bucket: string;
      amountPaise: number;
      description: string;
      createdAt: string;
    }[];
    campaigns: {
      id: string;
      name: string;
      status: string;
      format: string;
      pricingModel: string;
      spentPaise: number;
      totalBudgetPaise: number;
    }[];
  };
  publisher?: {
    profile: {
      publisherType: string;
      displayName: string;
      phone: string;
      address: Address;
      submittedAt: string | null;
    } | null;
    earningsHold: { reason: string; at: string } | null;
    sites: { id: string; domain: string; name: string; status: string }[];
    earnings: { stage: string; estimatedMicros: number; finalPaise: number }[];
    kyc: {
      status: string;
      panLast4: string | null;
      bankLast4: string | null;
      ifsc: string | null;
      upiMasked: string | null;
      submittedAt: string | null;
    } | null;
  };
}

function AdjustButton({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Adjust wallet
      </Button>
      {open ? <WalletAdjustDialog userId={userId} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children ?? '—'}</dd>
    </div>
  );
}

const ATTRIBUTION_LABELS: Record<string, string> = {
  utm_source: 'Source',
  utm_medium: 'Medium',
  utm_campaign: 'Campaign',
  utm_term: 'Term',
  utm_content: 'Content',
  ref: 'Referral',
  landing: 'First page',
};

/** "Source: google · Campaign: diwali · First page: /publishers" */
const attributionText = (value: Record<string, string>) =>
  Object.entries(value)
    .map(([key, text]) => `${ATTRIBUTION_LABELS[key] ?? key}: ${text}`)
    .join(' · ');

const address = (value: Address) =>
  [value.line1, value.line2, value.city, value.stateCode, value.pincode].filter(Boolean).join(', ');

type Action =
  'approve' | 'reject' | 'suspend' | 'reactivate' | 'resend' | 'reset2fa' | 'anonymise' | null;

function Actions({ detail }: { detail: Detail }) {
  const client = useQueryClient();
  const me = useCurrentUser();
  const [action, setAction] = useState<Action>(null);
  const [reason, setReason] = useState<AccountRejectionReason>('incomplete_details');
  const [text, setText] = useState('');
  const [word, setWord] = useState('');
  const { user } = detail;
  const run = async (path: string, body?: unknown, message = 'Done') => {
    await apiRequest(`/admin/users/${user.id}/${path}`, { method: 'POST', body });
    toast.success(message);
    setText('');
    await client.invalidateQueries({ queryKey: ['admin', 'users'] });
  };
  const self = user.id === me.id;
  const customer = user.role !== 'admin';
  if (user.anonymisedAt)
    return <Badge variant="outline">Personal data removed {formatDate(user.anonymisedAt)}</Badge>;
  const closed = user.status === 'suspended' || user.status === 'rejected';
  return (
    <div className="flex flex-wrap gap-2">
      {customer && user.status === 'pending_approval' ? (
        <>
          <Button onClick={() => setAction('approve')}>Approve</Button>
          <Button variant="destructive" onClick={() => setAction('reject')}>
            Reject
          </Button>
        </>
      ) : null}
      {customer && user.status !== 'suspended' && !self ? (
        <Button variant="outline" className="text-destructive" onClick={() => setAction('suspend')}>
          Suspend
        </Button>
      ) : null}
      {customer && user.status === 'suspended' ? (
        <Button variant="outline" onClick={() => setAction('reactivate')}>
          Reactivate
        </Button>
      ) : null}
      {!user.emailVerified ? (
        <Button variant="outline" onClick={() => setAction('resend')}>
          Resend verification
        </Button>
      ) : null}
      {user.twoFactorEnabled && !self && (customer || me.isSuperAdmin) ? (
        <Button variant="outline" onClick={() => setAction('reset2fa')}>
          Reset 2FA
        </Button>
      ) : null}
      {customer && closed && me.isSuperAdmin ? (
        <Button
          variant="outline"
          className="text-destructive"
          onClick={() => setAction('anonymise')}
        >
          Remove personal data
        </Button>
      ) : null}

      <ConfirmDialog
        open={action === 'approve'}
        onOpenChange={() => setAction(null)}
        title={`Approve ${user.name}?`}
        description="They get an email and can start using Adspherio."
        confirmLabel="Approve"
        onConfirm={() => run('approve', undefined, 'Account approved')}
      />
      <ConfirmDialog
        open={action === 'reject'}
        onOpenChange={() => setAction(null)}
        title={`Reject ${user.name}?`}
        description="They see the reason and can fix their details and resubmit."
        confirmLabel="Reject"
        destructive
        onConfirm={() =>
          run('reject', { reason, note: text.trim() || undefined }, 'Account rejected')
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="reject-reason">Reason</Label>
            <Select
              value={reason}
              onValueChange={(value) => setReason(value as AccountRejectionReason)}
            >
              <SelectTrigger id="reject-reason">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.values(AccountRejectionReason).map((value) => (
                  <SelectItem key={value} value={value}>
                    {ACCOUNT_REJECTION_REASON_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reject-note">Note for the user (optional)</Label>
            <Textarea
              id="reject-note"
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={2000}
              placeholder="What should they change?"
            />
          </div>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={action === 'suspend'}
        onOpenChange={() => setAction(null)}
        title={`Suspend ${user.name}?`}
        description={
          user.role === 'advertiser'
            ? 'They are logged out and their running campaigns are paused.'
            : 'They are logged out, their ads stop and their earnings are held.'
        }
        confirmLabel="Suspend"
        destructive
        confirmDisabled={text.trim().length < 5}
        onConfirm={() => run('suspend', { reason: text.trim() }, 'Account suspended')}
      >
        <div className="space-y-1.5">
          <Label htmlFor="suspend-reason">Reason (shown to the user)</Label>
          <Textarea
            id="suspend-reason"
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={2000}
          />
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={action === 'reactivate'}
        onOpenChange={() => setAction(null)}
        title={`Reactivate ${user.name}?`}
        description="Everything paused by the suspension is restored."
        confirmLabel="Reactivate"
        onConfirm={() => run('reactivate', undefined, 'Account reactivated')}
      />
      <ConfirmDialog
        open={action === 'resend'}
        onOpenChange={() => setAction(null)}
        title="Resend the verification email?"
        confirmLabel="Send"
        onConfirm={() => run('resend-verification', undefined, 'Verification email sent')}
      />
      <ConfirmDialog
        open={action === 'anonymise'}
        onOpenChange={() => setAction(null)}
        title={`Remove ${user.name}’s personal data?`}
        description="Use this when the person asks for their data to be deleted (DPDP Act). Name, email, phone, sign-in, notifications, bank details and KYC files are removed for good. Invoices, payouts, the ledger and tax records are kept, as the law requires. This cannot be undone."
        confirmLabel="Remove personal data"
        destructive
        confirmDisabled={text.trim().length < 5 || word !== ANONYMISE_CONFIRM_WORD}
        onConfirm={async () => {
          await run('anonymise', { reason: text.trim(), confirm: word }, 'Personal data removed');
          setWord('');
        }}
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="anonymise-reason">Reason (for the audit log)</Label>
            <Textarea
              id="anonymise-reason"
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={2000}
              placeholder="Deletion request by email on …"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="anonymise-word">Type {ANONYMISE_CONFIRM_WORD} to confirm</Label>
            <Input
              id="anonymise-word"
              value={word}
              onChange={(event) => setWord(event.target.value)}
              autoComplete="off"
            />
          </div>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={action === 'reset2fa'}
        onOpenChange={() => setAction(null)}
        title={`Reset ${user.name}’s two-factor login?`}
        description="Only do this after checking who is asking (for example a call from their registered phone). They are logged out and must set it up again."
        confirmLabel="Reset 2FA"
        destructive
        onConfirm={() => run('reset-2fa', undefined, 'Two-factor login reset')}
      />
    </div>
  );
}

function NotesTab({ detail }: { detail: Detail }) {
  const client = useQueryClient();
  const form = useZodForm(addAdminNoteRequestSchema, { defaultValues: { text: '' } });
  return (
    <div className="space-y-4">
      <Form
        form={form}
        warnOnLeave={false}
        onSubmit={async (values) => {
          await apiRequest(`/admin/users/${detail.user.id}/notes`, {
            method: 'POST',
            body: values,
          });
          form.reset({ text: '' });
          await client.invalidateQueries({ queryKey: ['admin', 'users', detail.user.id] });
        }}
      >
        <FormField
          control={form.control}
          name="text"
          render={({ field }) => (
            <FormItem>
              <FormControl>
                <Textarea
                  {...field}
                  placeholder="Add a note for other admins (cannot be edited later)"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <SubmitButton size="sm">Add note</SubmitButton>
      </Form>
      {detail.notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No notes yet.</p>
      ) : null}
      <ul className="space-y-3">
        {detail.notes.map((note) => (
          <li key={note.id} className="rounded-control border bg-page p-3 text-sm">
            <p className="whitespace-pre-wrap">{note.text}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {note.author?.name ?? 'Unknown'} · {formatDateTime(note.createdAt)}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One user, everything an admin needs to review them (ADM-02). */
export function AdminUserDetailPage() {
  const { id = '' } = useParams();
  const detail = useQuery({
    queryKey: ['admin', 'users', id],
    queryFn: () => apiRequest<Detail>(`/admin/users/${id}`),
    meta: { silent: true },
  });
  if (detail.isPending) return <PageSpinner />;
  if (detail.isError)
    return detail.error instanceof ApiError && detail.error.status === 404 ? (
      <NotFoundPage />
    ) : (
      <EmptyState title="Could not load this user" />
    );
  const data = detail.data;
  const { user } = data;
  return (
    <>
      <PageHeader
        title={
          data.advertiser?.profile?.businessName ??
          data.publisher?.profile?.displayName ??
          user.name
        }
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={user.status} />
            <span className="capitalize">{user.role}</span> · {user.email}
          </span>
        }
        actions={<Actions detail={data} />}
      />
      {user.rejection ? (
        <Card className="mb-4 border-error/30 bg-error/5 p-4 text-sm">
          <strong>Rejected:</strong> {ACCOUNT_REJECTION_REASON_LABELS[user.rejection.reason]}
          {user.rejection.note ? ` — ${user.rejection.note}` : ''}
        </Card>
      ) : null}
      {user.suspension ? (
        <Card className="mb-4 border-error/30 bg-error/5 p-4 text-sm">
          <strong>Suspended:</strong> {user.suspension.reason} ({formatDateTime(user.suspension.at)}
          )
        </Card>
      ) : null}
      <Tabs defaultValue="profile">
        <TabsList className="flex-wrap">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          {data.advertiser ? <TabsTrigger value="wallet">Wallet</TabsTrigger> : null}
          {data.advertiser ? <TabsTrigger value="campaigns">Campaigns</TabsTrigger> : null}
          {data.publisher ? <TabsTrigger value="sites">Sites and earnings</TabsTrigger> : null}
          {data.publisher ? <TabsTrigger value="kyc">KYC</TabsTrigger> : null}
          <TabsTrigger value="logins">Login history</TabsTrigger>
          <TabsTrigger value="notes">Notes ({data.notes.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Account</CardTitle>
              </CardHeader>
              <CardContent>
                <dl>
                  <Field label="Name">{user.name}</Field>
                  <Field label="Email">
                    {user.email}{' '}
                    {user.emailVerified ? (
                      <Badge variant="success">Verified</Badge>
                    ) : (
                      <Badge variant="warning">Not verified</Badge>
                    )}
                  </Field>
                  <Field label="Phone">{user.phone}</Field>
                  <Field label="Two-factor login">{user.twoFactorEnabled ? 'On' : 'Off'}</Field>
                  <Field label="Signed up">{formatDateTime(user.createdAt)}</Field>
                  <Field label="Last login">{formatDateTime(user.lastLoginAt)}</Field>
                  <Field label="Terms accepted">
                    {user.termsAccepted
                      ? `Version ${user.termsAccepted.version}, ${formatDateTime(user.termsAccepted.at)}`
                      : null}
                  </Field>
                  <Field label="Signed up from">
                    {user.signupAttribution ? attributionText(user.signupAttribution) : null}
                  </Field>
                </dl>
              </CardContent>
            </Card>
            {data.advertiser ? (
              <Card>
                <CardHeader>
                  <CardTitle>Business</CardTitle>
                </CardHeader>
                <CardContent>
                  {data.advertiser.profile ? (
                    <dl>
                      <Field label="Business">{data.advertiser.profile.businessName}</Field>
                      <Field label="Contact">
                        {data.advertiser.profile.contactPerson} · {data.advertiser.profile.phone}
                      </Field>
                      <Field label="Address">{address(data.advertiser.profile.address)}</Field>
                      <Field label="Website">
                        {data.advertiser.profile.website ? (
                          <a
                            href={data.advertiser.profile.website}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="text-brand-blue hover:underline"
                          >
                            {data.advertiser.profile.website}
                          </a>
                        ) : null}
                      </Field>
                      <Field label="Industry">{data.advertiser.profile.industry}</Field>
                      <Field label="GSTIN">{data.advertiser.profile.gstin}</Field>
                      <Field label="Submitted">
                        {formatDateTime(data.advertiser.profile.submittedAt)}
                      </Field>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">No profile yet.</p>
                  )}
                </CardContent>
              </Card>
            ) : null}
            {data.publisher ? (
              <Card>
                <CardHeader>
                  <CardTitle>Publisher</CardTitle>
                </CardHeader>
                <CardContent>
                  {data.publisher.profile ? (
                    <dl>
                      <Field label="Name">{data.publisher.profile.displayName}</Field>
                      <Field label="Type">
                        <span className="capitalize">{data.publisher.profile.publisherType}</span>
                      </Field>
                      <Field label="Phone">{data.publisher.profile.phone}</Field>
                      <Field label="Address">{address(data.publisher.profile.address)}</Field>
                      <Field label="Submitted">
                        {formatDateTime(data.publisher.profile.submittedAt)}
                      </Field>
                      <Field label="Earnings hold">
                        {data.publisher.earningsHold
                          ? `${data.publisher.earningsHold.reason} (${formatDate(data.publisher.earningsHold.at)})`
                          : 'None'}
                      </Field>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">No profile yet.</p>
                  )}
                </CardContent>
              </Card>
            ) : null}
          </div>
        </TabsContent>

        {data.advertiser ? (
          <TabsContent value="wallet">
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>Wallet</CardTitle>
                <AdjustButton userId={data.user.id} />
              </CardHeader>
              <CardContent className="space-y-4">
                {data.advertiser.wallet ? (
                  <dl className="grid gap-2 sm:grid-cols-4">
                    <Field label="Available">
                      <Money paise={data.advertiser.wallet.availablePaise} />
                    </Field>
                    <Field label="Paid credit">
                      <Money paise={data.advertiser.wallet.paidPaise} />
                    </Field>
                    <Field label="Promo credit">
                      <Money paise={data.advertiser.wallet.promoPaise} />
                    </Field>
                    <Field label="Held">
                      <Money paise={data.advertiser.wallet.heldPaise} />
                    </Field>
                  </dl>
                ) : (
                  <p className="text-sm text-muted-foreground">No wallet yet.</p>
                )}
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground uppercase">
                    <tr>
                      <th className="py-2">Date</th>
                      <th>Entry</th>
                      <th className="text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.advertiser.ledger.map((entry) => (
                      <tr key={entry.id} className="border-t">
                        <td className="py-2">{formatDateTime(entry.createdAt)}</td>
                        <td>
                          {entry.description}{' '}
                          <span className="text-xs text-muted-foreground">({entry.bucket})</span>
                        </td>
                        <td
                          className={
                            entry.amountPaise < 0
                              ? 'text-right text-error'
                              : 'text-right text-success'
                          }
                        >
                          <Money paise={entry.amountPaise} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          </TabsContent>
        ) : null}

        {data.advertiser ? (
          <TabsContent value="campaigns">
            <Card className="p-4">
              {data.advertiser.campaigns.length === 0 ? (
                <p className="text-sm text-muted-foreground">No campaigns yet.</p>
              ) : (
                <ul className="divide-y">
                  {data.advertiser.campaigns.map((campaign) => (
                    <li
                      key={campaign.id}
                      className="flex items-center justify-between gap-3 py-2 text-sm"
                    >
                      <span>
                        <strong>{campaign.name}</strong>{' '}
                        <span className="text-muted-foreground uppercase">
                          {campaign.format} · {campaign.pricingModel}
                        </span>
                      </span>
                      <span className="flex items-center gap-3">
                        <Money paise={campaign.spentPaise} /> /{' '}
                        <Money paise={campaign.totalBudgetPaise} />
                        <StatusBadge status={campaign.status} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </TabsContent>
        ) : null}

        {data.publisher ? (
          <TabsContent value="sites">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="p-4">
                <p className="mb-2 font-semibold">Sites</p>
                {data.publisher.sites.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No sites yet.</p>
                ) : (
                  <ul className="divide-y">
                    {data.publisher.sites.map((site) => (
                      <li key={site.id} className="flex justify-between py-2 text-sm">
                        <span>{site.domain}</span>
                        <StatusBadge status={site.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card className="p-4">
                <p className="mb-2 font-semibold">Earnings by stage</p>
                {data.publisher.earnings.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No earnings yet.</p>
                ) : (
                  <ul className="divide-y">
                    {data.publisher.earnings.map((row) => (
                      <li key={row.stage} className="flex justify-between py-2 text-sm">
                        <StatusBadge status={row.stage} />
                        <Money paise={row.finalPaise || Math.floor(row.estimatedMicros / 10_000)} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </TabsContent>
        ) : null}

        {data.publisher ? (
          <TabsContent value="kyc">
            <Card className="p-4">
              {data.publisher.kyc ? (
                <dl>
                  <Field label="Status">
                    <StatusBadge status={data.publisher.kyc.status} />
                  </Field>
                  <Field label="PAN">
                    {data.publisher.kyc.panLast4 ? `•••••••${data.publisher.kyc.panLast4}` : null}
                  </Field>
                  <Field label="Bank account">
                    {data.publisher.kyc.bankLast4
                      ? `•••• ${data.publisher.kyc.bankLast4} (${data.publisher.kyc.ifsc ?? ''})`
                      : null}
                  </Field>
                  <Field label="UPI">{data.publisher.kyc.upiMasked}</Field>
                  <Field label="Submitted">{formatDateTime(data.publisher.kyc.submittedAt)}</Field>
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">
                  KYC not submitted yet (needed before the first payout).
                </p>
              )}
            </Card>
          </TabsContent>
        ) : null}

        <TabsContent value="logins">
          <Card className="p-4">
            {data.loginHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground">No logins yet.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground uppercase">
                  <tr>
                    <th className="py-2">Device</th>
                    <th>Logged in</th>
                    <th>Last active</th>
                    <th>Ended</th>
                  </tr>
                </thead>
                <tbody>
                  {data.loginHistory.map((login) => (
                    <tr key={login.id} className="border-t">
                      <td className="py-2">{login.deviceLabel}</td>
                      <td>{formatDateTime(login.startedAt)}</td>
                      <td>{formatDateTime(login.lastUsedAt)}</td>
                      <td>
                        {login.endedAt
                          ? `${formatDateTime(login.endedAt)} (${login.endReason ?? ''})`
                          : 'Active'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="notes">
          <NotesTab detail={data} />
        </TabsContent>
      </Tabs>
    </>
  );
}
