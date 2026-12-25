/**
 * The ONLY file allowed to read `process.env` (enforced by ESLint).
 *
 * Variables are added by the task that first needs them:
 * - GEO:    MaxMind licence key
 * Rule: every new variable goes into this schema AND apps/api/.env.example in the same commit.
 */
import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

/** A numeric Meta object id (business, page, Instagram account, pixel, …). */
const numericId = z.string().regex(/^\d{5,30}$/, 'must be a numeric id');

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'test', 'staging', 'production']).default('local'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  /**
   * What this API process serves (plan 11 H8): `all` (default), `app` (the web app's /api/v1 and
   * webhooks) or `ads` (only the ad server /ad/v1). Lets the ad server scale on its own later.
   */
  API_ROLE: z.enum(['all', 'app', 'ads']).default('all'),
  /**
   * Also run the background worker (queued emails, spend batch, schedules) inside this API
   * process. Unset = on when API_ROLE is `all`, so a server that only runs `pnpm start` still
   * sends emails. Running a separate `start:worker` as well is safe (BullMQ locks each job).
   */
  RUN_WORKERS_IN_API: booleanString.optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_PUBLIC_URL: z.url(),
  /** Public origin of the ad server (`ads.` domain, SRV-01). Empty = API_PUBLIC_URL. */
  AD_SERVER_URL: z.url().optional(),
  WEB_APP_URL: z.url(),
  CORS_ORIGINS: z
    .string()
    .min(1)
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url()).min(1)),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  MONGODB_URI: z
    .string()
    .regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// or mongodb+srv:// URI'),

  // FND-06: Redis, queues and the job dashboard
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL'),
  BULL_BOARD_USER: z.string().min(1).optional(),
  BULL_BOARD_PASSWORD: z.string().min(8).optional(),

  // FND-07: S3-compatible storage (RustFS locally, Cloudflare R2 in staging/production)
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1).default('auto'),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: booleanString.default(false),
  S3_BUCKET_PUBLIC: z.string().min(3),
  S3_BUCKET_PRIVATE: z.string().min(3),
  PUBLIC_ASSETS_URL: z.url().transform((value) => value.replace(/\/+$/, '')),

  // FND-08: email
  EMAIL_PROVIDER: z.enum(['smtp', 'resend']).default('smtp'),
  EMAIL_FROM: z.string().min(3),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  SUPPORT_EMAIL: z.email(),
  SUPPORT_PHONE: z.string().min(5),

  // FND-11: monitoring
  /** Sentry DSN (project adspherio-api). Empty = Sentry off. Required in staging and production. */
  SENTRY_DSN: z.url().optional(),
  /** Bearer token for GET /metrics and the debug-error endpoint. Required in staging and production. */
  METRICS_TOKEN: z.string().min(16).optional(),
  /** Git commit of this build, used as the Sentry release. Falls back to Render's RENDER_GIT_COMMIT. */
  GIT_SHA: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/i, 'must be a git commit SHA')
    .optional(),
  /** Better Stack heartbeat URL, pinged by the system.heartbeat job. Empty = no ping. */
  HEARTBEAT_URL: z.url().optional(),

  // DB-01: field encryption (KYC) and keyed hashes (PAN, IP). Create with `pnpm gen:secret`.
  // Changing it makes stored encrypted fields unreadable: rotate with a re-encrypt migration.
  DATA_ENCRYPTION_KEY: z.string().min(32, 'must be at least 32 characters (pnpm gen:secret)'),

  // AUTH-02: access tokens (JWT HS256) and the refresh cookie
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters (pnpm gen:secret)'),
  // SRV-05: HMAC key of the signed ad tokens (impressions, clicks, video events)
  AD_TOKEN_SECRET: z.string().min(32, 'must be at least 32 characters (pnpm gen:secret)'),
  /**
   * Plan 14 review L5: VAST answers say why they are empty (`X-Adspherio-Reason`) for every
   * request, not only for the setup reasons of test requests. For local debugging only.
   */
  AD_DEBUG_REASONS: booleanString.default(false),
  /** Secure flag on the refresh cookie. Only `false` locally over http; forced on in staging/production. */
  AUTH_COOKIE_SECURE: booleanString.default(true),

  // WAL-02: payments. `test` is a fake gateway for local development and tests only.
  PAYMENTS_PROVIDER: z.enum(['razorpay', 'test']).default('test'),
  RAZORPAY_KEY_ID: z
    .string()
    .regex(/^rzp_(test|live)_\w+$/, 'must look like rzp_test_… or rzp_live_…')
    .optional(),
  RAZORPAY_KEY_SECRET: z.string().min(10).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(10).optional(),

  // PUB-02/PUB-04: publisher tag and ads.txt
  /** Ad system domain in the ads.txt line publishers add. */
  ADS_TXT_DOMAIN: z
    .string()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)
    .default('adspherio.com'),
  /**
   * Local development only: send every website check (verification page, HTML file, ads.txt) to
   * this origin instead of the real website, so a local test server can answer. Refused outside
   * APP_ENV=local.
   */
  SITE_CHECK_DEV_ORIGIN: z.url().optional(),
  /**
   * Local development only (plan 15 P5): send every store lookup (iTunes Lookup, the App Store and
   * Google Play pages, store icons) to this origin, path and query kept, so fixture pages can
   * answer. Refused outside APP_ENV=local.
   */
  STORE_LOOKUP_DEV_ORIGIN: z.url().optional(),
  /** Video checks, posters and 720p copies (CRE-02, plan 06 A6). Default: found on the PATH. */
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
  /** MaxMind GeoLite2 City database file (GEO-02). Empty = every IP lookup returns "unknown". */
  GEOIP_DB_PATH: z.string().min(1).optional(),
  /** Free GeoLite2 licence key, used by `geo:download-ip` and the weekly refresh job. */
  MAXMIND_LICENSE_KEY: z.string().min(1).optional(),
  /** MaxMind account id: with it the newer download URL (basic auth) is used. */
  MAXMIND_ACCOUNT_ID: z.string().regex(/^\d+$/).optional(),

  // Plan 08: the public website (adspherio.com)
  /** Website origin: contact form CORS and the redirect after a form post. */
  PUBLIC_SITE_URL: z
    .url()
    .default('https://adspherio.com')
    .transform((value) => value.replace(/\/+$/, '')),
  /** Cloudflare Turnstile secret for the contact form. Empty = the check is skipped (local, test). */
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),

  // M14 (plan 16 A1, A14): the AI assistant. Without a key it runs in test mode (fixed sample
  // answers); the key is only ever read here and handed to the SDK client, never logged.
  ANTHROPIC_API_KEY: z.string().min(10).optional(),
  /** Claude model for every AI feature. */
  AI_MODEL: z
    .string()
    .regex(/^[a-z0-9.-]{3,80}$/, 'must be a model id such as claude-opus-5-5')
    .default('claude-opus-5-5'),

  // M15 (plan 17 S2, S3): Instagram, Facebook and Google ads. Off by default; the business
  // setting `socialAdsEnabled` must be on too. `fake` (the default) never calls Meta or Google;
  // `live` uses the real APIs with the credentials below (only ever read here, never logged).
  SOCIAL_ADS_ENABLED: booleanString.default(false),
  SOCIAL_PROVIDER_MODE: z.enum(['fake', 'live']).default('fake'),
  META_APP_ID: z
    .string()
    .regex(/^\d{5,30}$/, 'must be the numeric Meta app id')
    .optional(),
  META_APP_SECRET: z.string().min(16).optional(),
  /** Graph / Marketing API version the Meta adapter is pinned to (plan 17 S3). */
  META_API_VERSION: z
    .string()
    .regex(/^v\d{2}\.0$/, 'must look like v27.0')
    .default('v27.0'),
  /** Adspherio's Meta Business Manager (business portfolio) id: child ad accounts live under it. */
  META_BUSINESS_ID: numericId.optional(),
  /** Adspherio's Facebook Page: the identity of the ads (object_story_spec.page_id). */
  META_PAGE_ID: numericId.optional(),
  /** Adspherio's Instagram account for Instagram placements (creative instagram_user_id). */
  META_INSTAGRAM_USER_ID: numericId.optional(),
  /** Facebook Login for Business configuration id; without it the classic `scope` login is used. */
  META_LOGIN_CONFIG_ID: numericId.optional(),
  /** Meta pixel for the "leads" objective (OUTCOME_LEADS needs pixel_id + custom_event_type). */
  META_PIXEL_ID: numericId.optional(),
  /** Payment method id attached to new child ad accounts (funding_id); optional. */
  META_FUNDING_ID: numericId.optional(),
  GOOGLE_ADS_CLIENT_ID: z.string().min(10).optional(),
  GOOGLE_ADS_CLIENT_SECRET: z.string().min(10).optional(),
  /**
   * Legacy: Google sunset developer tokens on 2026-09-09 (access now follows the Cloud project
   * of the OAuth client). Sent as the `developer-token` header only when set; leave it empty.
   */
  GOOGLE_ADS_DEVELOPER_TOKEN: z.string().min(10).optional(),
  /** Google Ads API version the Google adapter is pinned to (plan 17 S3). */
  GOOGLE_ADS_API_VERSION: z
    .string()
    .regex(/^v\d{2}$/, 'must look like v26')
    .default('v26'),
  /** Adspherio's Google Ads manager (MCC) customer id, 10 digits without dashes. */
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: z
    .string()
    .regex(/^\d{10}$/, 'must be 10 digits without dashes')
    .optional(),

  // DB-03: first super admin (only read by `db:seed:admin`; leave empty to be asked)
  SEED_ADMIN_EMAIL: z.email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(8).optional(),
});

