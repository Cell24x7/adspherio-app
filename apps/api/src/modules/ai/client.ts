/**
 * The Claude API client (plan 16 A1, A2, A14). Server only: the key never reaches the browser,
 * a log or a response.
 *
 * - `ANTHROPIC_API_KEY` set → the official SDK, 60 s timeout per attempt, one SDK retry
 *   (`AI_MAX_RETRIES`). One retry covers a passing 429/529/5xx or dropped connection; more would
 *   make an advertiser wait minutes (each attempt can take the full timeout) and the review job
 *   has a time limit of its own (`AI_JOB_TIMEOUT_MS`, above two attempts). Every feature asks for
 *   at most 8,000 output tokens, which fits in the 60 s timeout. A caller can abort a call with an
 *   AbortSignal (the review job's time limit).
 *   Without a key → test mode (`isTestMode()`): the features answer with fixed samples and call
 *   nothing. The key is read from env.ts only (never the SDK's own environment or `ant` profile
 *   lookup), so tests and local runs without a key can never reach the API.
 * - One Messages API call per feature use: the feature's fixed system prompt, cached with
 *   `cache_control`; the request and data blocks in the user message; adaptive thinking (no
 *   `thinking` parameter: always on for this model) with `output_config.effort` set per feature;
 *   structured output from a Zod schema through the SDK's parse helper; no prefill and no forced
 *   `tool_choice`.
 * - Refusals: server-side fallbacks (`fallbacks: "default"`, beta
 *   `server-side-fallback-2026-07-01`) through `client.beta.messages.parse`, which the SDK
 *   (1.20.0) supports together with `output_config.format`. A refusal that is still a refusal
 *   after the fallback (`stop_reason: "refusal"`) means "no suggestion".
 * - `stop_reason` is checked before the answer is read; every call writes a usage row (tokens,
 *   cost, latency, result). A call that timed out, lost its connection or was aborted may still
 *   have been billed: its row carries an estimated cost (the prompt's input tokens, estimated
 *   from its size, at the input price, once per attempt that may have reached the API).
 * - Tests inject a fake with the same `beta.messages.parse` shape (`setAiClientForTests`).
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { AiFeature, AiResult } from '@adspherio/shared';
import type { Types } from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import { logger } from '@/lib/logger';

import { costUsdMicros, priceOf, type TokenUsage } from './pricing';
import { PROMPTS } from './prompts';
import { recordUsage, type UsageRow } from './usage';

export const AI_TIMEOUT_MS = 60_000;
export const AI_MAX_RETRIES = 1;
/** The most output tokens any feature asks for (thinking and answer): fits `AI_TIMEOUT_MS`. */
export const AI_MAX_TOKENS = 8_000;
export const AI_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type ParseParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

interface UsageIteration {
  type: string;
  model?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** The parts of a parsed Messages API response this module reads. */
export interface AiResponse {
  model: string;
  stop_reason: string | null;
  parsed_output: unknown;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    iterations?: readonly UsageIteration[] | null;
  };
}

/** What this module needs from the SDK client (the real one, or a test fake). */
export interface AiRequestOptions {
  signal?: AbortSignal;
}

export interface AiClient {
  beta: {
    messages: {
      parse(params: ParseParams, options?: AiRequestOptions): PromiseLike<AiResponse>;
    };
  };
}

let override: AiClient | null | undefined;
let sdkClient: AiClient | null | undefined;

/** Tests: a fake client, `null` for test mode, `undefined` to go back to the environment. */
export function setAiClientForTests(client: AiClient | null | undefined): void {
  override = client;
}

function currentClient(): AiClient | null {
  if (override !== undefined) return override;
  sdkClient ??= env.ANTHROPIC_API_KEY
    ? new Anthropic({
        apiKey: env.ANTHROPIC_API_KEY,
        timeout: AI_TIMEOUT_MS,
        maxRetries: AI_MAX_RETRIES,
      })
    : null;
  return sdkClient;
}

/** True without an API key: every feature answers with its fixed sample. */
export const isTestMode = (): boolean => currentClient() === null;

export type AiEffort = 'low' | 'medium';

