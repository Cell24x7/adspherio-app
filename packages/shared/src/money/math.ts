import { MICROS_PER_PAISE, micros, paise, type Micros, type Paise } from './units';

export type RupeesParseResult = { ok: true; paise: Paise } | { ok: false; error: string };

/**
 * Parses rupees typed by a user ("1,234.5", "₹ 1234.50", "1,00,000") into paise.
 * Parsed as text, never with floats. Rejects negatives, empty input, letters, more than 2
 * decimal places and values outside the safe integer range.
 */
export function rupeesToPaise(input: string): RupeesParseResult {
  const cleaned = input.replace(/₹/g, '').replace(/[\s,]/g, '');
  if (cleaned === '') return { ok: false, error: 'Amount is required' };
  if (cleaned.startsWith('-')) return { ok: false, error: 'Amount cannot be negative' };
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!match) {
    return /^\d*\.\d{3,}$/.test(cleaned)
      ? { ok: false, error: 'At most 2 decimal places are allowed' }
      : { ok: false, error: 'Invalid amount' };
  }
  const rupeesPart = match[1] as string; // always present: the regex requires digits
  const paisePart = (match[2] ?? '').padEnd(2, '0');
  const total = BigInt(rupeesPart) * 100n + BigInt(paisePart);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, error: 'Amount is too large' };
  return { ok: true, paise: paise(Number(total)) };
}

/** Converts paise to micros (× 10,000). */
export function paiseToMicros(value: Paise): Micros {
  return micros(value * MICROS_PER_PAISE);
}

/** Cost of ONE impression in micros for a CPM bid in paise: bid ÷ 1,000 × 10,000 = bid × 10. Exact. */
export function cpmBidToMicrosPerImpression(bidPaise: Paise): Micros {
  return micros(bidPaise * 10);
}

/** Cost of one event (CPC click or CPV view) in micros for a bid in paise (× 10,000). */
export function bidToMicrosPerEvent(bidPaise: Paise): Micros {
  return micros(bidPaise * MICROS_PER_PAISE);
}

/**
 * Splits a micros total into whole paise to debit now and leftover micros to carry into the
 * next batch. Rounding rule: always floor and carry the rest, so no money is lost or created.
 */
export function microsToPaiseWithCarry(totalMicros: Micros): { paise: Paise; carryMicros: Micros } {
  if (totalMicros < 0) throw new RangeError('totalMicros cannot be negative');
  return {
    paise: paise(Math.floor(totalMicros / MICROS_PER_PAISE)),
    carryMicros: micros(totalMicros % MICROS_PER_PAISE),
  };
}

function assertBps(bps: number): void {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new RangeError(`Basis points must be an integer 0–10,000, got ${bps}`);
  }
}

/**
 * Splits a charge (micros) between publisher and platform.
 * Publisher = floor(charge × (10,000 − commissionBps) / 10,000); platform = charge − publisher,
 * so the two always add up exactly. Uses BigInt when the intermediate product could overflow.
 */
export function splitRevenue(
  chargeMicros: Micros,
  commissionBps: number,
): { publisherMicros: Micros; platformMicros: Micros } {
  assertBps(commissionBps);
  if (chargeMicros < 0) throw new RangeError('chargeMicros cannot be negative');
  const share = 10_000 - commissionBps;
  let publisher: number;
  if (chargeMicros * share <= Number.MAX_SAFE_INTEGER) {
    publisher = Math.floor((chargeMicros * share) / 10_000);
  } else {
    publisher = Number((BigInt(chargeMicros) * BigInt(share)) / 10_000n);
  }
  return { publisherMicros: micros(publisher), platformMicros: micros(chargeMicros - publisher) };
}

export type RoundingMode = 'floor' | 'round' | 'ceil';

/** Percentage of an amount in paise with explicit rounding ('round' = half up). Integer maths only. */
export function percentOf(amountPaise: Paise, bps: number, mode: RoundingMode): Paise {
  assertBps(bps);
  if (amountPaise < 0) throw new RangeError('amountPaise cannot be negative');
  const numerator = BigInt(amountPaise) * BigInt(bps);
  const quotient = numerator / 10_000n;
  const remainder = numerator % 10_000n;
  let result = quotient;
  if (mode === 'ceil' && remainder > 0n) result += 1n;
  if (mode === 'round' && remainder * 2n >= 10_000n) result += 1n;
  return paise(Number(result));
}
