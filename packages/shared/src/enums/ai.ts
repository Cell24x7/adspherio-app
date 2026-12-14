import { z } from 'zod';

/** AI assistant features (M14, plan 16): one Messages API call per use. */
export const AiFeature = {
  AdText: 'ad_text',
  Targeting: 'targeting',
  Review: 'review',
} as const;
export type AiFeature = (typeof AiFeature)[keyof typeof AiFeature];
export const AiFeatureSchema = z.enum(AiFeature);

/** What happened to one AI request (plan 16 A8), kept in the usage log. */
export const AiResult = {
  Ok: 'ok',
  /** The model declined (`stop_reason: "refusal"`). */
  Refused: 'refused',
  /** The answer was cut off, unreadable, or every part of it failed the checks. */
  Invalid: 'invalid',
  /** The API could not be reached or answered with an error. */
  Error: 'error',
  /** Refused before calling: daily cap or monthly budget reached. */
  Limited: 'limited',
} as const;
export type AiResult = (typeof AiResult)[keyof typeof AiResult];
export const AiResultSchema = z.enum(AiResult);

/** Languages the ad text writer writes in (A9). */
export const AiLanguage = {
  English: 'en',
  Hindi: 'hi',
  Hinglish: 'hinglish',
} as const;
export type AiLanguage = (typeof AiLanguage)[keyof typeof AiLanguage];
export const AiLanguageSchema = z.enum(AiLanguage);

/** Campaign goals the targeting helper plans for (A10). */
export const AiGoal = {
  Visits: 'visits',
  Calls: 'calls',
  Sales: 'sales',
  Awareness: 'awareness',
} as const;
export type AiGoal = (typeof AiGoal)[keyof typeof AiGoal];
export const AiGoalSchema = z.enum(AiGoal);

/** The review helper's verdict on a pending ad (A11). The reviewer still decides. */
export const AiReviewVerdict = {
  LooksOk: 'looks_ok',
  NeedsAttention: 'needs_attention',
} as const;
export type AiReviewVerdict = (typeof AiReviewVerdict)[keyof typeof AiReviewVerdict];
export const AiReviewVerdictSchema = z.enum(AiReviewVerdict);
