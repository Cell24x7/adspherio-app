/**
 * Device and operating system of a visitor (TGT-01, plan 06 A16), from the user agent and, when
 * the browser sends them, User-Agent Client Hints (`Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`).
 * ua-parser-js stays on the MIT 1.x line (2.x is AGPL).
 */
import { DeviceType, OperatingSystem } from '@adspherio/shared';
import { UAParser } from 'ua-parser-js';

export interface ClientHints {
  /** `?1` on mobile devices. */
  mobile?: string | undefined;
  /** For example `"Android"`, `"Windows"`, `"macOS"` (with quotes, as sent). */
  platform?: string | undefined;
}

export interface VisitorDevice {
  device: DeviceType;
  os: OperatingSystem;
}

function osFromName(name: string | undefined): OperatingSystem {
  const value = (name ?? '').toLowerCase().replace(/"/g, '');
  if (value.startsWith('android')) return OperatingSystem.Android;
  if (value === 'ios' || value.startsWith('iphone') || value.startsWith('ipad'))
    return OperatingSystem.Ios;
  if (value.startsWith('windows')) return OperatingSystem.Windows;
  if (value === 'mac os' || value === 'macos' || value === 'mac os x') return OperatingSystem.Macos;
  return OperatingSystem.Other;
}

export function parseDevice(userAgent: string, hints: ClientHints = {}): VisitorDevice {
  const result = UAParser(userAgent);
  let os = osFromName(result.os.name);
  if (os === OperatingSystem.Other && hints.platform) os = osFromName(hints.platform);

  const type = result.device.type;
  let device: DeviceType;
  if (type === 'mobile' || type === 'wearable') device = DeviceType.Mobile;
  else if (type === 'tablet') device = DeviceType.Tablet;
  else if (type === 'smarttv' || type === 'console' || type === 'embedded')
    device = DeviceType.Other;
  else if (hints.mobile === '?1') device = DeviceType.Mobile;
  // Android without "Mobile" in the user agent is a tablet.
  else if (os === OperatingSystem.Android)
    device = /mobile/i.test(userAgent) ? DeviceType.Mobile : DeviceType.Tablet;
  else if (os === OperatingSystem.Ios)
    device = /ipad/i.test(userAgent) ? DeviceType.Tablet : DeviceType.Mobile;
  else if (
    os === OperatingSystem.Windows ||
    os === OperatingSystem.Macos ||
    /linux|cros/i.test(userAgent)
  )
    device = DeviceType.Desktop;
  else device = DeviceType.Other;
  return { device, os };
}

/** Campaign choice check: an empty list means every device / system. */
export function matchesDevice(
  rules: { devices: readonly string[]; os: readonly string[] },
  visitor: VisitorDevice,
): boolean {
  return (
    (rules.devices.length === 0 || rules.devices.includes(visitor.device)) &&
    (rules.os.length === 0 || rules.os.includes(visitor.os))
  );
}
