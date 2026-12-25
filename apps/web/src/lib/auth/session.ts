/**
 * Login state of this tab (UI-02). `loading` until the first refresh answers, then `authenticated`
 * or `anonymous`. The user's details come from `useMe()` (TanStack Query, key ['me']).
 */
import type { AccessTokenResponse, Me, Role } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { apiRequest, refreshSession, tokenStore } from '@/lib/api/client';
import { queryClient } from '@/lib/queryClient';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

let status: SessionStatus = 'loading';
const listeners = new Set<() => void>();

function setStatus(next: SessionStatus): void {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener();
}

export const sessionStore = {
  getStatus: (): SessionStatus => status,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

let bootstrapped: Promise<void> | null = null;

/** Called once at start: uses the refresh cookie (if any) to restore the login. */
export function bootstrapSession(): Promise<void> {
  bootstrapped ??= refreshSession().then((ok) => setStatus(ok ? 'authenticated' : 'anonymous'));
  return bootstrapped;
}

/** After login (or 2FA, or a password change): store the token and load the user. */
export function signIn(token: AccessTokenResponse, me?: Me): void {
  tokenStore.set(token);
  if (me) queryClient.setQueryData(['me'], me);
  setStatus('authenticated');
}

/**
 * House ads: the super admin moves to the house account or back. Every cached query belonged to
 * the other account, so the cache is emptied before the new token is used.
 */
export function switchSession(token: AccessTokenResponse): void {
  queryClient.clear();
  tokenStore.set(token);
  setStatus('authenticated');
}

/** Session ended (logout, or the refresh failed): forget every cached query. */
tokenStore.onLogout(() => {
  queryClient.clear();
  setStatus('anonymous');
});

export function useSessionStatus(): SessionStatus {
  return useSyncExternalStore(
    sessionStore.subscribe,
    sessionStore.getStatus,
    sessionStore.getStatus,
  );
}

export const ME_QUERY_KEY = ['me'] as const;

export function useMe() {
  const sessionStatus = useSessionStatus();
  return useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: () => apiRequest<Me>('/me'),
    enabled: sessionStatus === 'authenticated',
    staleTime: 60_000,
  });
}

/** Where a user must go because of their account state, or null when they may use the panel. */
export function statusPath(me: Me): string | null {
  if (me.twoFactorSetupRequired) return '/setup-2fa';
  switch (me.status) {
    case 'pending_email':
      return '/verify-email-pending';
    case 'pending_profile':
      return '/onboarding';
    case 'pending_approval':
      return '/pending';
    case 'rejected':
      return '/rejected';
    case 'suspended':
      return '/suspended';
    default:
      return null;
  }
}

export const ROLE_HOME: Record<Role, string> = {
  admin: '/admin',
  advertiser: '/advertiser',
  publisher: '/publisher',
};

/** The page a user lands on after login. */
export function homePath(me: Me): string {
  return statusPath(me) ?? ROLE_HOME[me.role];
}

/** Only same-site paths are accepted as `?next=` targets (no open redirects). */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\'))
    return null;
  return next;
}

/** Tests only: back to "not checked yet", with an empty cache and no token. */
export function resetSessionForTests(): void {
  bootstrapped = null;
  tokenStore.clear();
  queryClient.clear();
  status = 'loading';
  for (const listener of listeners) listener();
}
