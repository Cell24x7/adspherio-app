import { z } from 'zod';

/**
 * VITE_ values are PUBLIC: they are built into the browser bundle.
 * Never put secrets here.
 */
const webEnvSchema = z.object({
  /** API origin, e.g. https://api.adspherio.com. Empty = same origin (local dev proxy). */
  VITE_API_URL: z
    .string()
    .default('')
    .refine(
      (value) => value === '' || /^https?:\/\/[^/]+$/.test(value),
      'Must be an origin without a path',
    ),
  VITE_APP_ENV: z.enum(['local', 'test', 'staging', 'production']).default('local'),
  /** Sentry DSN of project adspherio-web. Empty = Sentry off. */
  VITE_SENTRY_DSN: z
    .union([z.literal(''), z.url()])
    .optional()
    .default(''),
  /** Git commit of this build (Sentry release). vite.config.ts fills it from CF_PAGES_COMMIT_SHA. */
  VITE_GIT_SHA: z.string().optional().default(''),
  /** Shown in the footer and on status pages (no support tickets in Phase 1). */
  VITE_SUPPORT_EMAIL: z.email().default('support@adspherio.com'),
  VITE_SUPPORT_PHONE: z.string().min(5).default('+91 00000 00000'),
  /** The public website (plan 08): legal pages, logo link and the ad information page. */
  VITE_PUBLIC_SITE_URL: z
    .url()
    .default('https://adspherio.com')
    .transform((value) => value.replace(/\/+$/, '')),
});

export type WebEnv = z.infer<typeof webEnvSchema>;

export function parseWebEnv(source: Record<string, unknown>): WebEnv {
  return webEnvSchema.parse(source);
}

export const webEnv: WebEnv = parseWebEnv(import.meta.env);
