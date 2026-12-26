import { z } from 'zod';

import { AD_SIZES } from '../constants/adSizes';

import { objectIdSchema } from './common';

/**
 * Auto ads (plan 19): the publisher adds only the site script, once. The script itself makes the
 * ad spaces on the page; where they go is decided by the super admin per website (with sensible
 * defaults), and which ad fills them by the auction and the placement rules.
 *
 * Positions:
 * - `in_content`: after paragraph N of the page's main content (`article`, `main`, or the body)
 * - `end_of_content`: at the end of the main content, before the footer
 * - `anchor_bottom`: a slim banner fixed to the bottom of the screen, with a close button
 * - `before_selector` / `after_selector`: before or after the first element matching a CSS
 *   selector the super admin types (for example `.hero` or `#tours`)
 */
export const AUTO_AD_POSITIONS = [
  'in_content',
  'end_of_content',
  'anchor_bottom',
  'before_selector',
  'after_selector',
] as const;
export const AutoAdPositionSchema = z.enum(AUTO_AD_POSITIONS);
export type AutoAdPosition = z.infer<typeof AutoAdPositionSchema>;

export const AUTO_AD_POSITION_LABELS: Record<AutoAdPosition, string> = {
  in_content: 'Inside the content (after a paragraph)',
  end_of_content: 'End of the content',
  anchor_bottom: 'Bottom of the screen (sticky)',
  before_selector: 'Before an element',
  after_selector: 'After an element',
};

/** Web banner sizes the auto spaces may use (no app-only interstitial sizes). */
export const AUTO_AD_SIZE_KEYS = AD_SIZES.filter((size) => !('appOnly' in size)).map(
  (size) => size.key,
) as [string, ...string[]];

/**
 * A CSS selector for `before_selector` / `after_selector`: plain selectors only (tags, ids,
 * classes, attributes, combinators), no braces, semicolons or HTML.
 */
export const autoAdSelectorSchema = z
  .string()
  .trim()
  .min(1, 'Enter a CSS selector, for example .hero')
  .max(200)
  .regex(/^[A-Za-z0-9_\-.#\s>+~:()[\]="'*,^$|]+$/, 'Use a plain CSS selector, for example #tours');

export const autoAdSlotRequestSchema = z
  .strictObject({
    /** Existing auto space (its ad unit id); missing = a new one. */
    id: objectIdSchema.optional(),
    name: z.string().trim().min(2, 'Give it a name').max(100),
    position: AutoAdPositionSchema,
    /** `in_content` only: after this paragraph (1 = the first). */
    paragraph: z.number().int().min(1).max(50).nullish(),
    /** `before_selector` / `after_selector` only. */
    selector: autoAdSelectorSchema.nullish(),
    sizes: z.array(z.enum(AUTO_AD_SIZE_KEYS)).min(1, 'Choose at least one size').max(10),
    active: z.boolean().default(true),
  })
  .superRefine((slot, ctx) => {
    if (slot.position === 'in_content' && (slot.paragraph ?? null) === null)
      ctx.addIssue({
        code: 'custom',
        path: ['paragraph'],
        message: 'Choose after which paragraph',
      });
    if (
      (slot.position === 'before_selector' || slot.position === 'after_selector') &&
      !slot.selector
    )
      ctx.addIssue({
        code: 'custom',
        path: ['selector'],
        message: 'Enter a CSS selector, for example .hero',
      });
  });
export type AutoAdSlotRequest = z.input<typeof autoAdSlotRequestSchema>;

/** PUT /admin/sites/:id/auto-ads: the whole auto ads setup of a website. */
export const autoAdsRequestSchema = z
  .strictObject({
    enabled: z.boolean(),
    slots: z.array(autoAdSlotRequestSchema).max(20),
  })
  .superRefine((value, ctx) => {
    const anchors = value.slots.filter((slot) => slot.position === 'anchor_bottom');
    if (anchors.length > 1)
      ctx.addIssue({
        code: 'custom',
        path: ['slots'],
        message: 'A page can have only one bottom anchor',
      });
  });
export type AutoAdsRequest = z.input<typeof autoAdsRequestSchema>;

export const autoAdSlotInfoSchema = z.object({
  id: z.string(),
  /** Goes into the tag's `data-unit` (shown for support; publishers never paste it). */
  publicId: z.string(),
  name: z.string(),
  position: AutoAdPositionSchema,
  paragraph: z.number().nullable(),
  selector: z.string().nullable(),
  sizes: z.array(z.string()),
  active: z.boolean(),
});
export type AutoAdSlotInfo = z.infer<typeof autoAdSlotInfoSchema>;

export const autoAdsInfoSchema = z.object({
  siteId: z.string(),
  enabled: z.boolean(),
  slots: z.array(autoAdSlotInfoSchema),
  /** The one line the publisher adds inside `<head>` (null for apps). */
  siteScript: z.string().nullable(),
});
export type AutoAdsInfo = z.infer<typeof autoAdsInfoSchema>;

/** GET /ad/v1/auto?s=<site public id>: what the tag places (short keys, like the ad request). */
export const autoAdsAnswerSchema = z.object({
  slots: z.array(
    z.object({
      /** Unit public id. */
      u: z.string(),
      /** Position. */
      p: AutoAdPositionSchema,
      /** Paragraph (`in_content`). */
      n: z.number().optional(),
      /** Selector (`before_selector` / `after_selector`). */
      sel: z.string().optional(),
    }),
  ),
});
export type AutoAdsAnswer = z.infer<typeof autoAdsAnswerSchema>;
