/**
 * Cloudflare Turnstile check (plan 08): the contact form on adspherio.com sends a token, which is
 * checked once with Cloudflare's siteverify API. Without a secret key the check is skipped.
 */
import { logger } from '@/lib/logger';

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileDeps {
  secret: string | undefined;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type TurnstileResult = 'passed' | 'failed' | 'skipped';

/** `skipped` when no secret is set; `failed` for a missing, used or wrong token, or no answer. */
export async function verifyTurnstile(
  token: string | undefined,
  remoteIp: string,
  { secret, fetch: fetchImpl = fetch, timeoutMs = 5_000 }: TurnstileDeps,
): Promise<TurnstileResult> {
  if (!secret) return 'skipped';
  if (!token) return 'failed';
  try {
    const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body: new URLSearchParams({ secret, response: token, remoteip: remoteIp }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      logger.warn({ status: response.status }, 'turnstile siteverify answered with an error');
      return 'failed';
    }
    const body = (await response.json()) as { success?: unknown; 'error-codes'?: unknown };
    if (body.success === true) return 'passed';
    logger.info({ errorCodes: body['error-codes'] }, 'turnstile check failed');
    return 'failed';
  } catch (error) {
    logger.warn({ err: error }, 'turnstile siteverify could not be reached');
    return 'failed';
  }
}
