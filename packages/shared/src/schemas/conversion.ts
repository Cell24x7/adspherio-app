/**
 * Conversion goals and conversion calls (CNV-01..04; plan 12 C1–C8).
 */
import { z } from 'zod';

import {
  ConversionCountingSchema,
  ConversionGoalStatusSchema,
  ConversionGoalTypeSchema,
} from '../enums/conversion';
import type {
  ConversionCounting,
  ConversionGoalStatus,
  ConversionGoalType,
  ConversionHitResult,
  ConversionSource,
} from '../enums/conversion';
import { paiseSchema } from './common';

/** At most this many active goals per advertiser. */
export const MAX_ACTIVE_CONVERSION_GOALS = 20;

/** Public goal key used in the snippet: random, URL safe. */
export const conversionGoalKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,32}$/, 'Unknown goal');
/** Click id from the landing URL (`adsp_cid`). */
export const clickIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,32}$/, 'Invalid click id');
/** The shop's own order or lead id, used only to drop duplicates (stored hashed). */
export const orderIdSchema = z.string().trim().min(1).max(100);
/** Conversion value in rupees as the shop sends it (two decimals at most). */
export const conversionValueRupeesSchema = z.coerce
  .number()
  .min(0)
  .max(1_00_00_00_000)
  .transform((rupees) => Math.round(rupees * 100));

export const conversionGoalRequestSchema = z.strictObject({
  name: z.string().trim().min(2, 'Enter a goal name').max(80),
  type: ConversionGoalTypeSchema,
  counting: ConversionCountingSchema,
  /** Used when the call sends no value. Empty = no value. */
  defaultValuePaise: paiseSchema.nullable().default(null),
});
export type ConversionGoalRequest = z.infer<typeof conversionGoalRequestSchema>;

export interface ConversionGoalDto {
  id: string;
  name: string;
  type: ConversionGoalType;
  counting: ConversionCounting;
  defaultValuePaise: number | null;
  status: ConversionGoalStatus;
  /** Public key for the snippet. */
  key: string;
  createdAt: string;
  /** When the last conversion call for this goal arrived, counted or not. */
  lastHitAt: string | null;
}

export const conversionGoalListQuerySchema = z.strictObject({
  status: ConversionGoalStatusSchema.optional(),
});

/** Body of `POST /ad/v1/conv` (conv.js) and the query of `GET /ad/v1/conv.gif` (pixel). */
export const conversionCallSchema = z.object({
  /** Goal key. */
  g: conversionGoalKeySchema,
  /** Click id; missing when the visitor did not come from an ad. */
  c: clickIdSchema.optional(),
  /** Value in rupees. */
  v: conversionValueRupeesSchema.optional(),
  /** Order id. */
  o: orderIdSchema.optional(),
});
export type ConversionCall = z.infer<typeof conversionCallSchema>;

/** Body of `POST /ad/v1/conv/postback` (server to server, signed). */
export const conversionPostbackSchema = z.strictObject({
  goal: conversionGoalKeySchema,
  clickId: clickIdSchema,
  value: conversionValueRupeesSchema.optional(),
  orderId: orderIdSchema.optional(),
});
export type ConversionPostback = z.infer<typeof conversionPostbackSchema>;

export interface ConversionHitDto {
  id: string;
  at: string;
  source: ConversionSource;
  result: ConversionHitResult;
  goalId: string;
  goalName: string;
  /** Last 6 characters of the click id, when there was one. */
  clickIdEnd: string | null;
  valuePaise: number | null;
  /** True when the value sent was above the maximum and was cut to it (plan 12 C2). */
  valueCapped?: boolean;
  /** Campaign of the click, when the conversion was counted. */
  campaignName: string | null;
}

export const conversionHitListQuerySchema = z.strictObject({
  goalId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
});

/** The postback secret: shown once when made or rotated. */
export interface PostbackSecretDto {
  secret: string;
  createdAt: string;
}

export interface PostbackSecretStatusDto {
  exists: boolean;
  createdAt: string | null;
}

/** Where the install code points (CNV-04): set by the API from its own settings. */
export interface ConversionInstallDto {
  /** conv.js, next to the ad tag (the ad server's /conv.js). */
  scriptUrl: string;
  /** Ad server origin without a path; the endpoints are under /ad/v1. */
  adServerOrigin: string;
  /** Conversions count this many days after the click (platform setting). */
  clickWindowDays: number;
}
