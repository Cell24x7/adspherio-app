import { z } from 'zod';

import { paiseSchema } from './common';
import { walletSummarySchema } from './wallet';

/** House ads: the built-in house advertiser that the super admin runs Adspherio's own ads from. */
export const houseAdsInfoSchema = z.object({
  advertiserId: z.string(),
  name: z.string(),
  wallet: walletSummarySchema,
  campaigns: z.object({ total: z.number(), running: z.number() }),
});
export type HouseAdsInfo = z.infer<typeof houseAdsInfoSchema>;

/** House credit: promotional credit on the house wallet, which house campaigns spend. */
export const houseAdsCreditRequestSchema = z.strictObject({
  amountPaise: paiseSchema.min(100, 'Enter at least ₹1'),
  reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500),
});
export type HouseAdsCreditRequest = z.input<typeof houseAdsCreditRequestSchema>;
