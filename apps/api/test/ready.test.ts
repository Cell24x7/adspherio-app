import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '@/app';
import { env } from '@/config/env';
import { connectDb, disconnectDb } from '@/lib/db';
import { createRedis, pingRedis } from '@/lib/redis';
import { registerReadinessCheck } from '@/modules/health/health.service';

import { isReachable, waitFor, warnSkipped } from './helpers/services';

let mongo: MongoMemoryReplSet;
const redisUp = await isReachable(env.REDIS_URL, 6379);
if (!redisUp) warnSkipped('Redis', env.REDIS_URL);
let target = createRedis('app', 'redis://127.0.0.1:1'); // nothing listens here

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDb(mongo.getUri(), 1);
  registerReadinessCheck('redis', () => pingRedis(target));
}, 60_000);

afterAll(async () => {
  target.disconnect();
  await disconnectDb();
  await mongo.stop();
});

const app = createApp({ appEnv: 'test' });

describe('/ready with redis', () => {
  it('returns 503 when redis is down', async () => {
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.body.error.details).toEqual([expect.objectContaining({ path: 'redis' })]);
  });

  it.skipIf(!redisUp)('returns 200 when mongo and redis are up', async () => {
    target.disconnect();
    target = createRedis('app');
    await waitFor(async () => ((await pingRedis(target)) ? true : undefined));
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain('"redis":"up"');
  });
});
