import pino, { type Logger } from 'pino';

import { env } from '@/config/env';

/** Paths that must never appear in logs. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.secret',
  '*.pan',
  '*.accountNumber',
];

/** The request fields pino-http logs (the pino-std-serializers shape). */
export interface LoggedRequest {
  url?: string;
  query?: unknown;
  headers?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * pino-http request serializer (security review M3): for paths under one of `queryFreePrefixes`
 * (the ad server) the query string and the Referer header are dropped, because they carry click
 * ids, serve tokens and shops' order ids (`/ad/v1/conv.gif?o=…`). A body, should one ever be
 * attached, is dropped too: ad requests carry the page's title, description and keywords, which
 * are never logged (plan 14 I6). Other requests are logged as they are.
 */
export function requestLogSerializer(
  queryFreePrefixes: readonly string[],
): (req: LoggedRequest) => LoggedRequest {
  return (req) => {
    const url = typeof req.url === 'string' ? req.url : '';
    const path = url.split('?', 1)[0] ?? '';
    const covered = queryFreePrefixes.some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    );
    if (!covered) return req;
    const { query: _query, body: _body, headers, ...rest } = req;
    const { referer: _referer, ...otherHeaders } = headers ?? {};
    return { ...rest, url: path, headers: otherHeaders };
  };
}

/** Creates a logger for a service ('api' or 'worker'). Pretty output only when running locally. */
export function createLogger(service: 'api' | 'worker'): Logger {
  // pino-pretty is a dev dependency: never used by a production build (e.g. the Docker image).
  const pretty = env.APP_ENV === 'local' && env.NODE_ENV !== 'production';
  return pino({
    level: env.LOG_LEVEL,
    base: { service, env: env.APP_ENV },
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
          },
        }
      : {}),
  });
}

/**
 * The process-wide logger. It is a live binding: the worker calls `useLoggerFor('worker')`
 * first thing, so every module that imports `logger` logs with the right `service`.
 */
export let logger: Logger = createLogger('api');

/** Switches the process-wide logger to another service name (call once, at process start). */
export function useLoggerFor(service: 'api' | 'worker'): Logger {
  logger = createLogger(service);
  return logger;
}
