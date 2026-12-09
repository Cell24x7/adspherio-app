/**
 * API client (UI-02, decisions L1–L3 of plan 03).
 * - The access token lives in memory only (never localStorage), so scripts injected later cannot
 *   steal a long-lived credential; the refresh cookie is httpOnly.
 * - Every call sends `credentials: 'include'`; calls are JSON in and out.
 * - A 401 triggers one refresh (shared by all calls, and across tabs with `navigator.locks`), then
 *   the call is repeated once. If the refresh fails the user is logged out.
 * - Every failure becomes an `ApiError` with the API's code, message and field details.
 */
import type { AccessTokenResponse, FieldError, PageMeta } from '@adspherio/shared';

import { webEnv } from '@/config/env';

export const API_BASE = `${webEnv.VITE_API_URL}/api/v1`;
const CSRF_HEADERS = { 'X-Requested-With': 'adspherio' };
/** Refresh a little before expiry, so requests do not fail on the way. */
const EXPIRY_MARGIN_MS = 30_000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: FieldError[];
  readonly requestId: string | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    details: FieldError[] = [],
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }

  /** True for "no connection" errors (fetch failed before an answer). */
  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Token store
// ---------------------------------------------------------------------------------------------

type Listener = () => void;
let accessToken: string | null = null;
let accessExpiresAt = 0;
const logoutListeners = new Set<Listener>();

export const tokenStore = {
  get: () => accessToken,
  set(token: AccessTokenResponse): void {
    accessToken = token.accessToken;
    accessExpiresAt = Date.parse(token.expiresAt);
  },
  clear(): void {
    accessToken = null;
    accessExpiresAt = 0;
  },
  isFresh: () => accessToken !== null && accessExpiresAt - Date.now() > EXPIRY_MARGIN_MS,
  /** Called when the session ends (refresh failed). Returns an unsubscribe function. */
  onLogout(listener: Listener): () => void {
    logoutListeners.add(listener);
    return () => logoutListeners.delete(listener);
  },
};

function emitLogout(): void {
  tokenStore.clear();
  for (const listener of logoutListeners) listener();
}

// ---------------------------------------------------------------------------------------------
// Low-level fetch
// ---------------------------------------------------------------------------------------------

async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const error = (
    body as
      | { error?: { code?: string; message?: string; details?: FieldError[]; requestId?: string } }
      | undefined
  )?.error;
  return new ApiError(
    res.status,
    error?.code ?? (res.status >= 500 ? 'INTERNAL_ERROR' : 'UNKNOWN'),
    error?.message ??
      (res.status >= 500
        ? 'Something went wrong. Please try again'
        : `Request failed (${res.status})`),
    error?.details ?? [],
    error?.requestId,
  );
}

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE}${path}`, { credentials: 'include', ...init });
  } catch {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'No connection to Adspherio. Check your internet and try again',
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Refresh (one at a time, also across tabs)
// ---------------------------------------------------------------------------------------------

let refreshing: Promise<boolean> | null = null;

async function doRefresh(): Promise<boolean> {
  const res = await send('/auth/refresh', { method: 'POST', headers: CSRF_HEADERS });
  if (!res.ok) {
    tokenStore.clear();
    return false;
  }
  const body = (await res.json()) as { data: AccessTokenResponse };
  tokenStore.set(body.data);
  return true;
}

/** Gets a new access token from the refresh cookie. False = not logged in. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      // Another tab may be refreshing with the same cookie; wait for it, then use the new cookie.
      return locks ? await locks.request('adspherio-refresh', doRefresh) : await doRefresh();
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// ---------------------------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------------------------

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Send the access token (default true). */
  auth?: boolean;
  /** Send the CSRF headers (cookie endpoints). */
  csrf?: boolean;
  /** Extra headers, for example `Idempotency-Key`. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

function buildPath(path: string, query: RequestOptions['query']): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

async function rawRequest(path: string, options: RequestOptions = {}): Promise<Response> {
  const auth = options.auth ?? true;
  if (auth && !tokenStore.isFresh()) await refreshSession();
  const run = () =>
    send(buildPath(path, options.query), {
      method: options.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.csrf ? CSRF_HEADERS : {}),
        ...options.headers,
        ...(auth && tokenStore.get() ? { Authorization: `Bearer ${tokenStore.get()}` } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });

  let res = await run();
  if (res.status === 401 && auth) {
    if (await refreshSession()) res = await run();
    if (res.status === 401) emitLogout();
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

/** JSON request; returns `data` from `{ success, data }` (undefined for 204). */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await rawRequest(path, options);
  if (res.status === 204) return undefined as T;
  const body = (await res.json()) as { data: T };
  return body.data;
}

/** List request; returns the items and the page meta. */
export async function apiList<T>(
  path: string,
  options: RequestOptions = {},
): Promise<{ items: T[]; meta: PageMeta }> {
  const res = await rawRequest(path, options);
  const body = (await res.json()) as { data: T[]; meta: PageMeta };
  return { items: body.data, meta: body.meta };
}

/** File download (for example a CSV export). Returns the blob and the server's file name. */
export async function apiDownload(
  path: string,
  options: RequestOptions = {},
): Promise<{ blob: Blob; fileName: string }> {
  const res = await rawRequest(path, options);
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'download';
  return { blob: await res.blob(), fileName };
}

/** Ends the session on the server and in this tab. */
export async function logoutRequest(): Promise<void> {
  try {
    await send('/auth/logout', {
      method: 'POST',
      headers: {
        ...CSRF_HEADERS,
        ...(tokenStore.get() ? { Authorization: `Bearer ${tokenStore.get()}` } : {}),
      },
    });
  } finally {
    emitLogout();
  }
}
