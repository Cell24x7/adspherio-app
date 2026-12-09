import { describe, expect, it } from 'vitest';

import { parseEnv } from '@/config/env';

const valid = {
  NODE_ENV: 'test',
  APP_ENV: 'test',
  PORT: '4100',
  LOG_LEVEL: 'silent',
  API_PUBLIC_URL: 'http://localhost:4100',
  WEB_APP_URL: 'http://localhost:5173',
  CORS_ORIGINS: 'http://localhost:5173, https://app.adspherio.com',
  TRUST_PROXY: '0',
  MONGODB_URI: 'mongodb://localhost:27017/adspherio_test?directConnection=true',
  REDIS_URL: 'redis://localhost:6379',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  S3_FORCE_PATH_STYLE: 'true',
  S3_BUCKET_PUBLIC: 'adspherio-public',
  S3_BUCKET_PRIVATE: 'adspherio-private',
  PUBLIC_ASSETS_URL: 'http://localhost:9000/adspherio-public/',
  EMAIL_PROVIDER: 'smtp',
  EMAIL_FROM: 'Adspherio <no-reply@adspherio.com>',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1026',
  SUPPORT_EMAIL: 'support@adspherio.com',
  SUPPORT_PHONE: '+91 00000 00000',
  DATA_ENCRYPTION_KEY: 'test-only-data-encryption-key-not-a-secret-0123456789',
  JWT_ACCESS_SECRET: 'test-only-jwt-access-secret-not-a-secret-0123456789',
  AD_TOKEN_SECRET: 'test-only-ad-token-secret-not-a-secret-0123456789',
};

