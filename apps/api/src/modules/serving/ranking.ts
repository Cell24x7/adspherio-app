/**
 * Ranking and pacing maths (SRV-02, SRV-04; plan 07 G5, G6). Pure functions.
 */
import { toIST } from '@adspherio/shared';

export interface Perf {
  impressions: number;
  clicks: number;
  views: number;
}

/** Smoothed rate in basis points: (events + prior × k) ÷ (impressions + k), k = 1,000. */
export function smoothedRateBps(
  events: number,
  impressions: number,
  priorBps: number,
  k = 1_000,
): number {
  const rate = (events + (priorBps / 10_000) * k) / (impressions + k);
  return Math.min(10_000, Math.max(0, rate * 10_000));
}

/** Value per 1,000 impressions in paise (can be fractional), used only to compare ads. */
export function ecpmPaise(
  pricingModel: 'cpm' | 'cpc' | 'cpv',
  bidPaise: number,
  perf: Perf,
  defaults: { ctrBps: number; viewRateBps: number },
): number {
  if (pricingModel === 'cpm') return bidPaise;
  const rateBps =
    pricingModel === 'cpc'
      ? smoothedRateBps(perf.clicks, perf.impressions, defaults.ctrBps)
      : smoothedRateBps(perf.views, perf.impressions, defaults.viewRateBps);
  return bidPaise * (rateBps / 10_000) * 1_000;
}

/** Part of the IST day that has passed, 0–1. */
export function istDayFraction(now: Date): number {
  const ist = toIST(now);
  return (ist.hour * 3_600 + ist.minute * 60 + ist.second) / 86_400;
}

/**
 * Even pacing: the most a campaign may have spent by `now` today (micros). ASAP campaigns may use
 * the whole daily budget at once.
 */
export function pacingAllowanceMicros(
  dailyBudgetMicros: number,
  pacing: 'even' | 'asap',
  now: Date,
): number {
  if (pacing === 'asap') return dailyBudgetMicros;
  return Math.min(dailyBudgetMicros, dailyBudgetMicros * (istDayFraction(now) + 0.1));
}

/** Picks the highest value; equal values are broken at random. */
export function pickBest<T>(
  items: readonly T[],
  value: (item: T) => number,
  random = Math.random,
): T | null {
  let best: T[] = [];
  let bestValue = -Infinity;
  for (const item of items) {
    const v = value(item);
    if (v > bestValue + 1e-9) {
      best = [item];
      bestValue = v;
    } else if (Math.abs(v - bestValue) <= 1e-9) best.push(item);
  }
  if (best.length === 0) return null;
  return best[Math.floor(random() * best.length)] ?? best[0]!;
}
