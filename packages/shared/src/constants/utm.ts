/**
 * UTM tags on landing URLs (CRE-01, plan 06 A5). Tags the advertiser already set are kept.
 */
export interface UtmInput {
  /** Ad format, used as utm_medium (banner or video). */
  medium: string;
  /** Campaign id, used as utm_campaign. */
  campaign: string;
}

export function addUtmTags(url: string, { medium, campaign }: UtmInput): string {
  const parsed = new URL(url);
  const tags: [string, string][] = [
    ['utm_source', 'adspherio'],
    ['utm_medium', medium],
    ['utm_campaign', campaign],
  ];
  for (const [name, value] of tags) {
    if (!parsed.searchParams.has(name)) parsed.searchParams.set(name, value);
  }
  return parsed.toString();
}

/** Host of a landing URL without a leading `www.`, lower case (for publisher domain blocks). */
export function landingDomainOf(url: string): string {
  return new URL(url).hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}