export interface AiCallInput<S extends z.ZodType, R> {
  feature: AiFeature;
  /** The answer's shape: types and enums only (the shared schemas check the values after). */
  schema: S;
  /**
   * Checks the parsed answer with the shared schemas and the policy check, dropping what fails;
   * null when nothing usable is left (logged as `invalid`).
   */
  accept: (output: z.output<S>) => R | null;
  effort: AiEffort;
  /** Room for the adaptive thinking and the answer (at most `AI_MAX_TOKENS`). */
  maxTokens: number;
  /** The user message: the server's request block and the data blocks. */
  user: string;
  accountId: string | Types.ObjectId | null;
  role: UsageRow['role'];
  now?: Date;
  /** Aborts the call (the review job's time limit). */
  signal?: AbortSignal;
}

export type AiCallOutcome<T> =
  | { result: 'ok'; output: T }
  | { result: Exclude<AiResult, 'ok' | 'limited'>; output: null; reason: string };

/** A fixed reason code for an SDK error (typed classes, never message matching). */
function errorReason(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'auth';
  if (error instanceof Anthropic.PermissionDeniedError) return 'permission';
  if (error instanceof Anthropic.NotFoundError) return 'not_found';
  if (error instanceof Anthropic.RateLimitError) return 'rate_limited';
  if (error instanceof Anthropic.BadRequestError) return 'bad_request';
  if (error instanceof Anthropic.APIUserAbortError) return 'aborted';
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (error instanceof Anthropic.APIConnectionError) return 'connection';
  if (error instanceof Anthropic.InternalServerError) return 'server_error';
  if (error instanceof Anthropic.APIError) return `api_${String(error.status ?? 'unknown')}`;
  return 'unknown';
}

const tokensOf = (usage: UsageIteration | AiResponse['usage']): TokenUsage => ({
  inputTokens: usage.input_tokens ?? 0,
  outputTokens: usage.output_tokens ?? 0,
  cacheReadTokens: usage.cache_read_input_tokens ?? 0,
  cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
});

/**
 * Tokens and cost of a response. After a server-side fallback the top-level usage covers only
 * the attempt that answered, so the per-attempt `usage.iterations` are added up instead, each at
 * its own model's price.
 */
function usageOf(response: AiResponse): { tokens: TokenUsage; cost: number; fallback: boolean } {
  const iterations = response.usage.iterations ?? [];
  const fallback = iterations.some((entry) => entry.type === 'fallback_message');
  if (!fallback) {
    const tokens = tokensOf(response.usage);
    return { tokens, cost: costUsdMicros(tokens, priceOf(env.AI_MODEL)), fallback };
  }
  const tokens: TokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  let cost = 0;
  for (const entry of iterations) {
    if (entry.type !== 'message' && entry.type !== 'fallback_message') continue;
    const part = tokensOf(entry);
    tokens.inputTokens += part.inputTokens;
    tokens.outputTokens += part.outputTokens;
    tokens.cacheReadTokens += part.cacheReadTokens;
    tokens.cacheWriteTokens += part.cacheWriteTokens;
    cost += costUsdMicros(part, priceOf(entry.model ?? env.AI_MODEL));
  }
  return { tokens, cost, fallback };
}

const NO_TOKENS: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

/**
 * The input tokens of a prompt, estimated from its size: UTF-8 bytes / 3. English runs about
 * 4 characters (bytes) per token and Devanagari about 1 character (3 bytes) per token, so this
 * errs on the high side, as a budget estimate should.
 */
export function estimateInputTokens(texts: readonly string[]): number {
  return Math.ceil(texts.reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0) / 3);
}

/**
 * What a failed call may have cost: a timeout means every attempt ran until the timeout (each
 * one's input billed); a lost connection or an abort, one attempt. Input tokens only, at the
 * input price (no cache discount): the output, if any, is unknown.
 */
function failedCallCost(reason: string, inputTokens: number): number {
  const attempts =
    reason === 'timeout'
      ? AI_MAX_RETRIES + 1
      : reason === 'connection' || reason === 'aborted'
        ? 1
        : 0;
  if (attempts === 0) return 0;
  return attempts * costUsdMicros({ ...NO_TOKENS, inputTokens }, priceOf(env.AI_MODEL));
}

/**
 * One Messages API call for a feature (see the file comment). Never throws for API problems:
 * the outcome says what happened, and it is logged in the usage log. Only for real calls:
 * callers answer in test mode themselves.
 */
