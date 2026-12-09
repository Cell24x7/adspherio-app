import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '@/app';
import { basicAuth, safeEqual } from '@/modules/admin/basicAuth';

const board = { queues: [], user: 'admin', password: 'correct-horse' };
const auth = (user: string, password: string) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

describe('safeEqual', () => {
  it('compares strings of any length', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', 'x')).toBe(false);
  });
});

describe('basicAuth', () => {
  it('is a request handler', () => {
    expect(typeof basicAuth('u', 'p', 'realm')).toBe('function');
  });
});

describe('Bull Board at /admin/queues', () => {
  const app = createApp({ appEnv: 'local', bullBoard: board });

  it('asks for basic auth without credentials', async () => {
    const res = await request(app).get('/admin/queues');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Basic realm=/);
  });

  it('rejects a wrong password and a wrong user', async () => {
    expect(
      (await request(app).get('/admin/queues').set('Authorization', auth('admin', 'nope'))).status,
    ).toBe(401);
    expect(
      (await request(app).get('/admin/queues').set('Authorization', auth('root', 'correct-horse')))
        .status,
    ).toBe(401);
  });

  it('serves the dashboard with the right credentials', async () => {
    const res = await request(app)
      .get('/admin/queues')
      .set('Authorization', auth('admin', 'correct-horse'));
    expect(res.status).toBe(200);
    expect(res.text).toContain('<html');
  });

  it('is never mounted in production, even when asked', async () => {
    const production = createApp({ appEnv: 'production', bullBoard: board });
    const res = await request(production)
      .get('/admin/queues')
      .set('Authorization', auth('admin', 'correct-horse'));
    expect(res.status).toBe(404);
  });

  it('is off by default in tests', async () => {
    const res = await request(createApp({ appEnv: 'test' })).get('/admin/queues');
    expect(res.status).toBe(404);
  });
});
