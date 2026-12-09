import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';

/** Error with an HTTP status, so retry rules can tell client errors from server errors. */
export interface HttpStatusError {
  status?: number;
}

const MAX_RETRIES = 2;

/**
 * Retry rule: never retry 4xx (the request itself is wrong: validation, auth, not found), but
 * retry network errors, 408, 429 and 5xx up to 2 times.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_RETRIES) return false;
  const status = (error as HttpStatusError | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return status === 408 || status === 429;
  }
  return true;
}

/** Query or mutation `meta`. `silent`: the screen shows the error itself (no toast). */
export interface RequestMeta extends Record<string, unknown> {
  silent?: boolean;
}

/**
 * Errors become one toast (UI-02), except:
 * - 401: the session ended, the guards send the user to login
 * - ACCOUNT_NOT_ACTIVE / TWO_FACTOR_SETUP_REQUIRED: the user's state changed; reload /me so the
 *   guards show the right screen
 */
export function reportError(
  error: unknown,
  meta: RequestMeta | undefined,
  client: QueryClient,
): void {
  if (error instanceof ApiError) {
    if (error.status === 401) return;
    if (error.code === 'ACCOUNT_NOT_ACTIVE' || error.code === 'TWO_FACTOR_SETUP_REQUIRED') {
      void client.invalidateQueries({ queryKey: ['me'] });
      return;
    }
  }
  if (meta?.silent) return;
  toast.error(errorMessage(error));
}

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => reportError(error, query.meta, client),
    }),
    mutationCache: new MutationCache({
      onError: (error, _vars, _ctx, mutation) => reportError(error, mutation.meta, client),
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        retry: shouldRetry,
        refetchOnWindowFocus: true,
      },
      mutations: {
        // Never repeat writes automatically (a payment or approval must not run twice).
        retry: false,
      },
    },
  });
  return client;
}

/** The app's one QueryClient. */
export const queryClient = createQueryClient();
