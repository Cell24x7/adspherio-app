import { z } from 'zod';

import { ErrorCodeSchema } from '../enums/errors';

/** One field-level validation problem. `path` is dot-separated, e.g. 'address.pincode'. */
export const fieldErrorSchema = z.object({ path: z.string(), message: z.string() });
export type FieldError = z.infer<typeof fieldErrorSchema>;

/** Error response body sent by every API endpoint. */
export const apiErrorSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    details: z.array(fieldErrorSchema).optional(),
    requestId: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Builds the success response schema `{ success: true, data, meta? }` for a data schema. */
export function apiSuccess<T extends z.ZodType>(dataSchema: T) {
  return z.object({
    success: z.literal(true),
    data: dataSchema,
    meta: z.record(z.string(), z.unknown()).optional(),
  });
}

export type ApiSuccess<T> = { success: true; data: T; meta?: Record<string, unknown> };
