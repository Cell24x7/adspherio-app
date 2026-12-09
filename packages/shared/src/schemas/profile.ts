import { z } from 'zod';

import { stateByCode } from '../constants/indianStates';
import { PublisherTypeSchema } from '../enums/account';
import {
  blankAsUndefined,
  gstinSchema,
  httpsUrlSchema,
  indianMobileSchema,
  personNameSchema,
  pincodeSchema,
} from './common';

/** Indian address. `stateCode` is the INDIAN_STATES code (decides CGST+SGST or IGST). */
export const addressInputSchema = z.strictObject({
  line1: z.string().trim().min(3, 'Enter the address').max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(2, 'Enter the city').max(100),
  stateCode: z
    .string()
    .trim()
    .toUpperCase()
    .refine((code) => stateByCode(code) !== undefined, 'Choose a state'),
  pincode: pincodeSchema,
});
export type AddressInput = z.input<typeof addressInputSchema>;

const businessNameSchema = z.string().trim().min(2, 'Enter the business name').max(200);

/** ACC-01: advertiser business details. */
export const advertiserProfileRequestSchema = z
  .strictObject({
    businessName: businessNameSchema,
    contactPerson: personNameSchema,
    phone: indianMobileSchema,
    address: addressInputSchema,
    website: blankAsUndefined(httpsUrlSchema),
    /** Category slug of the industry. */
    industry: z.string().trim().min(2, 'Choose an industry').max(60),
    gstin: blankAsUndefined(gstinSchema),
  })
  .refine(
    (value) =>
      !value.gstin || stateByCode(value.address.stateCode)?.gstCode === value.gstin.slice(0, 2),
    { path: ['gstin'], message: 'The GSTIN state does not match the address state' },
  );
export type AdvertiserProfileRequest = z.input<typeof advertiserProfileRequestSchema>;

/** ACC-02: publisher details. KYC comes later, before the first payout (PAY-02). */
export const publisherProfileRequestSchema = z.strictObject({
  publisherType: PublisherTypeSchema,
  /** Person's name (individual) or business name. */
  displayName: businessNameSchema,
  phone: indianMobileSchema,
  address: addressInputSchema,
});
export type PublisherProfileRequest = z.input<typeof publisherProfileRequestSchema>;

const addressOutputSchema = z.object({
  line1: z.string(),
  line2: z.string().nullable(),
  city: z.string(),
  stateCode: z.string(),
  pincode: z.string(),
});

export const advertiserProfileSchema = z.object({
  businessName: z.string(),
  contactPerson: z.string(),
  phone: z.string(),
  address: addressOutputSchema,
  website: z.string().nullable(),
  industry: z.string(),
  gstin: z.string().nullable(),
  submittedAt: z.string().nullable(),
});
export type AdvertiserProfile = z.infer<typeof advertiserProfileSchema>;

export const publisherProfileSchema = z.object({
  publisherType: PublisherTypeSchema,
  displayName: z.string(),
  phone: z.string(),
  address: addressOutputSchema,
  submittedAt: z.string().nullable(),
});
export type PublisherProfile = z.infer<typeof publisherProfileSchema>;
