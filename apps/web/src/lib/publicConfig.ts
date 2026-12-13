import type { PublicConfig } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { webEnv } from '@/config/env';
import { apiRequest } from '@/lib/api/client';

const FALLBACK: PublicConfig = {
  supportEmail: webEnv.VITE_SUPPORT_EMAIL,
  supportPhone: webEnv.VITE_SUPPORT_PHONE,
  termsVersion: '',
  privacyVersion: '',
  minTopupPaise: 50_000,
  gstRateBps: 1_800,
  // Plan 14 S7 switches: on until the API says otherwise (the API refuses what is switched off).
  nativeAdsEnabled: true,
  // Apps (plan 15 P15): off until the API says otherwise.
  appsEnabled: false,
  instreamVideoEnabled: true,
};

/**
 * Public settings from the API (ADM-05): support contact, minimum top-up, GST rate, and the native
 * and in-stream switches (plan 14 S7).
 */
export function usePublicConfig(): PublicConfig {
  const config = useQuery({
    queryKey: ['public-config'],
    queryFn: () => apiRequest<PublicConfig>('/public/config', { auth: false }),
    staleTime: 5 * 60_000,
    meta: { silent: true },
  });
  // Missing fields (an older API) fall back to the build-time values.
  return { ...FALLBACK, ...config.data };
}
