import { webEnv } from '@/config/env';

/** A page on the public website adspherio.com (plan 08), for example `siteUrl('/legal/terms')`. */
export const siteUrl = (path = '/'): string => `${webEnv.VITE_PUBLIC_SITE_URL}${path}`;

/** The legal texts live on the website; the app links there. */
export const SITE_LEGAL = {
  terms: siteUrl('/legal/terms'),
  privacy: siteUrl('/legal/privacy'),
  adPolicy: siteUrl('/legal/ad-content-policy'),
} as const;
