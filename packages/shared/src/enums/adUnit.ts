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

/** How a native unit lays out its ads (NAT-02, plan 14 N7). */
export const NativeLayout = {
  InFeed: 'in_feed',
  ContentRecommendation: 'content_recommendation',
  SideCard: 'side_card',
} as const;
export type NativeLayout = (typeof NativeLayout)[keyof typeof NativeLayout];
export const NativeLayoutSchema = z.enum(NativeLayout);

/** The required label on every native card (plan 14 N12). */
export const NativeLabel = {
  Sponsored: 'sponsored',
  Ad: 'ad',
} as const;
export type NativeLabel = (typeof NativeLabel)[keyof typeof NativeLabel];
export const NativeLabelSchema = z.enum(NativeLabel);
