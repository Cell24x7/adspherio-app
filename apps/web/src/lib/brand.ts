// The logo lives once in the repo (assets/brand). UI-06 adds the white and icon-only versions.
import logoUrl from '../../../../assets/brand/adspherio-logo.svg';

export const BRAND_LOGO_URL: string = logoUrl;

/** Brand colours as values, for places that cannot use Tailwind classes (charts, canvas). */
export const BRAND_COLORS = {
  blue: '#2563EB',
  navy: '#0B1F3A',
  orange: '#FF7A1A',
  lightBlue: '#EFF6FF',
  background: '#F8FAFC',
  border: '#E2E8F0',
  mutedText: '#64748B',
  success: '#16A34A',
  warning: '#D97706',
  error: '#DC2626',
  info: '#2563EB',
} as const;

/** Chart series order from the brand page: blue, then orange, then navy. */
export const CHART_COLORS = [BRAND_COLORS.blue, BRAND_COLORS.orange, BRAND_COLORS.navy] as const;
