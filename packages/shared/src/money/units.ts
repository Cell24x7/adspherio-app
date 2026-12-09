/**
 * Money units.
 * - Paise: whole paise (₹1 = 100). Used for wallets, ledger, invoices, payouts, budgets, bids.
 * - Micros: millionths of a rupee (₹1 = 1,000,000; 1 paise = 10,000). Used for per-event costs
 *   and billing batches, because a ₹15 CPM is 1.5 paise per impression (exactly 15,000 micros).
 *
 * LIMIT: JavaScript safe integers (2^53 − 1) hold about ₹900 crore in micros. That is fine for
 * per-event and per-batch amounts. Large report totals must be summed in PAISE, never in micros.
 */
declare const PaiseBrand: unique symbol;
declare const MicrosBrand: unique symbol;

export type Paise = number & { readonly [PaiseBrand]: true };
export type Micros = number & { readonly [MicrosBrand]: true };

export const PAISE_PER_RUPEE = 100;
export const MICROS_PER_RUPEE = 1_000_000;
export const MICROS_PER_PAISE = 10_000;

function assertSafeInteger(value: number, unit: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${unit} must be a safe integer, got ${value}`);
  }
}

/** Marks a whole number as paise. Throws if it is not a safe integer. */
export function paise(value: number): Paise {
  assertSafeInteger(value, 'Paise');
  return value as Paise;
}

/** Marks a whole number as micros. Throws if it is not a safe integer. */
export function micros(value: number): Micros {
  assertSafeInteger(value, 'Micros');
  return value as Micros;
}
