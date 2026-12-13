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

/**
 * Where a video unit plays (VST-01, plan 14 V1): `outstream` in the page (the tag's player), or
 * `instream` before or during the publisher's own video, through a VAST tag in their player. A
 * video unit saved without it is outstream.
 */
export const VideoPlacement = {
  Outstream: 'outstream',
  Instream: 'instream',
} as const;
export type VideoPlacement = (typeof VideoPlacement)[keyof typeof VideoPlacement];
export const VideoPlacementSchema = z.enum(VideoPlacement);

/** When an in-stream ad plays in the publisher's video (V1). */
export const InstreamPosition = {
  PreRoll: 'pre_roll',
  MidRoll: 'mid_roll',
} as const;
export type InstreamPosition = (typeof InstreamPosition)[keyof typeof InstreamPosition];
export const InstreamPositionSchema = z.enum(InstreamPosition);

/** Kind of ad unit, for reports (plan 14 V21): video is split by where it plays. */
export const UnitType = {
  Banner: 'banner',
  Native: 'native',
  VideoOutstream: 'video_outstream',
  VideoInstream: 'video_instream',
  /** Full-screen app units, image or video (plan 15 U3, U7). */
  Interstitial: 'interstitial',
} as const;
export type UnitType = (typeof UnitType)[keyof typeof UnitType];
export const UnitTypeSchema = z.enum(UnitType);

/**
 * The kind of a unit from its format and video placement (missing placement = outstream). An app
 * unit with interstitial settings is an interstitial, whatever its format (plan 15 U7).
 */
export function unitTypeOf(
  format: string,
  videoPlacement?: string | null,
  interstitial?: unknown,
): UnitType | 'unknown' {
  if (interstitial && (format === 'banner' || format === 'video')) return UnitType.Interstitial;
  if (format === 'banner') return UnitType.Banner;
  if (format === 'native') return UnitType.Native;
  if (format === 'video')
    return videoPlacement === VideoPlacement.Instream
      ? UnitType.VideoInstream
      : UnitType.VideoOutstream;
  return 'unknown';
}
