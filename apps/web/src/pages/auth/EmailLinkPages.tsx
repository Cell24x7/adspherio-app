/**
 * Pages opened from email links and the "check your inbox" screens (AUTH-01, AUTH-03, AUTH-06,
 * AUTH-07). Link pages read `?token=` and post it to the API once.
 */
import {
  acceptInviteRequestSchema,
  forgotPasswordRequestSchema,
  resetPasswordRequestSchema,
} from '@adspherio/shared';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, MailCheck, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';

import { useCurrentUser } from '@/app/guards';
import { Button } from '@/components/ui/button';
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
import { AuthHeading } from '@/layouts/AuthLayout';
import { apiRequest, logoutRequest } from '@/lib/api/client';
import { applyFieldErrors, errorMessage } from '@/lib/api/errors';
import { ME_QUERY_KEY, useSessionStatus } from '@/lib/auth/session';
import { queryClient } from '@/lib/queryClient';

import { PasswordHint, PasswordInput } from './PasswordInput';

/** Posts `{ token }` to `path` once when the page opens (React StrictMode runs effects twice). */
function useRedeemToken<T>(path: string) {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const started = useRef(false);
  const mutation = useMutation({
    mutationFn: () => apiRequest<T>(path, { method: 'POST', auth: false, body: { token } }),
    meta: { silent: true },
  });
  useEffect(() => {
    if (started.current || !token) return;
    started.current = true;
    mutation.mutate();
  }, [token, mutation]);
  return { token, ...mutation };
}

function ResendButton({ email }: { email: string }) {
  const resend = useMutation({
    mutationFn: () =>
      apiRequest('/auth/resend-verification', { method: 'POST', auth: false, body: { email } }),
    onSuccess: () => toast.success('If the email needs verifying, a new link is on its way.'),
  });
  return (
    <Button
      variant="outline"
      className="w-full"
      disabled={!email || resend.isPending}
      onClick={() => resend.mutate()}
    >
      {resend.isPending ? 'Sending…' : 'Send the link again'}
    </Button>
  );
}

/** After signup: "check your inbox". */
export function CheckEmailPage() {
  const [params] = useSearchParams();
  const email = params.get('email') ?? '';
  return (
    <div className="space-y-5 text-center">
      <MailCheck className="mx-auto size-10 text-brand-blue" />
      <AuthHeading
        title="Check your inbox"
        description={
          <>
            We sent a verification link
            {email ? (
              <>
                {' '}
                to <strong className="text-foreground">{email}</strong>
              </>
            ) : null}
            . It expires in 24 hours.
          </>
        }
      />
      <ResendButton email={email} />
      <p className="text-sm text-muted-foreground">
        Already verified?{' '}
        <Link to="/login" className="text-brand-blue hover:underline">
          Log in
        </Link>
      </p>
    </div>
  );
}

/** Logged in, email not verified yet. */
export function VerifyEmailPendingPage() {
  const me = useCurrentUser();
  const navigate = useNavigate();
  return (
    <div className="space-y-5 text-center">
      <MailCheck className="mx-auto size-10 text-brand-blue" />
      <AuthHeading
        title="Verify your email"
        description={
          <>
            Open the link we sent to <strong className="text-foreground">{me.email}</strong> to
            continue.
          </>
        }
      />
      <ResendButton email={me.email} />
      <Button
        variant="ghost"
        className="w-full"
        onClick={() => void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY })}
      >
        I have verified it
      </Button>
      <Button variant="link" onClick={() => void logoutRequest().then(() => navigate('/login'))}>
        Log out
      </Button>
    </div>
  );
}

function Result({
  ok,
  title,
  text,
  action,
}: {
  ok: boolean;
  title: string;
  text: string;
  action: React.ReactNode;
}) {
  return (
    <div className="space-y-5 text-center">
      {ok ? (
        <CheckCircle2 className="mx-auto size-10 text-success" />
      ) : (
        <XCircle className="mx-auto size-10 text-error" />
      )}
      <AuthHeading title={title} description={text} />
      {action}
    </div>
  );
}

/** /verify-email?token=… */
export function VerifyEmailPage() {
  const redeem = useRedeemToken<{ email: string }>('/auth/verify-email');
  const status = useSessionStatus();
  useEffect(() => {
    if (redeem.isSuccess && status === 'authenticated')
      void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
  }, [redeem.isSuccess, status]);
  if (!redeem.token)
    return (
      <Result
        ok={false}
        title="Link not valid"
        text="This verification link is incomplete."
        action={
          <Button asChild className="w-full">
            <Link to="/login">Go to login</Link>
          </Button>
        }
      />
    );
  if (redeem.isPending || redeem.isIdle)
    return (
      <div className="py-10 text-center">
        <Spinner />
      </div>
    );
  if (redeem.isError)
    return (
      <Result
        ok={false}
        title="Link expired"
        text={errorMessage(redeem.error)}
        action={
          <Button asChild className="w-full">
            <Link to="/login">Log in to get a new link</Link>
          </Button>
        }
      />
    );
  return (
    <Result
      ok
      title="Email verified"
      text="Thanks! Next, tell us about your business."
      action={
        <Button asChild className="w-full">
          <Link to={status === 'authenticated' ? '/' : '/login'}>Continue</Link>
        </Button>
      }
    />
  );
}

