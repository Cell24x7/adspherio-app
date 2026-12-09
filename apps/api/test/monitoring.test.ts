import type { Job } from 'bullmq';
import { Router } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '@/app';
import { pingHeartbeat } from '@/jobs/heartbeat';
import { processSystemJob } from '@/jobs/processors/system.processor';
import { NO_PERSONAL_DATA, scrubEvent } from '@/lib/sentry';

const TOKEN = 'test-metrics-token-0123456789';

function appWithTestRoutes(metricsToken = TOKEN) {
  return createApp({
    appEnv: 'test',
    metricsToken,
    configure: (app) => {
      app.get('/__test/users/:id', (_req, res) => {
        res.json({ ok: true });
      });
      const nested = Router();
      nested.get('/:orderId/items', (_req, res) => {
        res.json({ ok: true });
      });
      nested.get('/:orderId/boom', () => {
        throw new Error('boom');
      });
      app.use('/__test/orders', nested);
    },
  });
}

describe('GET /metrics', () => {
  const app = appWithTestRoutes();

  it('returns 401 without a token or with a wrong one', async () => {
    expect((await request(app).get('/metrics')).status).toBe(401);
    expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong')).status).toBe(
      401,
    );
    expect((await request(app).get('/metrics').set('Authorization', TOKEN)).status).toBe(401);
  });

  it('returns Prometheus metrics with the right token', async () => {
    const res = await request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    for (const name of [
      'http_request_duration_seconds',
      'http_requests_total',
      'queue_jobs_waiting',
      'queue_jobs_failed',
      'process_cpu_seconds_total', // default Node metrics
      'nodejs_eventloop_lag_seconds',
    ]) {
      expect(res.text).toContain(name);
    }
  });

  it('allows only localhost when no token is configured (local)', async () => {
    const res = await request(appWithTestRoutes('')).get('/metrics');
    expect(res.status).toBe(200);
  });

  it('labels requests with the route pattern, not the raw URL', async () => {
    await request(app).get('/__test/users/123');
    await request(app).get('/__test/orders/987/items');
    await request(app).get('/__test/orders/555/boom');
    await request(app).get('/no/such/path/42');
    const { text } = await request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`);
    expect(text).toMatch(
      /http_requests_total\{method="GET",route="\/__test\/users\/:id",status="200"\} 1/,
    );
    expect(text).toContain('route="/__test/orders/:orderId/items",status="200"');
    expect(text).toContain('route="/__test/orders/:orderId/boom",status="500"');
    expect(text).toContain('route="unmatched",status="404"');
    expect(text).not.toMatch(/route="[^"]*(123|987|555|42)/);
    expect(text).not.toContain('route="/metrics"');
  });
});

describe('Sentry scrubbing', () => {
  it('removes cookies, authorization headers, bodies and query strings', () => {
    const event = scrubEvent({
      request: {
        url: 'https://api.example.com/x',
        method: 'POST',
        cookies: { sid: 'secret' },
        data: { email: 'a@example.com', password: 'p' },
        query_string: 'token=abc',
        headers: {
          Cookie: 'sid=secret',
          authorization: 'Bearer abc',
          'content-type': 'application/json',
        },
      },
      user: { id: 'u1', email: 'a@example.com', ip_address: '1.2.3.4' },
    });
    expect(event.request).toEqual({
      url: 'https://api.example.com/x',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    expect(event.user).toEqual({ id: 'u1' });
  });

  it('collects no personal data', () => {
    expect(NO_PERSONAL_DATA).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      queues: false,
      stackFrameVariables: false,
    });
  });
});

describe('heartbeat ping', () => {
  it('GETs HEARTBEAT_URL with a timeout when it is set', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('ok')));
    await expect(pingHeartbeat('https://uptime.example.com/hb/x', fetchMock)).resolves.toBe('ok');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://uptime.example.com/hb/x',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) }),
    );
  });

  it('is skipped when HEARTBEAT_URL is not set', async () => {
    const fetchMock = vi.fn();
    await expect(pingHeartbeat(undefined, fetchMock)).resolves.toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws on network errors or bad statuses', async () => {
    await expect(
      pingHeartbeat('https://x.example.com', () => Promise.reject(new Error('offline'))),
    ).resolves.toBe('failed');
    await expect(
      pingHeartbeat('https://x.example.com', () =>
        Promise.resolve(new Response('', { status: 500 })),
      ),
    ).resolves.toBe('failed');
  });

  it('is called by the system.heartbeat job', async () => {
    const heartbeat = vi.fn(() => Promise.resolve('ok'));
    const job = { name: 'system.heartbeat', data: {}, id: '1' } as unknown as Job;
    await expect(processSystemJob(job, heartbeat)).resolves.toEqual({ ok: true });
    expect(heartbeat).toHaveBeenCalledOnce();
  });
});

describe('POST /api/v1/system/debug-error', () => {
  const path = '/api/v1/system/debug-error';

  it('is not mounted in production or tests', async () => {
    for (const appEnv of ['production', 'test'] as const) {
      const res = await request(createApp({ appEnv, metricsToken: TOKEN }))
        .post(path)
        .set('Authorization', `Bearer ${TOKEN}`);
      expect(res.status).toBe(404);
    }
  });

  it('in staging needs the METRICS_TOKEN bearer, then throws a 500', async () => {
    const staging = createApp({ appEnv: 'staging', metricsToken: TOKEN });
    expect((await request(staging).post(path)).status).toBe(401);
    const res = await request(staging).post(path).set('Authorization', `Bearer ${TOKEN}`);
    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong',
    });
    expect(res.body.error.requestId).toBeTruthy();
  });

  it('staging keeps the dev tools (echo, test job) off', async () => {
    const staging = createApp({ appEnv: 'staging', metricsToken: TOKEN });
    expect((await request(staging).post('/api/v1/system/echo').send({})).status).toBe(404);
    expect((await request(staging).post('/api/v1/system/jobs/test').send({})).status).toBe(404);
  });
});
