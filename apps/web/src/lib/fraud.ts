import type { InvalidTrafficReason } from '@adspherio/shared';

/** Why events were marked invalid, in words (FRD-01; plan 15 F1 adds the app reasons). */
export const INVALID_REASON_LABELS: Record<InvalidTrafficReason, string> = {
  invalid_token: 'Bad ad token',
  expired_token: 'Expired ad token',
  duplicate: 'Sent twice',
  bot_user_agent: 'Known bot',
  headless_browser: 'Headless browser',
  datacenter_ip: 'Data-centre IP',
  blocked_ip: 'Blocked IP',
  ip_rate_limit: 'Too many from one IP',
  click_without_impression: 'Click without a view',
  click_too_fast: 'Click too fast',
  repeated_click: 'Repeated click',
  domain_mismatch: 'Ad on another domain',
  publisher_self_traffic: 'Publisher’s own traffic',
  view_without_impression: 'View without an impression',
  event_too_fast: 'Too fast to be real',
  admin_reversal: 'Reversed by an admin',
  app_mismatch: 'App or install does not match',
  emulator: 'Emulator',
  rooted_device: 'Rooted or jailbroken phone',
  install_rate_limit: 'Too many from one app install',
  interstitial_too_often: 'Interstitial shown too often',
};

export const reasonLabel = (reason: string) =>
  INVALID_REASON_LABELS[reason as InvalidTrafficReason] ?? reason.replace(/_/g, ' ');
