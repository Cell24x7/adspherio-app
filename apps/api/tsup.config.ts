import { defineConfig } from 'tsup';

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
});
