import { fileURLToPath } from 'node:url';

import { sentryVitePlugin } from '@sentry/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Cloudflare Pages sets CF_PAGES_COMMIT_SHA; use it as the release when VITE_GIT_SHA is not set.
process.env.VITE_GIT_SHA ??= process.env.CF_PAGES_COMMIT_SHA ?? '';

// Source maps are made ONLY when they can be uploaded to Sentry, and are deleted right after the
// upload, so they are never served publicly. Needs SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT.
const uploadSourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN);

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    ...(uploadSourceMaps
      ? [
          sentryVitePlugin({
            authToken: process.env.SENTRY_AUTH_TOKEN,
            org: process.env.SENTRY_ORG,
            project: process.env.SENTRY_PROJECT ?? 'adspherio-web',
            ...(process.env.VITE_GIT_SHA ? { release: { name: process.env.VITE_GIT_SHA } } : {}),
            sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
            telemetry: false,
          }),
        ]
      : []),
  ],
  build: {
    sourcemap: uploadSourceMaps ? 'hidden' : false,
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Same paths as the real API: /api/v1/* and the root health checks.
      '/api': { target: 'http://localhost:4000', changeOrigin: true },
      '/health': { target: 'http://localhost:4000', changeOrigin: true },
      '/ready': { target: 'http://localhost:4000', changeOrigin: true },
    },
  },
});
