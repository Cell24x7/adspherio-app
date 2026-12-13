import { z } from 'zod';

/** Tracked ad events. */
export const EventType = {
  AdRequest: 'ad_request',
  Served: 'served',
  Rendered: 'rendered',
  Viewable: 'viewable',
  Click: 'click',
  VideoStart: 'video_start',
  VideoQ25: 'video_q25',
  VideoQ50: 'video_q50',
  VideoQ75: 'video_q75',
  VideoComplete: 'video_complete',
  VideoView: 'video_view',
  VideoSkip: 'video_skip',
  VideoMute: 'video_mute',
  VideoUnmute: 'video_unmute',
  AdClose: 'ad_close',
  /** A sale or sign-up after an ad click (CNV-02). Never billed; copies the click's dimensions. */
  Conversion: 'conversion',
} as const;
export type EventType = (typeof EventType)[keyof typeof EventType];
export const EventTypeSchema = z.enum(EventType);

/** Why an event was marked invalid (not charged, not earned). */
export const InvalidTrafficReason = {
  InvalidToken: 'invalid_token',
  ExpiredToken: 'expired_token',
  Duplicate: 'duplicate',
  BotUserAgent: 'bot_user_agent',
  HeadlessBrowser: 'headless_browser',
  DatacenterIp: 'datacenter_ip',
  BlockedIp: 'blocked_ip',
  IpRateLimit: 'ip_rate_limit',
  ClickWithoutImpression: 'click_without_impression',
  ClickTooFast: 'click_too_fast',
  RepeatedClick: 'repeated_click',
  DomainMismatch: 'domain_mismatch',
  PublisherSelfTraffic: 'publisher_self_traffic',
  /** A viewable or a video view whose impression (`rendered`) was never accepted (plan 14 M3). */
  ViewWithoutImpression: 'view_without_impression',
  /** A viewable or a video view sooner after serving than it can happen (plan 14 M3). */
  EventTooFast: 'event_too_fast',
  /** Billed, then reversed by an admin after review (FRD-05). */
  AdminReversal: 'admin_reversal',
} as const;
export type InvalidTrafficReason = (typeof InvalidTrafficReason)[keyof typeof InvalidTrafficReason];
export const InvalidTrafficReasonSchema = z.enum(InvalidTrafficReason);
