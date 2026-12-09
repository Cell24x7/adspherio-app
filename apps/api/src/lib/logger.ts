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
