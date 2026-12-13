/**
 * Sentry error reporting (project adspherio-api, used by the API and the worker).
 * Off when SENTRY_DSN is empty. Never sends personal data: no cookies, auth headers or bodies.
 * Imports only @sentry/node, so `instrument.ts` can load it before anything else.
 */
import * as Sentry from '@sentry/node';

const REMOVED_HEADERS = new Set(['cookie', 'set-cookie', 'authorization', 'proxy-authorization']);

type Scrubbable = Pick<Sentry.Event, 'request' | 'user'>;

/** Removes cookies, authorization headers, request bodies and query strings; keeps only the user id. */
export function scrubEvent<T extends Scrubbable>(event: T): T {
  const request = event.request;
  if (request) {
    delete request.cookies;
    delete request.data;
    delete request.query_string; // later: reset tokens and similar
    if (request.headers) {
      for (const name of Object.keys(request.headers)) {
        if (REMOVED_HEADERS.has(name.toLowerCase())) delete request.headers[name];
      }
    }
  }
  if (event.user) event.user = event.user.id === undefined ? {} : { id: event.user.id };
  return event;
}

/** What Sentry may collect: nothing that can hold personal data (emails, PAN, bank details). */
export const NO_PERSONAL_DATA = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { deny: [...REMOVED_HEADERS] }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  queues: false, // job data can hold emails
  stackFrameVariables: false, // local variables can hold anything
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
} satisfies NonNullable<Sentry.NodeOptions['dataCollection']>;

export interface SentryOptions {
  dsn: string | undefined;
  environment: string;
  release: string | undefined;
}

/** Starts Sentry once. Returns true when it is on. */
export function initSentry({ dsn, environment, release }: SentryOptions): boolean {
  if (Sentry.isInitialized()) return true;
  if (!dsn) return false;
  Sentry.init({
    dsn,
    environment,
    ...(release ? { release } : {}),
    // Sentry v11 replaced `sendDefaultPii: false` with `dataCollection`: collect no personal data.
    dataCollection: NO_PERSONAL_DATA,
    tracesSampleRate: 0.1,
    integrations: [
      // Our error handler decides what is a 5xx and reports it (see middleware/errorHandler.ts),
      // so 4xx such as validation errors never reach Sentry.
      Sentry.expressIntegration({ shouldHandleError: false }),
    ],
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
  });
  return true;
}

/** Tags every event of this process with `service=api` or `service=worker`. */
export function setSentryService(service: 'api' | 'worker'): void {
  Sentry.getGlobalScope().setTag('service', service);
}

/** Reports an unexpected (5xx) request error. No-op when Sentry is off. */
export function captureRequestError(error: unknown, requestId: string | undefined): void {
  Sentry.captureException(error, requestId ? { tags: { requestId } } : undefined);
}

/**
 * Reports an error that was handled (the caller answered anyway, as the ad server does), with
 * a short `where` tag. No-op when Sentry is off.
 */
export function captureHandledError(error: unknown, where: string, requestId?: string): void {
  Sentry.captureException(error, { tags: { where, ...(requestId ? { requestId } : {}) } });
}

/** Reports a job that failed for the last time. Tags only, never the job data (it can hold emails). */
export function captureJobFailure(
  error: unknown,
  job: { queueName: string; name: string; id?: string | undefined },
): void {
  Sentry.captureException(error, {
    tags: { queue: job.queueName, jobName: job.name, jobId: job.id ?? 'unknown' },
  });
}

/** Waits up to `timeoutMs` for queued events to be sent (call before exiting). */
export async function flushSentry(timeoutMs = 2_000): Promise<void> {
  if (Sentry.isInitialized()) await Sentry.flush(timeoutMs);
}
