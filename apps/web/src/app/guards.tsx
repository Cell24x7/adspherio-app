/**
 * Route guards (UI-02): login, account status and role. They decide where a user may be; the API
 * checks the same rules again on every request.
 */
import type { Me, Role } from '@adspherio/shared';
import { useEffect } from 'react';
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';

import { ErrorScreen } from '@/components/ErrorScreen';
import { PageSpinner } from '@/components/ui/feedback';
import {
  bootstrapSession,
  homePath,
  safeNextPath,
  statusPath,
  useMe,
  useSessionStatus,
} from '@/lib/auth/session';

/** The logged-in user, for pages inside `RequireSession` (which waits until /me is loaded). */
export function useCurrentUser(): Me {
  const me = useMe();
  if (!me.data) throw new Error('useCurrentUser() used outside RequireSession');
  return me.data;
}

/** Starts the session check once (refresh cookie → access token). */
export function SessionBoot() {
  useEffect(() => {
    void bootstrapSession();
  }, []);
  return <Outlet />;
}

/** Logged in, with /me loaded. Otherwise → /login?next=… */
export function RequireSession() {
  const status = useSessionStatus();
  const location = useLocation();
  const me = useMe();
  if (status === 'loading' || (status === 'authenticated' && me.isPending)) return <PageSpinner />;
  if (status === 'anonymous') {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (me.isError || !me.data) return <ErrorScreen />;
  return <Outlet />;
}

/**
 * Panel pages: the account must be active (and an admin must have 2FA), and the role must match.
 * Otherwise the user goes to their status page, or 403.
 */
export function RequireRole({ roles }: { roles: readonly Role[] }) {
  const me = useCurrentUser();
  const target = statusPath(me);
  if (target) return <Navigate to={target} replace />;
  if (!roles.includes(me.role)) return <Navigate to="/403" replace />;
  return <Outlet />;
}

/** Status pages (pending, rejected, onboarding…): only the page that matches the user's state. */
export function RequireStatus() {
  const me = useCurrentUser();
  const location = useLocation();
  const target = statusPath(me);
  if (target !== location.pathname) return <Navigate to={target ?? homePath(me)} replace />;
  return <Outlet />;
}

/** Login and signup pages: logged-in users go to their home (or to `?next=`). */
export function GuestOnly() {
  const status = useSessionStatus();
  const me = useMe();
  const [params] = useSearchParams();
  if (status === 'loading') return <PageSpinner />;
  if (status === 'authenticated') {
    if (me.isPending) return <PageSpinner />;
    if (me.data) {
      const next = safeNextPath(params.get('next'));
      return <Navigate to={statusPath(me.data) ?? next ?? homePath(me.data)} replace />;
    }
  }
  return <Outlet />;
}

/** `/` → the user's home, or the login page. */
export function RootRedirect() {
  const status = useSessionStatus();
  const me = useMe();
  if (status === 'loading' || (status === 'authenticated' && me.isPending)) return <PageSpinner />;
  if (status === 'authenticated' && me.data) return <Navigate to={homePath(me.data)} replace />;
  return <Navigate to="/login" replace />;
}
