import { z } from 'zod';

/** User roles. Stored values never change. */
export const Role = {
  Admin: 'admin',
  Advertiser: 'advertiser',
  Publisher: 'publisher',
} as const;
export type Role = (typeof Role)[keyof typeof Role];
export const RoleSchema = z.enum(Role);
