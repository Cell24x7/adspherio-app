/**
 * VAST XML (VST-01, plan 14 V7, V8, V14). An in-house writer, no dependency: every text goes
 * through `xmlText` (escaped, characters XML cannot hold removed) and every URL through `xmlUrl`
 * (a CDATA section, `]]>` split). Attribute values are numbers, fixed words or escaped text.
 *
 * Elements follow the order of the IAB XSDs (4.2: `AdServingId` after `ViewableImpression`,
 * `UniversalAdId` last in `Creative`, `TrackingEvents` before `Duration` in `Linear`; 3.0: the old
 * order without the 4.x-only elements). Players read VAST by element name, so the order only
 * matters to validators.
 *
 * The landing URL is never written: ClickThrough is always our signed `/ad/v1/click` (V12).
 */

export type VastVersion = '4.2' | '3.0';

/** Tracking events of the Linear creative (both versions know all of these). */
export type VastTrackingEvent =
  | 'start'
  | 'firstQuartile'
  | 'midpoint'
  | 'thirdQuartile'
  | 'complete'
  | 'progress'
  | 'skip'
  | 'mute'
  | 'unmute';

export interface VastTracking {
  event: VastTrackingEvent;
  url: string;
  /** `progress` only: milliseconds from the start. */
  offsetMs?: number;
}

export interface VastMediaFile {
  url: string;
  mime: string;
  /** ffprobe name (`h264`, `vp8`, `vp9`); written as the RFC 6381 name players know. */
  codec: string;
  width: number;
  height: number;
  bitrateKbps: number;
  bytes: number;
}

export interface VastInline {
  /** `Ad id`: our ad id (never secret). */
  adId: string;
  /** `AdServingId` (4.2): the impression id, unique per answer. */
  servingId: string;
  title: string;
  advertiser: string | null;
  durationMs: number;
  /** Skippable after this many seconds; null = cannot be skipped. */
  skipAfterSeconds: number | null;
  impressionUrl: string;
  errorUrl: string;
  /** Viewable (4.2 `ViewableImpression`), the same event as the 2 s `progress` tracker. */
  viewableUrl: string;
  clickThroughUrl: string;
  tracking: VastTracking[];
  media: VastMediaFile[];
}

const AD_SYSTEM = 'Adspherio';
const VAST_NAMESPACE = 'http://www.iab.com/VAST';

/**
 * Text for XML 1.0: characters XML cannot hold (controls other than tab, line feed and carriage
 * return, lone surrogates, U+FFFE/U+FFFF) are removed, so are C1 controls; then `& < > " '` are
 * escaped. Safe in element text and in quoted attributes.
 */
export function xmlText(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F￾￿]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  );
}

/**
 * A URL as a CDATA section (players expect URLs there): characters XML cannot hold and white
 * space around it removed, and `]]>` split over two sections so it can never end the section.
 */
export function xmlUrl(url: string): string {
  const clean = url
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001F\u007F-\u009F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .trim();
  return `<![CDATA[${clean.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

/** `HH:MM:SS.mmm` (xs:time and the VAST offset pattern). */
export function vastTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1_000);
  return `${pad(Math.min(hours, 99))}:${pad(minutes)}:${pad(seconds)}.${pad(total % 1_000, 3)}`;
}

/** RFC 6381 codec names for the `codec` attribute. */
const CODEC_NAMES: Record<string, string> = { h264: 'avc1', vp8: 'vp8', vp9: 'vp9' };

const root = (version: VastVersion) =>
  version === '4.2' ? `<VAST version="4.2" xmlns="${VAST_NAMESPACE}"` : '<VAST version="3.0"';

/** No ad (V14): an empty VAST document of the asked version, status 200. */
export function emptyVast(version: VastVersion = '4.2'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${root(version)}/>\n`;
}

