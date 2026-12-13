import { z } from 'zod';

import { isValidGstStateCode } from '../constants/indianStates';
import { INTEREST_SLUGS } from '../constants/interests';
import { isValidGstinChecksum } from './gstin';

/** MongoDB ObjectId as a 24-character hex string. */
export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

/** One interest of the fixed list (INT-01, plan 14 I1). */
export const interestSlugSchema = z.enum(INTEREST_SLUGS);

/** Email: trimmed, lowercased, max 254 characters. */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email('Invalid email'));

/** Password: 8–128 characters with at least one letter and one digit. Never transformed. */
export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a number');

/** Person or business contact name, 2–100 characters. */
export const personNameSchema = z.string().trim().min(2).max(100);

/**
 * Indian mobile number. Accepts 9876543210, +91 98765 43210, +91-98765-43210, 09876543210 and
 * 919876543210; outputs +919876543210. Must start with 6–9.
 */
export const indianMobileSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, ''))
  .transform((value) => {
    if (/^\+91\d{10}$/.test(value)) return value.slice(3);
    if (/^91\d{10}$/.test(value)) return value.slice(2);
    if (/^0\d{10}$/.test(value)) return value.slice(1);
    return value;
  })
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Invalid Indian mobile number'))
  .transform((digits) => `+91${digits}`);

/** Indian pincode: 6 digits, first digit 1–9. */
export const pincodeSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d{5}$/, 'Invalid pincode');

/** GSTIN: pattern, valid state code (01–38 from our list) and checksum. */
export const gstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN format')
  .refine((value) => isValidGstStateCode(value.slice(0, 2)), 'Invalid GSTIN state code')
  .refine(isValidGstinChecksum, 'Invalid GSTIN checksum');

/** PAN holder types allowed as the 4th character (P person, C company, H HUF, F firm, …). */
export const PAN_HOLDER_TYPES = ['P', 'C', 'H', 'F', 'A', 'T', 'B', 'L', 'J', 'G'] as const;

/** PAN: AAAAA9999A with a valid holder type as the 4th character. */
export const panSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Invalid PAN format')
  .refine(
    (value) => (PAN_HOLDER_TYPES as readonly string[]).includes(value.charAt(3)),
    'Invalid PAN holder type',
  );

/** IFSC: 4 letters, a zero, then 6 letters or digits. */
export const ifscSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Invalid IFSC');

/** UPI ID: name@bank. */
export const upiIdSchema = z
  .string()
  .trim()
  .regex(/^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/, 'Invalid UPI ID');

/** https URL, max 2,048 characters. */
export const httpsUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .pipe(z.url({ protocol: /^https$/, error: 'Must be a valid https URL' }));

/**
 * An optional text field as forms send it: blank (or only spaces) means "not given". Without this,
 * `schema.optional()` rejects the empty string an untouched form input holds.
 */
export const blankAsUndefined = <T extends z.ZodType<unknown, string>>(schema: T) =>
  z
    .string()
    .optional()
    .transform((value) => (value?.trim() ? value : undefined))
    .pipe(schema.optional());

const HOSTNAME_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * Website domain. Normalises 'https://www.Example.com:8080/path?x=1' to 'example.com'.
 * Only a leading 'www.' is removed. Rejects IP addresses, localhost and names without a dot.
 */
export const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) =>
    value
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '')
      .replace(/^www\./, '')
      .replace(/\.$/, ''),
  )
  .refine((value) => value.length > 0 && value.length <= 253, 'Invalid domain')
  .refine((value) => !/^\d{1,3}(\.\d{1,3}){3}$/.test(value), 'IP addresses are not allowed')
  .refine((value) => !value.includes(':') && !value.startsWith('['), 'IP addresses are not allowed')
  .refine((value) => value !== 'localhost', 'localhost is not allowed')
  .refine((value) => value.includes('.'), 'Domain must contain a dot')
  .refine(
    (value) => value.split('.').every((label) => HOSTNAME_LABEL.test(label)),
    'Invalid domain',
  )
  .refine((value) => /[a-z]/.test(value.split('.').at(-1) as string), 'Invalid top-level domain');

/** Money in whole paise (integer, ≥ 0). */
export const paiseSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Percentage in basis points: 0–10,000 (30% = 3,000). */
export const percentBpsSchema = z.number().int().min(0).max(10_000);

/** Calendar date as YYYY-MM-DD. */
export const isoDateSchema = z.iso.date();

/** ISO 8601 date-time with a timezone offset or Z. */
export const isoDateTimeSchema = z.iso.datetime({ offset: true });

/** Date range of at most 366 days, with from ≤ to. */
export const dateRangeSchema = z
  .object({ from: isoDateSchema, to: isoDateSchema })
  .refine((range) => range.from <= range.to, {
    message: '`from` must be on or before `to`',
    path: ['from'],
  })
  .refine((range) => (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 <= 365, {
    message: 'Date range can be at most 366 days',
    path: ['to'],
  });
