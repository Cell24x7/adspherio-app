import { z } from 'zod';

/** Campaign lifecycle status. Allowed transitions are defined in CMP-01. */
export const CampaignStatus = {
  Draft: 'draft',
  PendingReview: 'pending_review',
  Rejected: 'rejected',
  Scheduled: 'scheduled',
  Active: 'active',
  Paused: 'paused',
  PausedByAdmin: 'paused_by_admin',
  PausedInsufficientFunds: 'paused_insufficient_funds',
  DailyBudgetReached: 'daily_budget_reached',
  Completed: 'completed',
  Stopped: 'stopped',
} as const;
export type CampaignStatus = (typeof CampaignStatus)[keyof typeof CampaignStatus];
export const CampaignStatusSchema = z.enum(CampaignStatus);

/** Where a campaign may run. */
export const PlacementType = {
  All: 'all',
  Categories: 'categories',
  Sites: 'sites',
} as const;
export type PlacementType = (typeof PlacementType)[keyof typeof PlacementType];
export const PlacementTypeSchema = z.enum(PlacementType);

/**
 * Where a campaign may show (plan 15 R18): websites, apps or both. A campaign saved without a
 * choice shows on websites only, so running campaigns never move into apps unasked.
 */
export const InventoryChannel = {
  Web: 'web',
  App: 'app',
} as const;
export type InventoryChannel = (typeof InventoryChannel)[keyof typeof InventoryChannel];
export const InventoryChannelSchema = z.enum(InventoryChannel);

/** How fast the daily budget is spent. */
export const DeliveryPacing = {
  Even: 'even',
  Asap: 'asap',
} as const;
export type DeliveryPacing = (typeof DeliveryPacing)[keyof typeof DeliveryPacing];
export const DeliveryPacingSchema = z.enum(DeliveryPacing);
