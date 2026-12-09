import { copyFileSync, readFileSync } from 'node:fs';

import { defineConfig } from 'tsup';

const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as {
  version: string;
};

/** Builds dist/tag.js and a versioned copy dist/tag.<version>.js (TAG-01). */
export default defineConfig({
  entry: { tag: 'src/index.ts' },
  format: ['iife'],
  target: 'es2017',
  platform: 'browser',
  minify: true,
  clean: true,
  sourcemap: false,
  define: { __TAG_VERSION__: JSON.stringify(version) },
  outExtension: () => ({ js: '.js' }),
  onSuccess: () => {
    copyFileSync('dist/tag.js', `dist/tag.${version}.js`);
    return Promise.resolve();
  },
});
