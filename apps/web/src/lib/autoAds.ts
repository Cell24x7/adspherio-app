/** Auto ads (plan 19): query keys and the text the screens show for an auto space. */
import { AUTO_AD_POSITION_LABELS, type AutoAdSlotInfo } from '@adspherio/shared';

export const autoAdsKeys = {
  admin: (siteId: string) => ['admin', 'auto-ads', siteId] as const,
  publisher: (siteId: string) => ['publisher', 'auto-ads', siteId] as const,
};

/** "Inside the content, after paragraph 2", "Before #comments", "Bottom of the screen (sticky)". */
export function positionText(
  slot: Pick<AutoAdSlotInfo, 'position' | 'paragraph' | 'selector'>,
): string {
  if (slot.position === 'in_content')
    return `Inside the content, after paragraph ${String(slot.paragraph ?? 2)}`;
  if (slot.position === 'before_selector') return `Before ${slot.selector ?? 'an element'}`;
  if (slot.position === 'after_selector') return `After ${slot.selector ?? 'an element'}`;
  return AUTO_AD_POSITION_LABELS[slot.position];
}

/** "300×250, 336×280". */
export const sizesText = (sizes: readonly string[]) =>
  sizes.map((size) => size.replace('x', '×')).join(', ');
