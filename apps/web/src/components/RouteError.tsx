import { useMemo } from 'react';
import { useRouteError } from 'react-router';

import { reportError } from '@/lib/sentry';

import { ErrorScreen } from './ErrorScreen';

/** Router error element: reports the error that broke a route and shows the error screen. */
export function RouteError() {
  const error = useRouteError();
  // Once per error (Sentry's dedupe drops StrictMode's second render).
  const eventId = useMemo(() => reportError(error), [error]);
  return <ErrorScreen eventId={eventId} />;
}
