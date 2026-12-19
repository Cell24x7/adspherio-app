/**
 * The ad server serves the built ad tag itself: /tag.js, the versioned /tag.<version>.js (TAG-01)
 * and the conversion script /conv.js (CNV-02). The API build copies them from
 * packages/ad-tag/dist into dist/tag (see tsup.config.ts), so a deploy ships them with the code
 * and nothing has to be uploaded to a CDN by hand. Locally they are read from packages/ad-tag/dist
 * (run `pnpm --filter @adspherio/ad-tag build` or `pnpm dev` first).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RequestHandler } from 'express';

/** Only these names are ever served: tag.js, tag.1.2.3.js, conv.js. */
export const TAG_FILE_PATH = /^\/((?:tag(?:\.\d+\.\d+\.\d+)?|conv)\.js)$/;

const here = dirname(fileURLToPath(import.meta.url));

const candidates = (name: string) => [
  // Built API: dist/server.js sits next to dist/tag/
  resolve(here, 'tag', name),
  // Built API run from another folder: apps/api/dist -> packages/ad-tag/dist
  resolve(here, '../../../packages/ad-tag/dist', name),
  // Source run (tsx) from apps/api or from the repo root
  resolve(process.cwd(), `../../packages/ad-tag/dist/${name}`),
  resolve(process.cwd(), `packages/ad-tag/dist/${name}`),
];

/**
 * Serves the tag files. `cache: true` (staging, production) keeps each file in memory after the
 * first read and lets browsers and proxies cache it: 5 minutes for tag.js and conv.js, so a new
 * deploy reaches every site quickly, and a year for the versioned file, which never changes.
 */
export function serveTagFiles({ cache }: { cache: boolean }): RequestHandler {
  const memory = new Map<string, Buffer | null>();
  const load = (name: string): Buffer | null => {
    if (cache && memory.has(name)) return memory.get(name) ?? null;
    const file = candidates(name).find((path) => existsSync(path));
    const body = file ? readFileSync(file) : null;
    if (cache) memory.set(name, body);
    return body;
  };

  return (req, res, next) => {
    const name = TAG_FILE_PATH.exec(req.path)?.[1];
    if (!name) {
      next();
      return;
    }
    const body = load(name);
    if (!body) {
      res
        .status(404)
        .type('text/plain')
        .send('Build the tag first: pnpm --filter @adspherio/ad-tag build');
      return;
    }
    const versioned = /^tag\.\d/.test(name);
    res.setHeader(
      'Cache-Control',
      !cache
        ? 'no-cache'
        : versioned
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=300',
    );
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.type('application/javascript').send(body);
  };
}
