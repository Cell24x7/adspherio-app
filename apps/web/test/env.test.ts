import { describe, expect, it } from 'vitest';

import { parseWebEnv } from '@/config/env';

describe('parseWebEnv', () => {
  it('applies defaults', () => {
    expect(parseWebEnv({})).toEqual({
      VITE_API_URL: '',
      VITE_APP_ENV: 'local',
      VITE_SENTRY_DSN: '',
      VITE_GIT_SHA: '',
      VITE_SUPPORT_EMAIL: 'support@adspherio.com',
      VITE_SUPPORT_PHONE: '+91 00000 00000',
      VITE_PUBLIC_SITE_URL: 'https://adspherio.com',
    });
  });

  it('rejects an invalid support email', () => {
    expect(() => parseWebEnv({ VITE_SUPPORT_EMAIL: 'not-an-email' })).toThrow();
  });

  it('accepts an API origin and rejects a path', () => {
    expect(parseWebEnv({ VITE_API_URL: 'https://api.adspherio.com' }).VITE_API_URL).toBe(
      'https://api.adspherio.com',
    );
    expect(() => parseWebEnv({ VITE_API_URL: 'https://api.adspherio.com/v1' })).toThrow();
  });

  it('rejects an unknown app env', () => {
    expect(() => parseWebEnv({ VITE_APP_ENV: 'qa' })).toThrow();
  });
});
