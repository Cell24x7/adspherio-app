import type { EmailSendingInfo, EmailSendingTestResult } from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';

const KEY = ['admin', 'email-sending'] as const;

type FieldErrors = Partial<Record<'apiKey' | 'fromName' | 'fromEmail' | 'apiUrl', string>>;

/**
 * Admin → Platform settings: send emails (verification links, notifications) through the MailFlow
 * API. The key is saved encrypted on the server and never shown again; super admin only.
 */
export function EmailSendingCard() {
  const owner = useCurrentUser().isSuperAdmin;
  const info = useQuery({
    queryKey: KEY,
    queryFn: () => apiRequest<EmailSendingInfo>('/admin/email-sending'),
  });
  if (!info.data) return null;
  return (
    <Card className="mb-6">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>Email sending (MailFlow)</CardTitle>
          <Badge variant={info.data.configured ? 'success' : 'outline'}>
            {info.data.configured ? 'MailFlow on' : 'Not set up'}
          </Badge>
        </div>
        <CardDescription>
          Verification links, password resets and notifications go out through the MailFlow API with
          your verified domain. Without it the server’s own email setup is used.
          {owner ? '' : ' Only the super admin can change this.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {owner ? (
          <EmailSendingForm key={info.data.updatedAt ?? 'new'} info={info.data} />
        ) : (
          <Summary info={info.data} />
        )}
      </CardContent>
    </Card>
  );
}

function Summary({ info }: { info: EmailSendingInfo }) {
  if (!info.configured) return <p className="text-sm text-muted-foreground">Not set up yet.</p>;
  return (
    <p className="text-sm">
      From {info.fromName} &lt;{info.fromEmail}&gt; · key ending {info.keyLast4}
    </p>
  );
}

function EmailSendingForm({ info }: { info: EmailSendingInfo }) {
  const client = useQueryClient();
  const [apiUrl, setApiUrl] = useState(info.apiUrl);
  const [apiKey, setApiKey] = useState('');
  const [fromName, setFromName] = useState(info.fromName ?? 'Adspherio');
  const [fromEmail, setFromEmail] = useState(info.fromEmail ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});

  const save = useMutation({
    mutationFn: () =>
      apiRequest<EmailSendingInfo>('/admin/email-sending', {
        method: 'PUT',
        body: {
          apiUrl: apiUrl.trim(),
          fromName: fromName.trim(),
          fromEmail: fromEmail.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
      }),
    meta: { silent: true },
    onSuccess: () => {
      toast.success('Saved. Emails now go out through MailFlow. Send a test email to check.');
      setApiKey('');
      void client.invalidateQueries({ queryKey: KEY });
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        const next: FieldErrors = {};
        for (const detail of error.details) {
          const field = detail.path.split('.').pop() as keyof FieldErrors;
          if (['apiKey', 'fromName', 'fromEmail', 'apiUrl'].includes(field)) {
            next[field] = detail.message;
          }
        }
        setErrors(next);
      }
      toast.error(errorMessage(error));
    },
  });

  const test = useMutation({
    mutationFn: () =>
      apiRequest<EmailSendingTestResult>('/admin/email-sending/test', { method: 'POST' }),
    meta: { silent: true },
    onSuccess: (result) => toast.success(`Test email sent to ${result.to}. Check the inbox.`),
    onError: (error) => toast.error(errorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: () => apiRequest<void>('/admin/email-sending', { method: 'DELETE' }),
    meta: { silent: true },
    onSuccess: () => {
      toast.success('MailFlow removed. The server’s own email setup is used again.');
      void client.invalidateQueries({ queryKey: KEY });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function submit() {
    const next: FieldErrors = {};
    if (!info.configured && !apiKey.trim()) next.apiKey = 'Paste the MailFlow API key';
    if (!fromName.trim()) next.fromName = 'Write the sender name';
    if (!/^\S+@\S+\.\S+$/.test(fromEmail.trim())) {
      next.fromEmail = 'Write an address on your verified domain';
    }
    setErrors(next);
    if (Object.keys(next).length === 0) save.mutate();
  }

  const field = (
    id: keyof FieldErrors,
    label: string,
    hint: string,
    input: React.ReactNode,
  ): React.ReactNode => (
    <div className="space-y-1.5">
      <Label htmlFor={`email-${id}`}>{label}</Label>
      {input}
      <p id={`email-${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {errors[id] ? (
        <p id={`email-${id}-error`} className="text-sm text-destructive">
          {errors[id]}
        </p>
      ) : null}
    </div>
  );
  const describedBy = (id: keyof FieldErrors) =>
    errors[id] ? `email-${id}-hint email-${id}-error` : `email-${id}-hint`;

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {field(
          'apiKey',
          'API key',
          info.configured
            ? `Saved key ends in ${info.keyLast4 ?? '????'}. Leave empty to keep it.`
            : 'From MailFlow → API keys. Kept encrypted; it is never shown again.',
          <Input
            id="email-apiKey"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            aria-invalid={errors.apiKey ? true : undefined}
            aria-describedby={describedBy('apiKey')}
          />,
        )}
        {field(
          'apiUrl',
          'Send API address',
          'The MailFlow send address (https).',
          <Input
            id="email-apiUrl"
            value={apiUrl}
            onChange={(event) => setApiUrl(event.target.value)}
            aria-invalid={errors.apiUrl ? true : undefined}
            aria-describedby={describedBy('apiUrl')}
          />,
        )}
        {field(
          'fromName',
          'Sender name',
          'Shown as who the email is from.',
          <Input
            id="email-fromName"
            value={fromName}
            onChange={(event) => setFromName(event.target.value)}
            aria-invalid={errors.fromName ? true : undefined}
            aria-describedby={describedBy('fromName')}
          />,
        )}
        {field(
          'fromEmail',
          'Sender address',
          'Must be on a domain verified in MailFlow, for example sales@cell24x7.in.',
          <Input
            id="email-fromEmail"
            type="email"
            value={fromEmail}
            onChange={(event) => setFromEmail(event.target.value)}
            aria-invalid={errors.fromEmail ? true : undefined}
            aria-describedby={describedBy('fromEmail')}
          />,
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        {info.configured ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={test.isPending}
              onClick={() => test.mutate()}
            >
              {test.isPending ? 'Sending…' : 'Send a test email to me'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Stop using MailFlow
            </Button>
          </>
        ) : null}
        {info.updatedAt ? (
          <span className="text-xs text-muted-foreground">
            Last changed {formatDateTime(info.updatedAt)}
          </span>
        ) : null}
      </div>
    </form>
  );
}