describe('parseEnv', () => {
  it('parses a valid environment', () => {
    const result = parseEnv(valid);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.PORT).toBe(4100);
      expect(Object.isFrozen(result.env)).toBe(true);
    }
  });

  it('splits CORS_ORIGINS into a trimmed list', () => {
    const result = parseEnv(valid);
    expect(result.ok && result.env.CORS_ORIGINS).toEqual([
      'http://localhost:5173',
      'https://app.adspherio.com',
    ]);
  });

  it('reports a missing MONGODB_URI by name without leaking values', () => {
    const { MONGODB_URI: _removed, ...rest } = valid;
    const result = parseEnv(rest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.some((p) => p.startsWith('MONGODB_URI'))).toBe(true);
      expect(result.problems.join(' ')).not.toContain('localhost:5173');
    }
  });

  it('requires RESEND_API_KEY only for the resend provider', () => {
    expect(parseEnv({ ...valid, EMAIL_PROVIDER: 'resend' }).ok).toBe(false);
    expect(parseEnv({ ...valid, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_x' }).ok).toBe(true);
    const { SMTP_HOST: _host, ...noSmtp } = valid;
    expect(parseEnv(noSmtp).ok).toBe(false);
  });

  it('parses booleans and trims the public assets URL', () => {
    const result = parseEnv(valid);
    expect(result.ok && result.env.S3_FORCE_PATH_STYLE).toBe(true);
    expect(result.ok && result.env.PUBLIC_ASSETS_URL).toBe(
      'http://localhost:9000/adspherio-public',
    );
  });

  it('requires job dashboard credentials locally', () => {
    expect(parseEnv({ ...valid, APP_ENV: 'local' }).ok).toBe(false);
    expect(
      parseEnv({
        ...valid,
        APP_ENV: 'local',
        BULL_BOARD_USER: 'admin',
        BULL_BOARD_PASSWORD: 'longenough',
      }).ok,
    ).toBe(true);
  });

  it('requires a long DATA_ENCRYPTION_KEY and never prints it', () => {
    const { DATA_ENCRYPTION_KEY: _key, ...withoutKey } = valid;
    const missing = parseEnv(withoutKey);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problems.join()).toContain('DATA_ENCRYPTION_KEY');
    const short = parseEnv({ ...valid, DATA_ENCRYPTION_KEY: 'too-short-secret' });
    expect(short.ok).toBe(false);
    if (!short.ok) {
      expect(short.problems.join()).toContain('at least 32 characters');
      expect(short.problems.join()).not.toContain('too-short-secret');
    }
  });

  it('allows the local site-check origin only when APP_ENV=local', () => {
    const origin = { SITE_CHECK_DEV_ORIGIN: 'http://127.0.0.1:4599' };
    const local = { APP_ENV: 'local', BULL_BOARD_USER: 'admin', BULL_BOARD_PASSWORD: 'longenough' };
    expect(parseEnv({ ...valid, ...origin, ...local }).ok).toBe(true);
    expect(parseEnv({ ...valid, ...origin }).ok).toBe(false);
    expect(parseEnv({ ...valid, ...origin, APP_ENV: 'production' }).ok).toBe(false);
  });

  it('accepts optional seed admin values', () => {
    const result = parseEnv({
      ...valid,
      SEED_ADMIN_EMAIL: 'root@example.com',
      SEED_ADMIN_PASSWORD: '',
    });
    expect(result.ok && result.env.SEED_ADMIN_EMAIL).toBe('root@example.com');
    expect(parseEnv({ ...valid, SEED_ADMIN_EMAIL: 'not-an-email' }).ok).toBe(false);
  });

  it('needs Razorpay keys for the razorpay provider, and razorpay outside local/test', () => {
    const razorpay = parseEnv({ ...valid, PAYMENTS_PROVIDER: 'razorpay' });
    expect(razorpay.ok).toBe(false);
    if (!razorpay.ok) expect(razorpay.problems.join()).toContain('RAZORPAY_KEY_SECRET');
    const withKeys = parseEnv({
      ...valid,
      PAYMENTS_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_test_abc123',
      RAZORPAY_KEY_SECRET: 'secret-0123456789', // gitleaks:allow (fake test value)
      RAZORPAY_WEBHOOK_SECRET: 'hook-0123456789',
    });
    expect(withKeys.ok).toBe(true);
    const staging = parseEnv({
      ...valid,
      APP_ENV: 'staging',
      SENTRY_DSN: 'https://k@o1.ingest.sentry.io/1',
      METRICS_TOKEN: 'x'.repeat(20),
      AUTH_COOKIE_SECURE: 'true',
    });
    expect(staging.ok).toBe(false);
    if (!staging.ok) expect(staging.problems.join()).toContain('PAYMENTS_PROVIDER');
  });

  it('rejects a non-mongodb URI', () => {
    const result = parseEnv({ ...valid, MONGODB_URI: 'postgres://x' });
    expect(result.ok).toBe(false);
  });

  it('requires SENTRY_DSN and METRICS_TOKEN in staging and production only', () => {
    for (const appEnv of ['staging', 'production']) {
      const result = parseEnv({ ...valid, APP_ENV: appEnv });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.problems).toEqual(
          expect.arrayContaining([
            expect.stringContaining('SENTRY_DSN'),
            expect.stringContaining('METRICS_TOKEN'),
          ]),
        );
      }
      expect(
        parseEnv({
          ...valid,
          APP_ENV: appEnv,
          SENTRY_DSN: 'https://key@o1.ingest.sentry.io/1',
          METRICS_TOKEN: 'a-long-metrics-token-123',
          PAYMENTS_PROVIDER: 'razorpay',
          RAZORPAY_KEY_ID: appEnv === 'production' ? 'rzp_live_abc123' : 'rzp_test_abc123',
          RAZORPAY_KEY_SECRET: 'secret-0123456789', // gitleaks:allow (fake test value)
          RAZORPAY_WEBHOOK_SECRET: 'hook-0123456789',
        }).ok,
      ).toBe(true);
    }
    expect(parseEnv({ ...valid, SENTRY_DSN: '', METRICS_TOKEN: '' }).ok).toBe(true);
    expect(parseEnv({ ...valid, METRICS_TOKEN: 'short' }).ok).toBe(false);
  });

  it('uses RENDER_GIT_COMMIT as GIT_SHA when GIT_SHA is not set', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const fromRender = parseEnv({ ...valid, RENDER_GIT_COMMIT: sha });
    expect(fromRender.ok && fromRender.env.GIT_SHA).toBe(sha);
    const explicit = parseEnv({ ...valid, GIT_SHA: 'abc1234', RENDER_GIT_COMMIT: sha });
    expect(explicit.ok && explicit.env.GIT_SHA).toBe('abc1234');
    expect(parseEnv({ ...valid, GIT_SHA: 'not a sha' }).ok).toBe(false);
  });
});
