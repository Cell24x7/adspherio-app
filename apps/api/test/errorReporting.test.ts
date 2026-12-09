import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createApp } from '@/app';
import type * as SentryLib from '@/lib/sentry';
import { captureRequestError } from '@/lib/sentry';

vi.mock('@/lib/sentry', async (importOriginal) => ({
  ...(await importOriginal<typeof SentryLib>()),
  captureRequestError: vi.fn(),
}));

const app = createApp({
  appEnv: 'test',
  configure: (instance) => {
    instance.get('/__test/crash', () => {
      throw new Error('unexpected');
    });
    instance.get('/__test/invalid', () => {
      z.object({ a: z.string() }).parse({});
    });
  },
});

beforeEach(() => vi.mocked(captureRequestError).mockClear());

describe('Sentry reporting from the error handler', () => {
  it('reports 5xx errors with the request id', async () => {
    const res = await request(app).get('/__test/crash');
    expect(res.status).toBe(500);
    expect(captureRequestError).toHaveBeenCalledOnce();
    expect(vi.mocked(captureRequestError).mock.calls[0]?.[1]).toBe(res.body.error.requestId);
  });

  it('does not report 4xx errors (validation, not found)', async () => {
    expect((await request(app).get('/__test/invalid')).status).toBe(400);
    expect((await request(app).get('/nope')).status).toBe(404);
    expect(captureRequestError).not.toHaveBeenCalled();
  });
});
