/**
 * Local development only (plan 07 G1): the API serves the built ad tag at /tag.js, so
 * AD_TAG_URL=http://localhost:4000/tag.js works without a CDN. Staging and production serve the
 * tag from the CDN. Run `pnpm --filter @adspherio/ad-tag build` (or `pnpm dev`) first.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { RequestHandler } from 'express';

const CANDIDATES = [
  resolve(process.cwd(), 'packages/ad-tag/dist/tag.js'),
  resolve(process.cwd(), '../../packages/ad-tag/dist/tag.js'),
];

export const serveLocalTag: RequestHandler = (_req, res) => {
  const file = CANDIDATES.find((path) => existsSync(path));
  if (!file) {
    res
      .status(404)
      .type('text/plain')
      .send('Build the tag first: pnpm --filter @adspherio/ad-tag build');
    return;
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.type('application/javascript').send(readFileSync(file));
};