export async function callAi<S extends z.ZodType, R>(
  input: AiCallInput<S, R>,
): Promise<AiCallOutcome<R>> {
  const client = currentClient();
  if (!client) throw new Error('callAi needs an API key (test mode answers with samples)');
  if (input.maxTokens > AI_MAX_TOKENS) throw new Error('maxTokens is above AI_MAX_TOKENS');
  const prompt = PROMPTS[input.feature];
  const now = input.now ?? new Date();
  const base = {
    accountId: input.accountId,
    role: input.role,
    feature: input.feature,
    model: env.AI_MODEL,
    testMode: false,
    promptVersion: prompt.version,
  };
  // The SDK's Zod format, but an answer that does not parse becomes `null` instead of an
  // exception, so `stop_reason` and the token usage can still be read (a cut-off answer).
  const format = betaZodOutputFormat(input.schema);
  const lenientFormat: typeof format = {
    ...format,
    parse: (content: string) => {
      try {
        return format.parse(content);
      } catch {
        return null as unknown as z.output<S>;
      }
    },
  };

  const started = performance.now();
  let response: AiResponse;
  try {
    response = await client.beta.messages.parse(
      {
        model: env.AI_MODEL,
        max_tokens: input.maxTokens,
        betas: [AI_FALLBACK_BETA],
        fallbacks: 'default',
        system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: input.user }],
        output_config: { effort: input.effort, format: lenientFormat },
      },
      input.signal ? { signal: input.signal } : undefined,
    );
  } catch (error) {
    const reason = errorReason(error);
    const latencyMs = Math.round(performance.now() - started);
    // Status and request id only: no message text, prompt or key.
    logger[reason === 'auth' || reason === 'bad_request' ? 'error' : 'warn'](
      {
        feature: input.feature,
        reason,
        status: error instanceof Anthropic.APIError ? error.status : undefined,
        requestId: error instanceof Anthropic.APIError ? error.requestID : undefined,
      },
      'AI request failed',
    );
    // A call that may have reached the API is logged with its estimated cost (tokens stay 0:
    // they are not known), so the budgets count it.
    const cost = failedCallCost(reason, estimateInputTokens([prompt.system, input.user]));
    await recordUsage(
      {
        ...base,
        ...NO_TOKENS,
        result: 'error',
        costUsdMicros: cost,
        latencyMs,
        reason,
      },
      now,
    );
    return { result: 'error', output: null, reason };
  }
  const latencyMs = Math.round(performance.now() - started);
  const { tokens, cost, fallback } = usageOf(response);
  const row = { ...base, ...tokens, costUsdMicros: cost, latencyMs, fallback };

  let outcome: AiCallOutcome<R>;
  // stop_reason first: a refused or cut-off answer is never read.
  if (response.stop_reason === 'refusal') {
    outcome = { result: 'refused', output: null, reason: 'refusal' };
  } else if (response.stop_reason !== 'end_turn') {
    outcome = { result: 'invalid', output: null, reason: `stop_${String(response.stop_reason)}` };
  } else if (response.parsed_output === null || response.parsed_output === undefined) {
    outcome = { result: 'invalid', output: null, reason: 'unparseable' };
  } else {
    const accepted = input.accept(response.parsed_output as z.output<S>);
    outcome =
      accepted === null
        ? { result: 'invalid', output: null, reason: 'failed_checks' }
        : { result: 'ok', output: accepted };
  }
  if (outcome.result !== 'ok')
    logger.info({ feature: input.feature, reason: outcome.reason }, 'AI answer not used');
  await recordUsage(
    {
      ...row,
      result: outcome.result,
      ...(outcome.result === 'ok' ? {} : { reason: outcome.reason }),
    },
    now,
  );
  return outcome;
}

/** Records a test-mode answer in the usage log (no tokens, no cost). */
export async function recordTestModeUsage(
  feature: AiFeature,
  accountId: string | Types.ObjectId | null,
  role: UsageRow['role'],
  result: AiResult,
  now = new Date(),
): Promise<void> {
  await recordUsage(
    {
      accountId,
      role,
      feature,
      model: env.AI_MODEL,
      testMode: true,
      result,
      ...NO_TOKENS,
      costUsdMicros: 0,
      latencyMs: 0,
      promptVersion: PROMPTS[feature].version,
    },
    now,
  );
}
