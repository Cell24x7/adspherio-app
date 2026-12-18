import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';

import { defineConfig } from 'tsup';

/** The built ad tag (packages/ad-tag, built first by turbo), shipped in dist/tag for the ad server. */
const tagDist = new URL('../../packages/ad-tag/dist/', import.meta.url);
const tagFile = /^(?:tag(?:\.\d+\.\d+\.\d+)?|conv)\.js$/;

function copyTag(): Promise<void> {
  const files = existsSync(tagDist)
    ? readdirSync(tagDist).filter((name) => tagFile.test(name))
    : [];
  if (!files.includes('tag.js') || !files.includes('conv.js')) {
    throw new Error(
      'The ad tag is not built: run `pnpm --filter @adspherio/ad-tag build` (turbo builds it first).',
    );
  }
  mkdirSync('dist/tag', { recursive: true });
  for (const name of files) copyFileSync(new URL(name, tagDist), `dist/tag/${name}`);
  return Promise.resolve();
}

export default defineConfig({
  entry: [
    'src/server.ts',
    'src/worker.ts',
    'src/instrument.ts',
    'src/migrate.ts',
    'src/seed-admin.ts',
    'src/geo-import.ts',
    'src/geoip-download.ts',
    'src/fraud-update-ranges.ts',
    'src/serving-rebuild.ts',
  ],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  sourcemap: true,
  clean: true,
  noExternal: ['@adspherio/shared'],
  onSuccess: copyTag,
});
