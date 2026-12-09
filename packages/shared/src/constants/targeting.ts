import type { DeviceType, OperatingSystem } from '../enums/targeting';
import type { PlacementLabel } from '../enums/adUnit';

/** Languages offered for targeting (ISO 639-1). */
export const TARGETING_LANGUAGES = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు' },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو' },
  { code: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી' },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ' },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം' },
  { code: 'or', name: 'Odia', nativeName: 'ଓଡ଼ିଆ' },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ' },
  { code: 'as', name: 'Assamese', nativeName: 'অসমীয়া' },
] as const;

export const DEVICE_LABELS = {
  mobile: 'Mobile',
  tablet: 'Tablet',
  desktop: 'Desktop',
  other: 'Other',
} as const satisfies Record<DeviceType, string>;

export const OS_LABELS = {
  android: 'Android',
  ios: 'iOS',
  windows: 'Windows',
  macos: 'Mac',
  other: 'Other',
} as const satisfies Record<OperatingSystem, string>;

export const PLACEMENT_LABELS = {
  header: 'Header',
  sidebar: 'Sidebar',
  in_content: 'In content',
  footer: 'Footer',
  other: 'Other',
} as const satisfies Record<PlacementLabel, string>;
