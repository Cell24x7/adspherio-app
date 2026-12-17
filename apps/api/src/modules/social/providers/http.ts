/**
 * The one way the live Meta and Google adapters reach the network (plan 17 S13).
 *
 * - Only https, and only the official API hosts below. Anything else is refused before a
 *   socket is opened.
 * - Redirects are never followed (a redirect could leave the allow-list).
 * - 30 s timeout per call.
 * - Errors never carry the URL, the request body or headers: Graph API URLs hold the access
 *   token, and Google requests carry it in a header.
 */
import { SocialChannel } from '@adspherio/shared';

import { ChannelError } from './types';

/** The only hosts the live adapters may call (S13). */
export const SOCIAL_API_HOSTS: Readonly<Record<SocialChannel, readonly string[]>> = {
  // graph.facebook.com: Marketing API and OAuth token calls; www.facebook.com: the login dialog
  // the admin's browser is sent to (never fetched by the server).
  [SocialChannel.Meta]: ['graph.facebook.com', 'www.facebook.com'],
  // googleads.googleapis.com: Google Ads API; oauth2.googleapis.com: token endpoint;
  // accounts.google.com: the consent page (never fetched by the server).
  [SocialChannel.Google]: [
    'googleads.googleapis.com',
    'oauth2.googleapis.com',
    'accounts.google.com',
  ],
};

/** True when `url` is https on one of the channel's hosts (default port, no credentials). */
export function isAllowedChannelUrl(channel: SocialChannel, url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === '' &&
      SOCIAL_API_HOSTS[channel].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/** `fetch`, or a stand-in in tests. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** What the live adapters need besides config: the network and our own stored files. */
export interface LiveDeps {
  fetch: FetchLike;
  /** The bytes of a file in our public storage (images are uploaded as bytes). */
  loadMedia: (url: string) => Promise<Buffer>;
}

export interface ChannelRequest {
  method: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
}

export interface ChannelResponse {
  status: number;
  headers: Headers;
  /** Parsed JSON, or null for an empty or non-JSON body. */
  body: unknown;
}

const TIMEOUT_MS = 30_000;

/** Calls a channel API. Throws a `ChannelError` for refused hosts and network failures only. */
export async function channelRequest(
  channel: SocialChannel,
  fetchImpl: FetchLike,
  url: string,
  request: ChannelRequest,
): Promise<ChannelResponse> {
  if (!isAllowedChannelUrl(channel, url))
    throw new ChannelError('invalid', `outbound host not allowed for ${channel}`);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: request.method,
      ...(request.headers ? { headers: request.headers } : {}),
      ...(request.body !== undefined ? { body: request.body } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = (error as { name?: string }).name === 'TimeoutError';
    throw new ChannelError('unavailable', timedOut ? 'channel timed out' : 'channel unreachable');
  }
  if (response.status >= 300 && response.status < 400)
    throw new ChannelError('unavailable', `channel answered with a redirect (${response.status})`);
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  return { status: response.status, headers: response.headers, body };
}

// ---------------------------------------------------------------------------------------------
// Money and numbers (never floats for money)
// ---------------------------------------------------------------------------------------------

/**
 * A decimal amount in major units ("5339.5" rupees) → integer micros (5_339_500_000), by string
 * arithmetic. Digits past the sixth decimal are dropped. Bad input → 0.
 */
export function decimalToMicros(value: unknown): number {
  const text =
    typeof value === 'number' ? (Number.isFinite(value) ? value.toFixed(6) : '') : String(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return 0;
  const whole = Number(match[2]);
  const fraction = Number((match[3] ?? '').slice(0, 6).padEnd(6, '0'));
  const micros = whole * 1_000_000 + fraction;
  return match[1] === '-' ? -micros : micros;
}

/** An integer count sent as a number or a numeric string (proto int64 in JSON). Bad input → 0. */
export function toCount(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return Math.round(Number(value));
  return 0;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const asString = (value: unknown): string | null =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;

/** Short, safe error text: no newlines, at most 300 characters. */
export const safeMessage = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 300);
