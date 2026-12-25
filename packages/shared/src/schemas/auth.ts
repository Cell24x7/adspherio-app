import { z } from 'zod';

import { AccountRejectionReasonSchema, AccountStatusSchema } from '../enums/account';
import { RoleSchema } from '../enums/roles';
import { emailSchema, indianMobileSchema, passwordSchema, personNameSchema } from './common';

/** Token from an email link (random, base64url). */
export const linkTokenSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{20,200}$/, 'This link is not valid');

/** 6-digit authenticator code (spaces allowed while typing). */
export const totpCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/\s/g, ''))
  .pipe(z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'));

/** Backup code: 10 letters or digits, dashes and spaces ignored, any case. */
export const backupCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{10}$/, 'Enter a 10-character backup code'));

export const SIGNUP_ROLES = ['advertiser', 'publisher'] as const;

// --- AUTH-01: signup and email verification ---

/** Marketing tags kept from the first page someone saw (website plan C3). */
export const ATTRIBUTION_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
] as const;
export const ATTRIBUTION_MAX = 200;
export const ATTRIBUTION_LANDING_MAX = 500;

const attributionValue = z.string().trim().min(1).max(ATTRIBUTION_MAX);

/** Where a signup came from: UTM tags, `ref` and the first page (path) seen. */
export const signupAttributionSchema = z.strictObject({
  utm_source: attributionValue.optional(),
  utm_medium: attributionValue.optional(),
  utm_campaign: attributionValue.optional(),
  utm_term: attributionValue.optional(),
  utm_content: attributionValue.optional(),
  ref: attributionValue.optional(),
  landing: z.string().trim().min(1).max(ATTRIBUTION_LANDING_MAX).optional(),
});
export type SignupAttribution = z.infer<typeof signupAttributionSchema>;

export const signupRequestSchema = z.strictObject({
  role: z.enum(SIGNUP_ROLES),
  name: personNameSchema,
  email: emailSchema,
  phone: indianMobileSchema,
  password: passwordSchema,
  /** One checkbox: "I accept the Terms of Service and Privacy Policy". */
  acceptTerms: z.literal(true, { error: 'Please accept the Terms and Privacy Policy' }),
  attribution: signupAttributionSchema.optional(),
});
export type SignupRequest = z.input<typeof signupRequestSchema>;

export const verifyEmailRequestSchema = z.strictObject({ token: linkTokenSchema });
export const resendVerificationRequestSchema = z.strictObject({ email: emailSchema });

// --- AUTH-02: login and sessions ---

export const loginRequestSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(128),
});
export type LoginRequest = z.input<typeof loginRequestSchema>;

/** Second login step when 2FA is on: the code from the app, or one backup code. */
export const twoFactorLoginRequestSchema = z.union([
  z.strictObject({ challengeToken: z.string().min(20).max(2_000), code: totpCodeSchema }),
  z.strictObject({ challengeToken: z.string().min(20).max(2_000), backupCode: backupCodeSchema }),
]);
export type TwoFactorLoginRequest = z.input<typeof twoFactorLoginRequestSchema>;

/** The logged-in user, as the API returns it (`GET /me` and after login). */
export const meSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  role: RoleSchema,
  status: AccountStatusSchema,
  isSuperAdmin: z.boolean(),
  /** The built-in house advertiser, opened by the super admin (house ads). */
  houseAccount: z.boolean().optional(),
  emailVerified: z.boolean(),
  pendingEmail: z.string().nullable(),
  twoFactorEnabled: z.boolean(),
  /** Admin without 2FA: must set it up before anything else (AUTH-04). */
  twoFactorSetupRequired: z.boolean(),
  rejection: z
    .object({ reason: AccountRejectionReasonSchema, note: z.string().nullable(), at: z.string() })
    .nullable(),
  suspension: z.object({ reason: z.string(), at: z.string() }).nullable(),
  createdAt: z.string(),
});
export type Me = z.infer<typeof meSchema>;

export const accessTokenResponseSchema = z.object({
  accessToken: z.string(),
  /** ISO time when the access token expires. */
  expiresAt: z.string(),
});
export type AccessTokenResponse = z.infer<typeof accessTokenResponseSchema>;

export const loginResponseSchema = z.discriminatedUnion('step', [
  accessTokenResponseSchema.extend({ step: z.literal('done'), user: meSchema }),
  z.object({ step: z.literal('two_factor'), challengeToken: z.string() }),
]);
export type LoginResponse = z.infer<typeof loginResponseSchema>;

// --- AUTH-03: password reset and change ---

export const forgotPasswordRequestSchema = z.strictObject({ email: emailSchema });
export const resetPasswordRequestSchema = z.strictObject({
  token: linkTokenSchema,
  password: passwordSchema,
});
export const changePasswordRequestSchema = z
  .strictObject({
    currentPassword: z.string().min(1, 'Enter your current password').max(128),
    newPassword: passwordSchema,
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    path: ['newPassword'],
    message: 'Choose a password different from the current one',
  });
export type ChangePasswordRequest = z.input<typeof changePasswordRequestSchema>;

// --- AUTH-04: two-factor login ---

export const twoFactorSetupResponseSchema = z.object({
  /** otpauth:// URI and the same as a QR code image (data URL). */
  otpauthUrl: z.string(),
  qrCodeDataUrl: z.string(),
  /** Base32 secret, for typing into the app by hand. */
  secret: z.string(),
});
export type TwoFactorSetupResponse = z.infer<typeof twoFactorSetupResponseSchema>;

export const twoFactorConfirmRequestSchema = z.strictObject({ code: totpCodeSchema });
export const backupCodesResponseSchema = z.object({ backupCodes: z.array(z.string()) });
export const twoFactorDisableRequestSchema = z.strictObject({
  password: z.string().min(1, 'Enter your password').max(128),
  code: totpCodeSchema,
});
export const regenerateBackupCodesRequestSchema = z.strictObject({ code: totpCodeSchema });

// --- AUTH-06: admin invites ---

export const inviteAdminRequestSchema = z.strictObject({
  email: emailSchema,
  name: personNameSchema,
});
export const acceptInviteRequestSchema = z.strictObject({
  token: linkTokenSchema,
  name: personNameSchema,
  password: passwordSchema,
});
export type AcceptInviteRequest = z.input<typeof acceptInviteRequestSchema>;
