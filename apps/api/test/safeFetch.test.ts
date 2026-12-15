import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SafeFetchError, isPublicAddress, safeFetch } from '@/lib/safeFetch';

let server: http.Server;
let base = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/ok')
      return res.end('<meta name="adspherio-site-verification" content="abc">');
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/ok' }).end();
    if (req.url === '/loop') return res.writeHead(302, { Location: '/loop' }).end();
    if (req.url === '/to-metadata')
      return res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' }).end();
    if (req.url === '/big') return res.end('x'.repeat(600 * 1024));
    if (req.url === '/slow') return setTimeout(() => res.end('late'), 2_000);
    if (req.url === '/drip') {
      // One byte a second, never finishing: each byte resets an idle timeout.
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const timer = setInterval(() => res.write('x'), 1_000);
      res.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url === '/drip-redirect') {
      // Slow redirects: each answers just under the time limit, together they go over it.
      return setTimeout(() => res.writeHead(302, { Location: '/drip' }).end(), 800);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://site.test:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** "site.test" → the local test server; loopback is allowed only for that name. */
const local = {
  resolver: (host: string) =>
    Promise.resolve(
      host === 'site.test'
        ? [{ address: '127.0.0.1', family: 4 as const }]
        : [{ address: '93.184.216.34', family: 4 as const }],
    ),
  isAllowedAddress: (address: string) => address === '127.0.0.1' || isPublicAddress(address),
  allowAnyPort: true,
};

describe('isPublicAddress', () => {
  it('refuses private, loopback, link-local, CGNAT, multicast and reserved addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
      '::ffff:10.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:a00:1',
      '::ffff:7f00:1',
      '64:ff9b::a00:1',
      '2001:db8::1',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of [
      '8.8.8.8',
      '93.184.216.34',
      '172.32.0.1',
      '2606:4700:4700::1111',
      '::ffff:8.8.8.8',
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
    expect(isPublicAddress('not-an-ip')).toBe(false);
  });
});

describe('safeFetch', () => {
  it('fetches a page and follows a safe redirect', async () => {
    const page = await safeFetch(`${base}/redirect`, local);
    expect(page.status).toBe(200);
    expect(page.body).toContain('adspherio-site-verification');
  });

  it('refuses hosts that resolve to private addresses, also through a redirect', async () => {
    await expect(
      safeFetch('http://internal.example/', {
        resolver: () => Promise.resolve([{ address: '10.0.0.5', family: 4 }]),
      }),
    ).rejects.toMatchObject({ reason: 'blocked_address' });
    await expect(safeFetch('http://127.0.0.1/')).rejects.toMatchObject({
      reason: 'blocked_address',
    });
    await expect(safeFetch('http://[::1]/')).rejects.toMatchObject({ reason: 'blocked_address' });
    // Mixed answers are refused too (one internal address is enough).
    await expect(
      safeFetch('http://mixed.example/', {
        resolver: () =>
          Promise.resolve([
            { address: '8.8.8.8', family: 4 },
            { address: '192.168.0.1', family: 4 },
          ]),
      }),
    ).rejects.toMatchObject({ reason: 'blocked_address' });
    await expect(safeFetch(`${base}/to-metadata`, local)).rejects.toMatchObject({
      reason: 'blocked_address',
    });
  });

  it('refuses other schemes, ports and credentials in the URL', async () => {
    await expect(safeFetch('file:///etc/passwd')).rejects.toMatchObject({ reason: 'bad_url' });
    await expect(safeFetch('ftp://example.com/')).rejects.toMatchObject({ reason: 'bad_url' });
    await expect(safeFetch('http://example.com:8080/')).rejects.toMatchObject({
      reason: 'bad_url',
    });
    await expect(safeFetch('http://user:pass@example.com/')).rejects.toMatchObject({
      reason: 'bad_url',
    });
  });

  it('limits redirects, size and time', async () => {
    await expect(safeFetch(`${base}/loop`, local)).rejects.toMatchObject({
      reason: 'too_many_redirects',
    });
    await expect(safeFetch(`${base}/big`, local)).rejects.toMatchObject({ reason: 'too_large' });
    await expect(safeFetch(`${base}/slow`, { ...local, timeoutMs: 300 })).rejects.toBeInstanceOf(
      SafeFetchError,
    );
  });

  it('stops a page that drips one byte a second at the total time limit', async () => {
    const started = Date.now();
    await expect(safeFetch(`${base}/drip`, { ...local, timeoutMs: 2_000 })).rejects.toMatchObject({
      reason: 'timeout',
    });
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(1_900);
    expect(took).toBeLessThan(2_500);
  });

  it('counts redirects and the body against one total time limit', async () => {
    const started = Date.now();
    await expect(
      safeFetch(`${base}/drip-redirect`, { ...local, timeoutMs: 1_500 }),
    ).rejects.toMatchObject({ reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