/** /confirm-email?token=… (email change, AUTH-07). */
export function ConfirmEmailPage() {
  const redeem = useRedeemToken<{ email: string }>('/auth/confirm-email-change');
  useEffect(() => {
    if (redeem.isSuccess) void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
  }, [redeem.isSuccess]);
  if (redeem.isPending || redeem.isIdle)
    return (
      <div className="py-10 text-center">
        <Spinner />
      </div>
    );
  if (redeem.isError || !redeem.token)
    return (
      <Result
        ok={false}
        title="Link not valid"
        text={redeem.error ? errorMessage(redeem.error) : 'This link is incomplete.'}
        action={
          <Button asChild className="w-full">
            <Link to="/settings/profile">Back to settings</Link>
          </Button>
        }
      />
    );
  return (
    <Result
      ok
      title="Email changed"
      text={`You now log in with ${redeem.data.email}.`}
      action={
        <Button asChild className="w-full">
          <Link to="/">Continue</Link>
        </Button>
      }
    />
  );
}

/** /forgot-password (AUTH-03). */
export function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useZodForm(forgotPasswordRequestSchema, { defaultValues: { email: '' } });
  if (sentTo) {
    return (
      <Result
        ok
        title="Check your inbox"
        text={`If an account uses ${sentTo}, we sent a link to reset the password. It expires in 1 hour.`}
        action={
          <Button asChild variant="outline" className="w-full">
            <Link to="/login">Back to login</Link>
          </Button>
        }
      />
    );
  }
  return (
    <>
      <AuthHeading
        title="Forgot your password?"
        description="Enter your email and we will send you a reset link."
      />
      <Form
        form={form}
        warnOnLeave={false}
        onSubmit={async (values) => {
          await apiRequest('/auth/forgot-password', { method: 'POST', auth: false, body: values });
          setSentTo(values.email);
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
        <SubmitButton className="w-full" pendingLabel="Sending…">
          Send reset link
        </SubmitButton>
      </Form>
      <p className="mt-6 text-center text-sm">
        <Link to="/login" className="text-brand-blue hover:underline">
          Back to login
        </Link>
      </p>
    </>
  );
}

const resetFormSchema = resetPasswordRequestSchema
  .omit({ token: true })
  .extend({ confirm: z.string() })
  .refine((value) => value.password === value.confirm, {
    path: ['confirm'],
    message: 'The passwords do not match',
  });

/** /reset-password?token=… (AUTH-03). Logs out every device. */
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(resetFormSchema, { defaultValues: { password: '', confirm: '' } });
  const password = form.watch('password');
  if (done)
    return (
      <Result
        ok
        title="Password changed"
        text="You were logged out on every device. Log in with your new password."
        action={
          <Button asChild className="w-full">
            <Link to="/login">Log in</Link>
          </Button>
        }
      />
    );
  return (
    <>
      <AuthHeading title="Choose a new password" />
      {error ? (
        <Alert tone="error" className="mb-4">
          {error}{' '}
          <Link to="/forgot-password" className="underline">
            Ask for a new link
          </Link>
        </Alert>
      ) : null}
      <Form
        form={form}
        warnOnLeave={false}
        onSubmit={async (values) => {
          setError(null);
          try {
            await apiRequest('/auth/reset-password', {
              method: 'POST',
              auth: false,
              body: { token, password: values.password },
            });
            await logoutRequest().catch(() => undefined);
            setDone(true);
          } catch (failure) {
            if (!applyFieldErrors(failure, form.setError, ['password']))
              setError(errorMessage(failure));
          }
        }}
      >
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>New password</FormLabel>
              <FormControl>
                <PasswordInput {...field} autoComplete="new-password" autoFocus />
              </FormControl>
              <PasswordHint value={password} />
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="confirm"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Repeat the password</FormLabel>
              <FormControl>
                <PasswordInput {...field} autoComplete="new-password" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <SubmitButton className="w-full" disabled={!token}>
          Change password
        </SubmitButton>
      </Form>
    </>
  );
}

const inviteFormSchema = acceptInviteRequestSchema.omit({ token: true });

/** /accept-invite?token=… (AUTH-06): new admins set their name and password. */
export function AcceptInvitePage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useZodForm(inviteFormSchema, { defaultValues: { name: '', password: '' } });
  const password = form.watch('password');
  if (email)
    return (
      <Result
        ok
        title="Welcome to the team"
        text={`Log in as ${email}. You will set up two-factor login next.`}
        action={
          <Button asChild className="w-full">
            <Link to="/login">Log in</Link>
          </Button>
        }
      />
    );
  return (
    <>
      <AuthHeading
        title="Join the admin team"
        description="Set your name and password to accept the invitation."
      />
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
            const result = await apiRequest<{ email: string }>('/auth/accept-invite', {
              method: 'POST',
              auth: false,
              body: { token, ...values },
            });
            setEmail(result.email);
          } catch (failure) {
            if (!applyFieldErrors(failure, form.setError, ['name', 'password']))
              setError(errorMessage(failure));
          }
        }}
      >
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Your name</FormLabel>
              <FormControl>
                <Input {...field} autoComplete="name" autoFocus />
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
              <FormLabel>Password</FormLabel>
              <FormControl>
                <PasswordInput {...field} autoComplete="new-password" />
              </FormControl>
              <PasswordHint value={password} />
              <FormMessage />
            </FormItem>
          )}
        />
        <SubmitButton className="w-full" disabled={!token}>
          Accept invitation
        </SubmitButton>
      </Form>
    </>
  );
}
