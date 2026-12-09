import { twoFactorConfirmRequestSchema, type TwoFactorSetupResponse } from '@adspherio/shared';
import { useMutation } from '@tanstack/react-query';
import { Download, ShieldCheck } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useCopy } from '@/components/ui/code-block';
import { Alert, Spinner } from '@/components/ui/feedback';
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
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors, errorMessage } from '@/lib/api/errors';
import { saveBlob } from '@/lib/format';

/** Shows backup codes once, with copy and download (AUTH-04). */
export function BackupCodes({
  codes,
  onDone,
  doneLabel = 'I saved my backup codes',
}: {
  codes: string[];
  onDone: () => void;
  doneLabel?: string;
}) {
  const { copied, copy } = useCopy();
  const text = `Adspherio backup codes (each works once)\n\n${codes.join('\n')}\n`;
  return (
    <div className="space-y-4">
      <Alert tone="warning" title="Save these backup codes now">
        Each code works once if you lose your phone. You will not see them again.
      </Alert>
      <ul
        className="grid grid-cols-2 gap-2 rounded-control border bg-page p-4 font-mono text-sm"
        aria-label="Backup codes"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={() => void copy(text)}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          onClick={() =>
            saveBlob(new Blob([text], { type: 'text/plain' }), 'adspherio-backup-codes.txt')
          }
        >
          <Download /> Download
        </Button>
      </div>
      <Button type="button" className="w-full" onClick={onDone}>
        {doneLabel}
      </Button>
    </div>
  );
}

/** Turn on two-factor login: scan the QR code, confirm a code, save backup codes (AUTH-04). */
export function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setup = useMutation({
    mutationFn: () => apiRequest<TwoFactorSetupResponse>('/me/2fa/setup', { method: 'POST' }),
    meta: { silent: true },
  });
  const form = useZodForm(twoFactorConfirmRequestSchema, { defaultValues: { code: '' } });

  if (codes) return <BackupCodes codes={codes} onDone={onDone} />;
  if (!setup.data) {
    return (
      <div className="space-y-4">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            Install an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…).
          </li>
          <li>Scan the QR code we show you.</li>
          <li>Enter the 6-digit code from the app.</li>
        </ol>
        {setup.isError ? <Alert tone="error">{errorMessage(setup.error)}</Alert> : null}
        <Button className="w-full" disabled={setup.isPending} onClick={() => setup.mutate()}>
          {setup.isPending ? <Spinner /> : <ShieldCheck />} Start setup
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center gap-3">
        <img
          src={setup.data.qrCodeDataUrl}
          alt="QR code for your authenticator app"
          className="size-48 rounded-control border bg-white p-2"
        />
        <details className="w-full text-sm">
          <summary className="cursor-pointer text-center text-brand-blue">
            Can’t scan it? Type this key
          </summary>
          <code className="mt-2 block rounded-control bg-page p-3 text-center font-mono text-xs break-all">
            {setup.data.secret.replace(/(.{4})/g, '$1 ').trim()}
          </code>
        </details>
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Form
        form={form}
        warnOnLeave={false}
        onSubmit={async (values) => {
          setError(null);
          try {
            const result = await apiRequest<{ backupCodes: string[] }>('/me/2fa/confirm', {
              method: 'POST',
              body: values,
            });
            setCodes(result.backupCodes);
          } catch (failure) {
            if (!applyFieldErrors(failure, form.setError, ['code']))
              setError(errorMessage(failure));
          }
        }}
      >
        <FormField
          control={form.control}
          name="code"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Code from the app</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123 456"
                  autoFocus
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <SubmitButton className="w-full" pendingLabel="Checking…">
          Turn on two-factor login
        </SubmitButton>
      </Form>
    </div>
  );
}
