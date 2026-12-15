/**
 * Fetching URLs that users give us (site verification, ads.txt, later landing pages): SSRF
 * protection (PUB-02, SEC-01, plan 05 P4).
 *
 * - only http/https on the default ports
 * - DNS is resolved here; private, loopback, link-local, CGNAT, multicast and reserved addresses
 *   are refused, and the connection goes to the address that was checked (no DNS rebinding)
 * - every redirect is checked again, at most 3
 * - 10 s timeout for the whole call: DNS, connecting, every redirect and reading the body
 *   together (a timer destroys the request when the time is up, so a server that sends one byte
 *   a second cannot hold it open), 512 KB body limit, no cookies, no credentials
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

export class SafeFetchError extends Error {
  constructor(
    message: string,
    readonly reason:
      | 'blocked_address'
      | 'bad_url'
      | 'timeout'
      | 'too_large'
      | 'too_many_redirects'
      | 'network'
      | 'dns',
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

const blocked = new BlockList();
// IPv4 ranges that are not the public internet.
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
// IPv6: unspecified, loopback, IPv4-mapped, NAT64, discard, documentation, unique local,
// link-local, site-local, multicast.
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  // (IPv4-mapped ::ffff:0:0/96 is handled in isPublicAddress: as a BlockList rule it would also
  // match every plain IPv4 address.)
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

/** True only for addresses on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 4) return !blocked.check(address, 'ipv4');
  // IPv4-mapped IPv6 (::ffff:10.0.0.1 or ::ffff:a00:1): judge the IPv4 part.
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (dotted) return isPublicAddress(dotted[1]!);
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex) {
    const high = parseInt(hex[1]!, 16);
    const low = parseInt(hex[2]!, 16);
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return !blocked.check(address, 'ipv6');
}

export type Resolver = (hostname: string) => Promise<{ address: string; family: 4 | 6 }[]>;

const defaultResolver: Resolver = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })) as {
    address: string;
    family: 4 | 6;
  }[];

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  resolver?: Resolver;
  /** Which resolved addresses may be used (tests allow loopback). */
  isAllowedAddress?: (address: string) => boolean;
  /** Allow a non-default port (tests only). */
  allowAnyPort?: boolean;
  /** The Accept header (default: HTML, then text). */
  accept?: string;
}

export interface SafeResponse {
  status: number;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  /** The body as bytes (images, plan 15 P5). */
  bytes?: Buffer;
}

const USER_AGENT = 'AdspherioBot/1.0 (+https://adspherio.com/bot; site verification)';

const timeoutError = () => new SafeFetchError('The site took too long to answer', 'timeout');

/** `promise`, or a timeout error when `deadline` (epoch ms) passes first. */
function beforeDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(timeoutError());
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(timeoutError()), remaining);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function resolveSafely(
  hostname: string,
  options: Required<Pick<SafeFetchOptions, 'resolver' | 'isAllowedAddress'>>,
): Promise<{ address: string; family: 4 | 6 }> {
  if (isIP(hostname)) {
    if (!options.isAllowedAddress(hostname))
      throw new SafeFetchError(`Address ${hostname} is not allowed`, 'blocked_address');
    return { address: hostname, family: isIP(hostname) as 4 | 6 };
  }
  let records: { address: string; family: 4 | 6 }[];
  try {
    records = await options.resolver(hostname);
  } catch {
    throw new SafeFetchError(`Could not find ${hostname} (DNS)`, 'dns');
  }
  if (!records.length) throw new SafeFetchError(`Could not find ${hostname} (DNS)`, 'dns');
  // Every address must be public: a mix could be used to reach an internal host.
  const bad = records.find((record) => !options.isAllowedAddress(record.address));
  if (bad)
    throw new SafeFetchError(
      `${hostname} points to a private or reserved address`,
      'blocked_address',
    );
  return records[0]!;
}

/**
 * One GET. `deadline` (epoch ms) is the end of the whole safeFetch call: a timer destroys the
 * request then, whatever stage it is in (connecting, waiting, reading the body).
 */
function requestOnce(
  url: URL,
  target: { address: string; family: 4 | 6 },
  deadline: number,
  maxBytes: number,
  accept: string,
): Promise<SafeResponse> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(timeoutError());
  return new Promise((resolve, reject) => {
    const clock: { timer?: NodeJS.Timeout } = {};
    const settle =
      <A>(fn: (arg: A) => void) =>
      (arg: A) => {
        clearTimeout(clock.timer);
        fn(arg);
      };
    const done = settle(resolve);
    const fail = settle(reject);
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: accept },
        // Connect to the address we checked, whatever DNS says now.
        lookup: (_hostname, opts, callback) => {
          if ((opts as { all?: boolean }).all)
            callback(null, [{ address: target.address, family: target.family }]);
          else callback(null, target.address, target.family);
        },
        servername: url.hostname,
        // Idle socket timeout; the overall deadline is the timer below.
        timeout: remaining,
        agent: false,
      },
      (response) => {
        let size = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            request.destroy(new SafeFetchError('The page is too large', 'too_large'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          const bytes = Buffer.concat(chunks);
          done({
            status: response.statusCode ?? 0,
            url: url.toString(),
            headers: response.headers,
            body: bytes.toString('utf8'),
            bytes,
          });
        });
        response.on('error', (error) =>
          fail(
            error instanceof SafeFetchError
              ? error
              : new SafeFetchError(`Could not read the page: ${error.message}`, 'network'),
          ),
        );
      },
    );
    clock.timer = setTimeout(() => request.destroy(timeoutError()), remaining);
    request.on('timeout', () => request.destroy(timeoutError()));
    request.on('error', (error) =>
      fail(
        error instanceof SafeFetchError
          ? error
          : new SafeFetchError(`Could not connect: ${error.message}`, 'network'),
      ),
    );
    request.end();
  });
}

/** GET a user-supplied URL safely (see the file comment). */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeResponse> {
  const settings = {
    timeoutMs: options.timeoutMs ?? 10_000,
    maxBytes: options.maxBytes ?? 512 * 1024,
    maxRedirects: options.maxRedirects ?? 3,
    resolver: options.resolver ?? defaultResolver,
    isAllowedAddress: options.isAllowedAddress ?? isPublicAddress,
  };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeFetchError('Invalid URL', 'bad_url');
  }
  const deadline = Date.now() + settings.timeoutMs;
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw new SafeFetchError('Only http and https links are allowed', 'bad_url');
    if (url.username || url.password)
      throw new SafeFetchError('Links with a user name or password are not allowed', 'bad_url');
    if (
      !options.allowAnyPort &&
      url.port &&
      url.port !== (url.protocol === 'https:' ? '443' : '80')
    ) {
      throw new SafeFetchError('Only the standard web ports are allowed', 'bad_url');
    }
    if (deadline - Date.now() <= 0) throw timeoutError();
    const target = await beforeDeadline(
      resolveSafely(url.hostname.replace(/^\[|\]$/g, ''), settings),
      deadline,
    );
    const response = await requestOnce(
      url,
      target,
      deadline,
      settings.maxBytes,
      options.accept ?? 'text/html,text/plain;q=0.9,*/*;q=0.5',
    );
    const location = response.headers.location;
    if (response.status >= 300 && response.status < 400 && location) {
      if (hop >= settings.maxRedirects)
        throw new SafeFetchError('Too many redirects', 'too_many_redirects');
      url = new URL(location, url);
      continue;
    }
    return response;
  }
}
