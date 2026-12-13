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
  /**
   * Apps (plan 15 R15): an app's token sent through the web tag's endpoints, a web token sent
   * through the SDK's, or another bundle or install than the ad was served to.
   */
  AppMismatch: 'app_mismatch',
  /** An emulator, while the fraud setting `blockEmulators` is on (plan 15 F2). */
  Emulator: 'emulator',
  /** A rooted or jailbroken phone, only while `blockRootedDevices` is on (plan 15 F4). */
  RootedDevice: 'rooted_device',
  /** More clicks from one app install in an hour than `maxClicksPerInstallPerHour` (F3). */
  InstallRateLimit: 'install_rate_limit',
  /** An interstitial shown sooner after the last one than the unit allows (plan 15 R13). */
  InterstitialTooOften: 'interstitial_too_often',
} as const;
export type InvalidTrafficReason = (typeof InvalidTrafficReason)[keyof typeof InvalidTrafficReason];
export const InvalidTrafficReasonSchema = z.enum(InvalidTrafficReason);
