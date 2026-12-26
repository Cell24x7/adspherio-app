import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '@/app';
import { connectDb, disconnectDb } from '@/lib/db';

let mongo: MongoMemoryReplSet;

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDb(mongo.getUri(), 1);
}, 60_000);

afterAll(async () => {
  await disconnectDb();
  await mongo.stop();
});

const app = createApp({
  appEnv: 'test',
  corsOrigins: ['http://localhost:5173'],
  configure: (instance) => {
    instance.get('/__test/throw', () => {
      throw new Error('secret internal detail');
    });
  },
});

const productionApp = createApp({
  appEnv: 'production',
  corsOrigins: ['http://localhost:5173'],
  configure: (instance) => {
    instance.get('/__test/throw', () => {
      throw new Error('secret internal detail');
    });
  },
});

describe('health', () => {
  it('GET /health → 200', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('GET /ready → 200 when mongo is up', async () => {
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, checks: { mongo: 'up' } });
  });
});

describe('errors and validation', () => {
  it('unknown route → 404 standard shape with requestId', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('echo with a bad email → 400 with field details', async () => {
    const res = await request(app)
      .post('/api/v1/system/echo')
      .send({ name: 'Lalit', email: 'bad' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].path).toBe('email');
  });

  it('echo with an unknown key → 400 (strict)', async () => {
    const res = await request(app)
      .post('/api/v1/system/echo')
      .send({ name: 'Lalit', email: 'a@b.com', role: 'admin' });
    expect(res.status).toBe(400);
  });

  it('echo valid → 200 success envelope', async () => {
    const res = await request(app)
      .post('/api/v1/system/echo')
      .send({ name: 'Lalit', email: 'A@B.com' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { name: 'Lalit', email: 'a@b.com' } });
  });

  it('malformed JSON → 400', async () => {
    const res = await request(app)
      .post('/api/v1/system/echo')
      .set('content-type', 'application/json')
      .send('{"name":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('body over 100 KB → 413', async () => {
    const res = await request(app)
      .post('/api/v1/system/echo')
      .send({ name: 'x'.repeat(110 * 1024), email: 'a@b.com' });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('unexpected error → 500 with details locally', async () => {
    const res = await request(app).get('/__test/throw');
    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe('secret internal detail');
  });

  it('unexpected error → 500 with a generic message in production', async () => {
    const res = await request(productionApp).get('/__test/throw');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(res.body.error.message).toBe('Something went wrong');
  });
});

describe('request id', () => {
  it('echoes a valid incoming X-Request-Id', async () => {
    const id = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';
    const res = await request(app).get('/health').set('X-Request-Id', id);
    expect(res.headers['x-request-id']).toBe(id);
  });

  it('replaces an invalid X-Request-Id', async () => {
    const res = await request(app).get('/health').set('X-Request-Id', 'not-a-uuid<script>');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('cors', () => {
  it('allowed origin gets CORS headers', async () => {
    const res = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('other origin gets no CORS headers', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('production routing', () => {
  it('does not mount the system module in production', async () => {
    const res = await request(productionApp)
      .post('/api/v1/system/echo')
      .send({ name: 'Lalit', email: 'a@b.com' });
    expect(res.status).toBe(404);
  });
});

describe('ready when mongo is down', () => {
  it('GET /ready → 503 with the failing check', async () => {
    await disconnectDb();
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.body.error.details).toEqual([{ path: 'mongo', message: 'down' }]);
    await connectDb(mongo.getUri(), 1);
  });
});

describe('ad tag files (served by the ad server, no CDN upload)', () => {
  it('serves tag.js in production with a short cache and cross-origin headers', async () => {
    const res = await request(productionApp).get('/tag.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.text.length).toBeGreaterThan(1000);
  });

  it('serves the versioned tag for a year and conv.js for 5 minutes', async () => {
    const versioned = await request(productionApp).get('/tag.1.1.0.js');
    expect(versioned.status).toBe(200);
    expect(versioned.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const conv = await request(productionApp).get('/conv.js');
    expect(conv.status).toBe(200);
    expect(conv.headers['cache-control']).toBe('public, max-age=300');
  });

  it('does not cache locally, and serves nothing else', async () => {
    expect((await request(app).get('/tag.js')).headers['cache-control']).toBe('no-cache');
    for (const path of ['/tag.9.9.9.js', '/other.js', '/tag.js.map', '/..%2Fpackage.json']) {
      const res = await request(productionApp).get(path);
      expect(res.status, path).toBe(404);
    }
  });

  it('is not served by an API-only service', async () => {
    const apiOnly = createApp({ appEnv: 'production', role: 'app', corsOrigins: [] });
    expect((await request(apiOnly).get('/tag.js')).status).toBe(404);
  });
});
