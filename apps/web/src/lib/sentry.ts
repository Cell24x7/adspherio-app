/**
 * Browser error reporting. The Sentry SDK is loaded on its own after start-up, and only when
 * VITE_SENTRY_DSN is set, so it is not in the main bundle. Errors from before it is ready are
 * kept and sent once it loads.
 */
import type * as SentrySdk from '@sentry/react';
import type { ErrorEvent as SentryEvent } from '@sentry/react';

import type { WebEnv } from '@/config/env';

type Scrubbable = Pick<SentryEvent, 'request' | 'user'>;
type SentryModule = typeof SentrySdk;

/** Removes cookies, bodies and query strings; keeps only the user id. */
export function scrubEvent<T extends Scrubbable>(event: T): T {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
  }
  if (event.user) event.user = event.user.id === undefined ? {} : { id: event.user.id };
  return event;
}

let sdk: SentryModule | null = null;
let waiting: unknown[] | null = null;

const keepEarlyError = (event: globalThis.ErrorEvent) =>
  waiting?.push(event.error ?? event.message);
const keepEarlyRejection = (event: PromiseRejectionEvent) => waiting?.push(event.reason);

/** Starts browser error reporting when VITE_SENTRY_DSN is set. Returns true when on. */
export function initWebSentry(env: WebEnv): boolean {
  const dsn = env.VITE_SENTRY_DSN;
  if (!dsn) return false;
  waiting = [];
  window.addEventListener('error', keepEarlyError);
  window.addEventListener('unhandledrejection', keepEarlyRejection);
  void import('@sentry/react')
    .then((Sentry) => {
      Sentry.init({
        dsn,
        environment: env.VITE_APP_ENV,
        ...(env.VITE_GIT_SHA ? { release: env.VITE_GIT_SHA } : {}),
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpBodies: [],
          urlQueryParams: false,
          stackFrameVariables: false,
        },
        integrations: [Sentry.browserTracingIntegration()],
        tracesSampleRate: 0.1,
        // Trace headers only to our own API.
        tracePropagationTargets: env.VITE_API_URL ? [env.VITE_API_URL] : [/^\//],
        beforeSend: (event) => scrubEvent(event),
      });
      Sentry.setTag('service', 'web');
      sdk = Sentry;
      for (const error of waiting ?? []) Sentry.captureException(error);
    })
    .catch(() => {
      // Reporting is best effort: a blocked or failed download must not break the app.
    })
    .finally(() => {
      waiting = null;
      window.removeEventListener('error', keepEarlyError);
      window.removeEventListener('unhandledrejection', keepEarlyRejection);
    });
  return true;
}

/**
 * Reports an error. Returns Sentry's event id when the SDK is ready; before that the error is
 * kept and sent when it loads (no id yet).
 */
export function reportError(error: unknown): string | undefined {
  if (sdk) return sdk.captureException(error);
  waiting?.push(error);
  return undefined;
}