export const envSchema = baseSchema.superRefine((value, ctx) => {
  if (value.EMAIL_PROVIDER === 'resend' && !value.RESEND_API_KEY) {
    ctx.addIssue({
      code: 'custom',
      path: ['RESEND_API_KEY'],
      message: 'required when EMAIL_PROVIDER=resend',
    });
  }
  if (value.EMAIL_PROVIDER === 'smtp') {
    for (const key of ['SMTP_HOST', 'SMTP_PORT'] as const) {
      if (!value[key]) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'required when EMAIL_PROVIDER=smtp' });
      }
    }
  }
  if (value.SITE_CHECK_DEV_ORIGIN && value.APP_ENV !== 'local') {
    ctx.addIssue({
      code: 'custom',
      path: ['SITE_CHECK_DEV_ORIGIN'],
      message: 'only allowed when APP_ENV=local',
    });
  }
  if (value.STORE_LOOKUP_DEV_ORIGIN && value.APP_ENV !== 'local') {
    ctx.addIssue({
      code: 'custom',
      path: ['STORE_LOOKUP_DEV_ORIGIN'],
      message: 'only allowed when APP_ENV=local',
    });
  }
  if (value.APP_ENV === 'staging' || value.APP_ENV === 'production') {
    for (const key of ['SENTRY_DSN', 'METRICS_TOKEN'] as const) {
      if (!value[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `required when APP_ENV=${value.APP_ENV}`,
        });
      }
    }
  }
  if (
    (value.APP_ENV === 'staging' || value.APP_ENV === 'production') &&
    !value.AUTH_COOKIE_SECURE
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['AUTH_COOKIE_SECURE'],
      message: `must be true when APP_ENV=${value.APP_ENV}`,
    });
  }
  if (value.PAYMENTS_PROVIDER === 'razorpay') {
    for (const key of [
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
    ] as const) {
      if (!value[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'required when PAYMENTS_PROVIDER=razorpay',
        });
      }
    }
  }
  if (
    (value.APP_ENV === 'staging' || value.APP_ENV === 'production') &&
    value.PAYMENTS_PROVIDER !== 'razorpay'
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENTS_PROVIDER'],
      message: `must be razorpay when APP_ENV=${value.APP_ENV}`,
    });
  }
  if (value.APP_ENV === 'production' && value.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) {
    ctx.addIssue({
      code: 'custom',
      path: ['RAZORPAY_KEY_ID'],
      message: 'production needs a live key (rzp_live_…)',
    });
  }
  if (
    value.AD_TOKEN_SECRET === value.JWT_ACCESS_SECRET ||
    value.AD_TOKEN_SECRET === value.DATA_ENCRYPTION_KEY
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['AD_TOKEN_SECRET'],
      message: 'must be different from the other secrets',
    });
  }
  if (
    value.SOCIAL_ADS_ENABLED &&
    value.SOCIAL_PROVIDER_MODE === 'fake' &&
    value.APP_ENV === 'production'
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['SOCIAL_PROVIDER_MODE'],
      message: 'must be live when SOCIAL_ADS_ENABLED=true and APP_ENV=production',
    });
  }
  if (value.JWT_ACCESS_SECRET === value.DATA_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_ACCESS_SECRET'],
      message: 'must be different from DATA_ENCRYPTION_KEY',
    });
  }
  if (value.APP_ENV === 'local' && (!value.BULL_BOARD_USER || !value.BULL_BOARD_PASSWORD)) {
    ctx.addIssue({
      code: 'custom',
      path: ['BULL_BOARD_PASSWORD'],
      message: 'BULL_BOARD_USER and BULL_BOARD_PASSWORD are required locally (job dashboard)',
    });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Parses an env-like object. Returns the typed env or a list of problems (names + reasons, never values). */
export function parseEnv(
  source: Record<string, string | undefined>,
): { ok: true; env: Env } | { ok: false; problems: string[] } {
  // Empty strings in .env files mean "not set".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  // Render sets RENDER_GIT_COMMIT on every deploy; use it when GIT_SHA is not set.
  cleaned.GIT_SHA ??= cleaned.RENDER_GIT_COMMIT;
  const result = envSchema.safeParse(cleaned);
  if (result.success) return { ok: true, env: Object.freeze(result.data) };
  const problems = result.error.issues.map(
    (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
  );
  return { ok: false, problems };
}

function loadEnv(): Env {
  const result = parseEnv(process.env);
  if (!result.ok) {
    // Logger depends on env, so print directly here.
    // eslint-disable-next-line no-console
    console.error(
      'Invalid environment configuration:\n' + result.problems.map((p) => `  - ${p}`).join('\n'),
    );
    process.exit(1);
  }
  return result.env;
}

export const env: Env = loadEnv();
