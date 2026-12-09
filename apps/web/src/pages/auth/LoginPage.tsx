import {
  backupCodeSchema,
  loginRequestSchema,
  totpCodeSchema,
  type LoginResponse,
  type Me,
} from '@adspherio/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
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
import { AuthHeading } from '@/layouts/AuthLayout';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { homePath, safeNextPath, signIn, statusPath } from '@/lib/auth/session';

import { PasswordInput } from './PasswordInput';

type Done = Extract<LoginResponse, { step: 'done' }>;

function useFinishLogin() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  return (data: Done) => {
    signIn({ accessToken: data.accessToken, expiresAt: data.expiresAt }, data.user);
    const user: Me = data.user;
    const next = safeNextPath(params.get('next'));
    // A user who still has to finish something (2FA setup, profile…) goes there first.
    void navigate(statusPath(user) ?? next ?? homePath(user), { replace: true });
  };
}

const codeFormSchema = z.object({ code: totpCodeSchema });
const backupFormSchema = z.object({ backupCode: backupCodeSchema });

function TwoFactorStep({ challengeToken, onBack }: { challengeToken: string; onBack: () => void }) {
  const finish = useFinishLogin();
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeForm = useZodForm(codeFormSchema, { defaultValues: { code: '' } });
  const backupForm = useZodForm(backupFormSchema, { defaultValues: { backupCode: '' } });
  const submit = async (body: { code: string } | { backupCode: string }) => {
    setError(null);
    try {
      finish(
        await apiRequest<Done>('/auth/login/2fa', {
          method: 'POST',
          auth: false,
          body: { challengeToken, ...body },
        }),
      );
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  return (
    <>
      <AuthHeading
        title="Two-factor login"
        description={
          useBackup
            ? 'Enter one of your backup codes.'
            : 'Enter the 6-digit code from your authenticator app.'
        }
      />
      {error ? (
        <Alert tone="error" className="mb-4">
          {error}
        </Alert>
      ) : null}
      {useBackup ? (
        <Form form={backupForm} onSubmit={submit} warnOnLeave={false}>
          <FormField
            control={backupForm.control}
            name="backupCode"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Backup code</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    autoComplete="one-time-code"
                    placeholder="ABCDE-FGHJK"
                    autoFocus
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SubmitButton className="w-full" pendingLabel="Checking…">
            Log in
          </SubmitButton>
        </Form>
      ) : (
        <Form form={codeForm} onSubmit={submit} warnOnLeave={false}>
          <FormField
            control={codeForm.control}
            name="code"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Code</FormLabel>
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
            Log in
          </SubmitButton>
        </Form>
      )}
      <div className="mt-4 flex justify-between text-sm">
        <Button variant="link" className="h-auto p-0" onClick={onBack}>
          Back
        </Button>
        <Button
          variant="link"
          className="h-auto p-0"
          onClick={() => {
            setUseBackup((value) => !value);
            setError(null);
          }}
        >
          {useBackup ? 'Use the app code' : 'Use a backup code'}
        </Button>
      </div>
    </>
  );
}

/** Login (AUTH-02) with the 2FA step (AUTH-04). */
export function LoginPage() {
  const finish = useFinishLogin();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(loginRequestSchema, { defaultValues: { email: '', password: '' } });
  const login = useMutation({
    mutationFn: (body: z.output<typeof loginRequestSchema>) =>
      apiRequest<LoginResponse>('/auth/login', { method: 'POST', auth: false, body }),
    meta: { silent: true },
  });

  if (challenge)
    return <TwoFactorStep challengeToken={challenge} onBack={() => setChallenge(null)} />;
  return (
    <>
      <AuthHeading title="Log in" description="Welcome back to Adspherio." />
      {error ? (
        <Alert tone="error" className="mb-4">
          {error}
        </Alert>
      ) : null}
      <Form
        form={form}
        warnOnLeave={false}
        onSubmit={async (values) => {
          setError(null);
          try {
            const result = await login.mutateAsync(values);
            if (result.step === 'two_factor') setChallenge(result.challengeToken);
            else finish(result);
          } catch (failure) {
            setError(errorMessage(failure));
          }
        }}
      >
        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Email</FormLabel>
              <FormControl>
                <Input {...field} type="email" autoComplete="email" autoFocus />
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
              <div className="flex items-center justify-between">
                <FormLabel>Password</FormLabel>
                <Link to="/forgot-password" className="text-xs text-brand-blue hover:underline">
                  Forgot password?
                </Link>
              </div>
              <FormControl>
                <PasswordInput {...field} autoComplete="current-password" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <SubmitButton className="w-full" pendingLabel="Logging in…">
          Log in
        </SubmitButton>
      </Form>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        New to Adspherio?{' '}
        <Link to="/signup" className="font-medium text-brand-blue hover:underline">
          Create an account
        </Link>
      </p>
    </>
  );
}
