import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

import { defineConfig } from 'vitest/config';

const testEnv = parseEnv(readFileSync(new URL('./.env.test', import.meta.url), 'utf8'));

/**
 * Test files run in parallel. The ad server tests empty their Redis database between tests, so
 * each of them gets a database of its own (db 2 to 11); the other files use db 1.
 */
const redisDb = (db: number) =>
  `${(testEnv.REDIS_URL ?? 'redis://localhost:6379').replace(/\/\d*$/, '')}/${String(db)}`;
const OWN_REDIS = {
  'test/serving.test.ts': 2,
  'test/tracking.test.ts': 3,
  'test/reports.test.ts': 4,
  'test/moneyout.test.ts': 5,
  'test/experiments.test.ts': 6,
  'test/interests.test.ts': 7,
  'test/native.test.ts': 8,
  'test/vast.test.ts': 9,
  'test/appServing.test.ts': 10,
  'test/ai.test.ts': 11,
} as const;

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'api',
          include: ['test/**/*.test.ts'],
          exclude: Object.keys(OWN_REDIS),
          env: testEnv,
        },
      },
      ...Object.entries(OWN_REDIS).map(([file, db]) => ({
        extends: true,
        test: {
          name: file.replace(/^test\/|\.test\.ts$/g, ''),
          include: [file],
          env: { ...testEnv, REDIS_URL: redisDb(db) },
        },
      })),
    ],
  },
});
