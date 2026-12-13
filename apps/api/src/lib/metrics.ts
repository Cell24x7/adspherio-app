/**
 * Prometheus metrics (scraped by Grafana Cloud from GET /metrics with the METRICS_TOKEN bearer).
 * The ad server latency metric is added here in SRV-01.
 */
import type { Queue } from 'bullmq';
import type { Request, RequestHandler } from 'express';
import client from 'prom-client';

import { logger } from '@/lib/logger';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

const labelNames = ['method', 'route', 'status'] as const;

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds, by route pattern and status',
  labelNames,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'HTTP requests, by route pattern and status',
  labelNames,
  registers: [registry],
});

/**
 * VAST error pings from publishers' players (VST-01, plan 14 V13), by IAB error code. Codes the
 * IAB does not define are counted as `other`, so the label values stay few.
 */
export const vastErrorsTotal = new client.Counter({
  name: 'vast_errors_total',
  help: 'VAST error pings from players, by IAB error code',
  labelNames: ['code'] as const,
  registers: [registry],
});

/**
 * Empty VAST answers by reason (plan 14 review L5: the reason is no longer sent to callers). The
 * reasons are a fixed list in the code, so the label values stay few.
 */
export const vastEmptyTotal = new client.Counter({
  name: 'vast_empty_total',
  help: 'Empty VAST answers, by reason',
  labelNames: ['reason'] as const,
  registers: [registry],
});

/** `/ad/v1/vast` requests that failed with an error and got an empty VAST (plan 14 review L6). */
export const vastRequestFailuresTotal = new client.Counter({
  name: 'vast_request_failures_total',
  help: 'VAST requests answered with an empty VAST because of an error',
  registers: [registry],
});

/**
 * SDK calls by platform, endpoint and reason (plan 15 R22): `filled`/`ok`, or why not. The
 * reasons are a fixed list in the code, so the label values stay few.
 */
export const appRequestsTotal = new client.Counter({
  name: 'app_requests_total',
  help: 'SDK init and ad requests, by platform, endpoint and reason',
  labelNames: ['platform', 'endpoint', 'reason'] as const,
  registers: [registry],
});

/** SDK event batches dropped before queueing (plan 15 R14): bad signature, limits, errors. */
export const appEventsDroppedTotal = new client.Counter({
  name: 'app_events_dropped_total',
  help: 'SDK event batches dropped before queueing, by reason',
  labelNames: ['reason'] as const,
  registers: [registry],
});

export const queueJobsWaiting = new client.Gauge({
  name: 'queue_jobs_waiting',
  help: 'Jobs waiting in each queue',
  labelNames: ['queue'] as const,
  registers: [registry],
});

export const queueJobsFailed = new client.Gauge({
  name: 'queue_jobs_failed',
  help: 'Failed jobs kept in each queue',
  labelNames: ['queue'] as const,
  registers: [registry],
});

/**
 * Records the matched route PATTERN (e.g. `/api/v1/users/:id`), never the raw URL, so the number of
 * label values stays small. Express resets `req.baseUrl` while an error bubbles up, so the full
 * pattern is captured at the moment the router sets `req.route`. No match = `unmatched`.
 */
export function trackRoute(req: Request): () => string {
  let baseUrl = req.baseUrl;
  let route: unknown;
  let pattern: string | undefined;
  Object.defineProperty(req, 'baseUrl', {
    configurable: true,
    enumerable: true,
    get: () => baseUrl,
    set: (value: string) => {
      baseUrl = value;
    },
  });
  Object.defineProperty(req, 'route', {
    configurable: true,
    enumerable: true,
    get: () => route,
    set: (value: unknown) => {
      route = value;
      const path =
        typeof value === 'object' && value !== null
          ? (value as { path?: unknown }).path
          : undefined;
      if (typeof path === 'string') pattern = `${baseUrl}${path}` || '/';
    },
  });
  return () => pattern ?? 'unmatched';
}

const NOT_MEASURED = new Set(['/metrics']);

/** Records duration and count of every request when the response finishes. */
export const metricsMiddleware: RequestHandler = (req, res, next) => {
  if (NOT_MEASURED.has(req.path)) {
    next();
    return;
  }
  const end = httpRequestDuration.startTimer();
  const routeLabel = trackRoute(req);
  res.once('finish', () => {
    const labels = { method: req.method, route: routeLabel(), status: String(res.statusCode) };
    end(labels);
    httpRequestsTotal.inc(labels);
  });
  next();
};

/** Serves every metric in the Prometheus text format. */
export const metricsHandler: RequestHandler = async (_req, res) => {
  res.set('Content-Type', registry.contentType);
  res.set('Cache-Control', 'no-store');
  res.send(await registry.metrics());
};

/** Reads waiting and failed counts of every queue into the gauges. */
export async function refreshQueueMetrics(queues: readonly Queue[]): Promise<void> {
  await Promise.all(
    queues.map(async (queue) => {
      const counts = await queue.getJobCounts('waiting', 'failed');
      queueJobsWaiting.set({ queue: queue.name }, counts.waiting ?? 0);
      queueJobsFailed.set({ queue: queue.name }, counts.failed ?? 0);
    }),
  );
}

/** Refreshes the queue gauges now and every `intervalMs` (30 s). Returns a stop function. */
export function startQueueMetrics(queues: readonly Queue[], intervalMs = 30_000): () => void {
  const refresh = () =>
    refreshQueueMetrics(queues).catch((error: unknown) =>
      logger.warn({ err: error }, 'could not refresh queue metrics'),
    );
  void refresh();
  const timer = setInterval(() => void refresh(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