function mediaFile(file: VastMediaFile, version: VastVersion): string {
  const attributes = [
    'delivery="progressive"',
    `type="${xmlText(file.mime)}"`,
    `width="${String(Math.round(file.width))}"`,
    `height="${String(Math.round(file.height))}"`,
    ...(CODEC_NAMES[file.codec] ? [`codec="${CODEC_NAMES[file.codec]!}"`] : []),
    ...(file.bitrateKbps > 0 ? [`bitrate="${String(Math.round(file.bitrateKbps))}"`] : []),
    'scalable="true"',
    'maintainAspectRatio="true"',
    // fileSize is a VAST 4.1+ attribute.
    ...(version === '4.2' && file.bytes > 0
      ? [`fileSize="${String(Math.round(file.bytes))}"`]
      : []),
  ];
  return `<MediaFile ${attributes.join(' ')}>${xmlUrl(file.url)}</MediaFile>`;
}

function tracking(item: VastTracking): string {
  const offset =
    item.event === 'progress' && item.offsetMs !== undefined
      ? ` offset="${vastTime(item.offsetMs)}"`
      : '';
  return `<Tracking event="${item.event}"${offset}>${xmlUrl(item.url)}</Tracking>`;
}

/** One InLine linear ad (V7); `version` 3.0 leaves out the 4.x-only elements (V8). */
export function inlineVast(ad: VastInline, version: VastVersion = '4.2'): string {
  const v4 = version === '4.2';
  const skip =
    ad.skipAfterSeconds !== null && ad.skipAfterSeconds * 1_000 < ad.durationMs
      ? ` skipoffset="${vastTime(ad.skipAfterSeconds * 1_000)}"`
      : '';
  const events = ad.tracking
    .filter((item) => item.event !== 'skip' || skip !== '')
    .map(tracking)
    .join('');
  const trackingEvents = `<TrackingEvents>${events}</TrackingEvents>`;
  const duration = `<Duration>${vastTime(ad.durationMs)}</Duration>`;
  const mediaFiles = `<MediaFiles>${ad.media.map((file) => mediaFile(file, version)).join('')}</MediaFiles>`;
  const clicks = `<VideoClicks><ClickThrough id="adspherio">${xmlUrl(ad.clickThroughUrl)}</ClickThrough></VideoClicks>`;
  const adSystem = `<AdSystem version="1.0">${AD_SYSTEM}</AdSystem>`;
  const title = `<AdTitle>${xmlText(ad.title)}</AdTitle>`;
  const advertiser = ad.advertiser ? `<Advertiser>${xmlText(ad.advertiser)}</Advertiser>` : '';
  const error = `<Error>${xmlUrl(ad.errorUrl)}</Error>`;
  const impression = `<Impression id="adspherio">${xmlUrl(ad.impressionUrl)}</Impression>`;
  const adId = xmlText(ad.adId);

  const body = v4
    ? [
        adSystem,
        error,
        impression,
        `<ViewableImpression id="adspherio"><Viewable>${xmlUrl(ad.viewableUrl)}</Viewable></ViewableImpression>`,
        `<AdServingId>${xmlText(ad.servingId)}</AdServingId>`,
        title,
        advertiser,
        `<Creatives><Creative id="${adId}" adId="${adId}" sequence="1">`,
        `<Linear${skip}>${trackingEvents}${duration}${mediaFiles}${clicks}</Linear>`,
        `<UniversalAdId idRegistry="adspherio.com">${adId}</UniversalAdId>`,
        '</Creative></Creatives>',
      ]
    : [
        adSystem,
        title,
        advertiser,
        error,
        impression,
        `<Creatives><Creative id="${adId}" AdID="${adId}" sequence="1">`,
        `<Linear${skip}>${duration}${trackingEvents}${clicks}${mediaFiles}</Linear>`,
        '</Creative></Creatives>',
      ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `${root(version)}>`,
    `<Ad id="${adId}"${v4 ? ' adType="video"' : ''}><InLine>${body.join('')}</InLine></Ad>`,
    '</VAST>',
    '',
  ].join('\n');
}
