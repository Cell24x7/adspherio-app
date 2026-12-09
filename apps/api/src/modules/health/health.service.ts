import { pingDb } from '@/lib/db';

export type CheckResult = 'up' | 'down';
type ReadinessCheck = () => Promise<boolean>;

const checks = new Map<string, ReadinessCheck>([['mongo', pingDb]]);

/** Adds a dependency to `/ready` (e.g. Redis in FND-06). */
export function registerReadinessCheck(name: string, check: ReadinessCheck): void {
  checks.set(name, check);
}

/** Runs every readiness check in parallel. */
export async function runReadinessChecks(): Promise<{
  ok: boolean;
  checks: Record<string, CheckResult>;
}> {
  const entries = await Promise.all(
    [...checks.entries()].map(async ([name, check]) => {
      const up = await check().catch(() => false);
      return [name, up ? 'up' : 'down'] as const;
    }),
  );
  const results = Object.fromEntries(entries) as Record<string, CheckResult>;
  return { ok: entries.every(([, result]) => result === 'up'), checks: results };
}
