/**
 * Pages for accounts that cannot use the panel yet (UI-03, ACC-03): 2FA setup (admins),
 * onboarding (profile), pending approval, rejected (with "edit and resubmit") and suspended.
 */
import { ACCOUNT_REJECTION_REASON_LABELS } from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Clock, LogOut, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { useCurrentUser } from '@/app/guards';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Stepper } from '@/components/ui/stepper';
import { usePublicConfig } from '@/lib/publicConfig';
import { ProfileEditor, useProfile } from '@/features/ProfileForm';
import { TwoFactorSetup } from '@/features/TwoFactorSetup';
import { AuthHeading } from '@/layouts/AuthLayout';
import { apiRequest, logoutRequest } from '@/lib/api/client';
import { ME_QUERY_KEY } from '@/lib/auth/session';
import { formatDateTime } from '@/lib/format';

function LogoutLink() {
  const navigate = useNavigate();
  return (
    <Button
      variant="link"
      className="mt-2 w-full text-muted-foreground"
      onClick={() => void logoutRequest().then(() => navigate('/login'))}
    >
      <LogOut /> Log out
    </Button>
  );
}

function SupportLine() {
  const { supportEmail, supportPhone } = usePublicConfig();
  return (
    <p className="text-center text-xs text-muted-foreground">
      Questions? Write to{' '}
      <a href={`mailto:${supportEmail}`} className="text-brand-blue hover:underline">
        {supportEmail}
      </a>{' '}
      or call {supportPhone}.
    </p>
  );
}

/** Forced for admins without 2FA (AUTH-04). */
export function SetupTwoFactorPage() {
  const client = useQueryClient();
  return (
    <div className="space-y-4">
      <ShieldCheck className="mx-auto size-10 text-brand-blue" />
      <AuthHeading
        title="Set up two-factor login"
        description="Admin accounts must use an authenticator app. This takes a minute."
      />
      <TwoFactorSetup onDone={() => void client.invalidateQueries({ queryKey: ME_QUERY_KEY })} />
      <LogoutLink />
    </div>
  );
}

const ONBOARDING_STEPS = [
  { key: 'account', label: 'Account' },
  { key: 'profile', label: 'Profile' },
  { key: 'review', label: 'Review' },
] as const;

async function submitForApproval(
  role: 'advertiser' | 'publisher',
  client: ReturnType<typeof useQueryClient>,
) {
  await apiRequest(`/${role}/profile/submit`, { method: 'POST' });
  await client.invalidateQueries({ queryKey: ME_QUERY_KEY });
}

/** pending_profile: fill in the profile and submit it (ACC-01, ACC-02). */
export function OnboardingPage() {
  const me = useCurrentUser();
  const client = useQueryClient();
  const role = me.role === 'publisher' ? 'publisher' : 'advertiser';
  return (
    <div className="space-y-6">
      <Stepper steps={ONBOARDING_STEPS} current={1} />
      <AuthHeading
        title={role === 'advertiser' ? 'Tell us about your business' : 'Tell us about yourself'}
        description="We review every account before it goes live. It usually takes 1 working day."
      />
      <ProfileEditor
        role={role}
        submitLabel="Submit for approval"
        afterSave={() => submitForApproval(role, client)}
      />
      <LogoutLink />
    </div>
  );
}

/** pending_approval: what is under review and how long it takes (ACC-03). */
export function PendingPage() {
  const me = useCurrentUser();
  const role = me.role === 'publisher' ? 'publisher' : 'advertiser';
  const profile = useProfile(role);
  const data = profile.data;
  const name = data ? ('businessName' in data ? data.businessName : data.displayName) : null;
  return (
    <div className="space-y-5 text-center">
      <Stepper steps={ONBOARDING_STEPS} current={2} />
      <Clock className="mx-auto size-10 text-warning" />
      <AuthHeading
        title="Your account is being reviewed"
        description="We check every new account to keep Adspherio safe. This usually takes 1 working day, and we will email you when it is done."
      />
      <div className="rounded-control border bg-page p-4 text-left text-sm">
        <p className="mb-2 font-semibold text-brand-navy">Under review</p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">Account</dt>
          <dd className="break-all">{me.email}</dd>
          <dt className="text-muted-foreground">Type</dt>
          <dd className="capitalize">{me.role}</dd>
          {name ? (
            <>
              <dt className="text-muted-foreground">Name</dt>
              <dd>{name}</dd>
            </>
          ) : null}
          {data?.submittedAt ? (
            <>
              <dt className="text-muted-foreground">Sent</dt>
              <dd>{formatDateTime(data.submittedAt)}</dd>
            </>
          ) : null}
        </dl>
      </div>
      <SupportLine />
      <LogoutLink />
    </div>
  );
}

/** rejected: the reason, and "edit and resubmit" (ACC-01, ACC-03). */
export function RejectedPage() {
  const me = useCurrentUser();
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const role = me.role === 'publisher' ? 'publisher' : 'advertiser';
  const reason = me.rejection
    ? ACCOUNT_REJECTION_REASON_LABELS[me.rejection.reason]
    : 'Some details need changes';
  return (
    <div className="space-y-5">
      <XCircle className="mx-auto size-10 text-error" />
      <AuthHeading
        title="Your account needs changes"
        description="Fix the details below and send them again."
      />
      <Alert tone="error" title={reason}>
        {me.rejection?.note ?? 'Please check your details and resubmit.'}
      </Alert>
      {editing ? (
        <ProfileEditor
          role={role}
          submitLabel="Resubmit for approval"
          afterSave={() => submitForApproval(role, client)}
        />
      ) : (
        <Button className="w-full" onClick={() => setEditing(true)}>
          Edit and resubmit
        </Button>
      )}
      <SupportLine />
      <LogoutLink />
    </div>
  );
}

/** suspended: the reason and how to get help. */
export function SuspendedPage() {
  const me = useCurrentUser();
  return (
    <div className="space-y-5 text-center">
      <ShieldAlert className="mx-auto size-10 text-error" />
      <AuthHeading
        title="Your account is suspended"
        description="While it is suspended, campaigns do not run and ads are not shown on your sites."
      />
      {me.suspension ? (
        <Alert tone="error" title="Reason" className="text-left">
          {me.suspension.reason}
          <span className="mt-1 block text-xs text-muted-foreground">
            Since {formatDateTime(me.suspension.at)}
          </span>
        </Alert>
      ) : null}
      <SupportLine />
      <LogoutLink />
    </div>
  );
}
