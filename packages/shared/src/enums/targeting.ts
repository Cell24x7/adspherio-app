import { z } from 'zod';

/** Visitor device type. */
export const DeviceType = {
  Mobile: 'mobile',
  Tablet: 'tablet',
  Desktop: 'desktop',
  Other: 'other',
} as const;
export type DeviceType = (typeof DeviceType)[keyof typeof DeviceType];
export const DeviceTypeSchema = z.enum(DeviceType);

/** Visitor operating system. */
export const OperatingSystem = {
  Android: 'android',
  Ios: 'ios',
  Windows: 'windows',
  Macos: 'macos',
  Other: 'other',
} as const;
export type OperatingSystem = (typeof OperatingSystem)[keyof typeof OperatingSystem];
export const OperatingSystemSchema = z.enum(OperatingSystem);

/** Location targeting levels. */
export const GeoLevel = {
  Country: 'country',
  State: 'state',
  City: 'city',
  Pincode: 'pincode',
  Radius: 'radius',
} as const;
export type GeoLevel = (typeof GeoLevel)[keyof typeof GeoLevel];
export const GeoLevelSchema = z.enum(GeoLevel);
