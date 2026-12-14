/**
 * AI cost (plan 16 A8): US-dollar micros per million tokens, so every cost is a whole number
 * (1 US cent = 10,000 micros). Cache writes (5-minute TTL) cost 1.25× the input price.
 * Prices: Claude Opus 5.5 $4 / MTok input, $20 / MTok output, cache reads $0.20 / MTok.
 */
import { logger } from '@/lib/logger';

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const AI_PRICES: Readonly<Record<string, ModelPrice>> = {
  'claude-opus-5-5': {
    input: 4_000_000,
    output: 20_000_000,
    cacheRead: 200_000,
    cacheWrite: 5_000_000,
  },
};

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

const warned = new Set<string>();

/** The price of `model`; a model missing from the table is priced as the configured one. */
export function priceOf(model: string, configured: string): ModelPrice {
  const price = AI_PRICES[model] ?? AI_PRICES[configured];
  if (price && AI_PRICES[model]) return price;
  if (!warned.has(model)) {
    warned.add(model);
    logger.warn({ model }, 'no AI price for this model: priced as the configured model');
  }
  return price ?? AI_PRICES['claude-opus-5-5']!;
}

/** Cost in US-dollar micros, rounded up so the budget is never under-counted. */
export function costUsdMicros(usage: TokenUsage, price: ModelPrice): number {
  const total =
    usage.inputTokens * price.input +
    usage.outputTokens * price.output +
    usage.cacheReadTokens * price.cacheRead +
    usage.cacheWriteTokens * price.cacheWrite;
  return Math.ceil(total / 1_000_000);
}
