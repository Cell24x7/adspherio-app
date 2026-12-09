import { UploadPurpose } from '@adspherio/shared';
import { z } from 'zod';

export const presignSchemas = {
  body: z.strictObject({
    purpose: z.enum(UploadPurpose),
    /** Shown to the user only; never used in the storage key. */
    fileName: z.string().trim().min(1).max(255),
    contentType: z.string().trim().min(3).max(100),
    size: z.number().int().positive(),
  }),
};

export const confirmSchemas = {
  body: z.strictObject({ key: z.string().trim().min(1).max(200) }),
};
