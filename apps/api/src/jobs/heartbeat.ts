import { env } from '@/config/env';
import { logger } from '@/lib/logger';

export type HeartbeatResult = 'skipped' | 'ok' | 'failed';

/**
 * Pings the Better Stack heartbeat monitor so it alerts when the worker stops (no ping for 15 min).
 * GET with a 5 s timeout. Errors are logged, never thrown: a monitoring hiccup must not fail the job.
 */
export async function pingHeartbeat(
  url: string | undefined = env.HEARTBEAT_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<HeartbeatResult> {
  if (!url) return 'skipped';
  try {
    const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(5_000) });
    if (!res.ok) {
      logger.warn({ status: res.status }, 'heartbeat ping failed');
      return 'failed';
    }
    return 'ok';
  } catch (error) {
    logger.warn({ err: error }, 'heartbeat ping failed');
    return 'failed';
  }
}
