/** SEC-03: the Cloudflare Pages headers carry a strict CSP, HSTS and a Permissions-Policy. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const file = readFileSync(join(import.meta.dirname, '../public/_headers'), 'utf8');

function headersFor(path: string): Map<string, string> {
  const lines = file.split('\n');
  const start = lines.indexOf(path);
  const out = new Map<string, string>();
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('  ')) break;
    const at = line.indexOf(':');
    out.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return out;
}

const all = headersFor('/*');
const csp = new Map(
  (all.get('Content-Security-Policy') ?? '').split(';').map((part) => {
    const [name = '', ...values] = part.trim().split(/\s+/);
    return [name, values] as const;
  }),
);

describe('web security headers', () => {
  it('sends HSTS, a Permissions-Policy and the old protections', () => {
    expect(all.get('Strict-Transport-Security')).toMatch(/max-age=31536000/);
    expect(all.get('Permissions-Policy')).toContain('camera=()');
    expect(all.get('X-Frame-Options')).toBe('DENY');
    expect(all.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('allows no inline or eval script and no framing', () => {
    expect(csp.get('script-src')).toEqual(["'self'", 'https://checkout.razorpay.com']);
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
    expect(csp.get('base-uri')).toEqual(["'self'"]);
  });

  it('lets in what the app needs: API, uploads, Razorpay, map, Sentry', () => {
    const connect = csp.get('connect-src') ?? [];
    expect(connect).toEqual(
      expect.arrayContaining([
        'https://*.adspherio.com',
        'https://*.r2.cloudflarestorage.com',
        'https://nominatim.openstreetmap.org',
        'https://*.ingest.sentry.io',
      ]),
    );
    expect(csp.get('frame-src')).toContain('https://api.razorpay.com');
    expect(csp.get('img-src')).toContain('https://tile.openstreetmap.org');
  });
});
