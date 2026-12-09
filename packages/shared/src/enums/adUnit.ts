import { z } from 'zod';

/** Publisher ad unit status. */
export const AdUnitStatus = {
  Active: 'active',
  Paused: 'paused',
  Archived: 'archived',
} as const;
export type AdUnitStatus = (typeof AdUnitStatus)[keyof typeof AdUnitStatus];
export const AdUnitStatusSchema = z.enum(AdUnitStatus);

/** Where on the page the publisher placed the unit (for reporting only). */
export const PlacementLabel = {
  Header: 'header',
  Sidebar: 'sidebar',
  InContent: 'in_content',
  Footer: 'footer',
  Other: 'other',
} as const;
export type PlacementLabel = (typeof PlacementLabel)[keyof typeof PlacementLabel];
export const PlacementLabelSchema = z.enum(PlacementLabel);

/** What the unit does when no ad is available. */
export const NoFillBehavior = {
  Collapse: 'collapse',
  FallbackHtml: 'fallback_html',
  Blank: 'blank',
} as const;
export type NoFillBehavior = (typeof NoFillBehavior)[keyof typeof NoFillBehavior];
export const NoFillBehaviorSchema = z.enum(NoFillBehavior);
