/**
 * Ad text writer (AIA-02, plan 16 A9): 3–5 options for a native, video or banner ad from the
 * product, the offer and the landing page. Every option passes the shared field schemas and the
 * deterministic policy check; the others are dropped and the reason logged (codes only, never
 * the text). Nothing is saved: the advertiser picks and edits.
 */
import {
  AI_AD_TEXT_OPTIONS,
  AdFormat,
  AdStatus,
  AiFeature,
  NATIVE_CTAS,
  NATIVE_CTA_KEYS,
  aiBannerOptionSchema,
  aiNativeOptionSchema,
  aiVideoOptionSchema,
  nativeCtaLabel,
  type AiAdTextAnswer,
  type AiAdTextOption,
  type AiLanguage,
  type aiAdTextRequestSchema,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import { z } from 'zod';

import { logger } from '@/lib/logger';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { ownCampaign } from '@/modules/campaigns/campaign.service';

import { callAi, isTestMode, recordTestModeUsage } from './client';
import { landingPageText } from './landing';
import { admitRequest } from './limits';
import { checkPolicy, dataText } from './policy';

type Input = z.output<typeof aiAdTextRequestSchema>;

/** The answer's shape for structured output: types and enums only, per format. */
export const AD_TEXT_WIRE_SCHEMAS = {
  native: z.object({
    options: z.array(
      z.object({ headline: z.string(), body: z.string(), ctaKey: z.enum(NATIVE_CTA_KEYS) }),
    ),
  }),
  video: z.object({ options: z.array(z.object({ title: z.string(), ctaText: z.string() })) }),
  banner: z.object({ options: z.array(z.object({ headline: z.string(), line: z.string() })) }),
} as const;

const OPTION_SCHEMAS = {
  native: aiNativeOptionSchema,
  video: aiVideoOptionSchema,
  banner: aiBannerOptionSchema,
} as const;

const OPTIONS_WANTED = 4;

const FORMAT_LINES: Record<AdFormat, string> = {
  native:
    'native: headline at most 50 characters, body at most 120 characters, ctaKey from the list below',
  video: 'video: title at most 60 characters, ctaText (button text) 2 to 30 characters',
  banner: 'banner: headline at most 40 characters, line at most 60 characters (text for the image)',
};

/** The user message (A4): the server's request block, then the data blocks. */
export function adTextUserMessage(input: {
  format: AdFormat;
  language: AiLanguage;
  businessName: string | null;
  product: string;
  offer: string | undefined;
  landing: { domain: string; text: string } | null;
}): string {
  const request = [
    '<request>',
    'Task: write ad text options.',
    `Format: ${FORMAT_LINES[input.format]}`,
    `Language: ${input.language}`,
    `Options: ${String(OPTIONS_WANTED)}`,
    ...(input.format === AdFormat.Native
      ? [`Call-to-action keys: ${NATIVE_CTAS.map((cta) => `${cta.key} (${cta.label})`).join(', ')}`]
      : []),
    '</request>',
  ];
  const advertiser = [
    '<data source="advertiser">',
    ...(input.businessName ? [`Business name: ${dataText(input.businessName, 100)}`] : []),
    `Product or service: ${dataText(input.product, 200)}`,
    `Offer: ${input.offer ? dataText(input.offer, 200) : '(none given)'}`,
    '</data>',
  ];
  const landing = input.landing
    ? [
        `<data source="landing_page" site="${dataText(input.landing.domain, 100)}">`,
        dataText(input.landing.text, 6_000, { lines: true }),
        '</data>',
      ]
    : [];
  return [...request, ...advertiser, ...landing].join('\n');
}

/** Checks the options: shared field schemas, then the policy check. Logs why each one dropped. */
export function acceptOptions(
  format: AdFormat,
  raw: readonly unknown[],
  categorySlug: string | null | undefined,
): { options: AiAdTextOption[]; dropped: number } {
  const options: AiAdTextOption[] = [];
  let dropped = 0;
  for (const item of raw) {
    const parsed = OPTION_SCHEMAS[format].safeParse(item);
    if (!parsed.success) {
      dropped++;
      logger.info(
        { format, paths: parsed.error.issues.map((issue) => issue.path.join('.')) },
        'AI ad text option dropped: field check',
      );
      continue;
    }
    const value = parsed.data as Record<string, string>;
    const issues = checkPolicy(Object.values(value), { categorySlug });
    if (issues.length > 0) {
      dropped++;
      logger.info(
        { format, categories: issues.map((issue) => issue.category) },
        'AI ad text option dropped: policy check',
      );
      continue;
    }
    if (options.length >= AI_AD_TEXT_OPTIONS.max) continue;
    if (format === AdFormat.Native) {
      const native = parsed.data as z.output<typeof aiNativeOptionSchema>;
      options.push({ format: 'native', ...native, ctaLabel: nativeCtaLabel(native.ctaKey) });
    } else if (format === AdFormat.Video) {
      options.push({ format: 'video', ...(parsed.data as z.output<typeof aiVideoOptionSchema>) });
    } else {
      options.push({ format: 'banner', ...(parsed.data as z.output<typeof aiBannerOptionSchema>) });
    }
  }
  return { options, dropped };
}

// ---------------------------------------------------------------------------------------------
// Test mode samples (A1)
// ---------------------------------------------------------------------------------------------

const SAMPLES: Record<AdFormat, Record<AiLanguage, unknown[]>> = {
  native: {
    en: [
      {
        headline: 'Made fresh, delivered to your door',
        body: 'See this week’s favourites and order in a few taps.',
        ctaKey: 'order_now',
      },
      {
        headline: 'Your new local favourite',
        body: 'Good quality, fair prices and friendly service near you.',
        ctaKey: 'learn_more',
      },
      {
        headline: 'Treat yourself this weekend',
        body: 'Browse the full range and pick what you like best.',
        ctaKey: 'shop_now',
      },
    ],
    hi: [
      {
        headline: 'ताज़ा बना, सीधे आपके घर',
        body: 'इस हफ़्ते की पसंदीदा चीज़ें देखें और आसानी से ऑर्डर करें।',
        ctaKey: 'order_now',
      },
      {
        headline: 'आपके पास की नई पसंद',
        body: 'अच्छी क्वालिटी, सही दाम और अच्छी सर्विस।',
        ctaKey: 'learn_more',
      },
      { headline: 'इस वीकेंड कुछ ख़ास', body: 'पूरी रेंज देखें और अपनी पसंद चुनें।', ctaKey: 'shop_now' },
    ],
    hinglish: [
      {
        headline: 'Fresh bana, seedha aapke ghar',
        body: 'Is hafte ke favourites dekhiye aur aasani se order kijiye.',
        ctaKey: 'order_now',
      },
      {
        headline: 'Aapke paas ka naya favourite',
        body: 'Achhi quality, sahi daam aur friendly service.',
        ctaKey: 'learn_more',
      },
      {
        headline: 'Is weekend kuch khaas',
        body: 'Poori range dekhiye aur apni pasand chuniye.',
        ctaKey: 'shop_now',
      },
    ],
  },
  video: {
    en: [
      { title: 'See how it is made, fresh every day', ctaText: 'Order now' },
      { title: 'A quick look at our best sellers', ctaText: 'See the range' },
      { title: 'Why customers keep coming back', ctaText: 'Learn more' },
    ],
    hi: [
      { title: 'देखिए, हर दिन ताज़ा कैसे बनता है', ctaText: 'अभी ऑर्डर करें' },
      { title: 'हमारी सबसे पसंदीदा चीज़ें', ctaText: 'रेंज देखें' },
      { title: 'ग्राहक बार-बार क्यों आते हैं', ctaText: 'और जानें' },
    ],
    hinglish: [
      { title: 'Dekhiye, roz fresh kaise banta hai', ctaText: 'Order kijiye' },
      { title: 'Hamare best sellers ek nazar mein', ctaText: 'Range dekhiye' },
      { title: 'Customers baar baar kyun aate hain', ctaText: 'Aur jaaniye' },
    ],
  },
  banner: {
    en: [
      { headline: 'Fresh every day', line: 'Order online or visit us today' },
      { headline: 'Quality you can taste', line: 'Fair prices, friendly service' },
      { headline: 'New this week', line: 'See the full range on our site' },
    ],
    hi: [
      { headline: 'हर दिन ताज़ा', line: 'आज ही ऑनलाइन ऑर्डर करें' },
      { headline: 'क्वालिटी जो पसंद आए', line: 'सही दाम, अच्छी सर्विस' },
      { headline: 'इस हफ़्ते नया', line: 'पूरी रेंज हमारी साइट पर देखें' },
    ],
    hinglish: [
      { headline: 'Roz fresh', line: 'Aaj hi online order kijiye' },
      { headline: 'Quality jo pasand aaye', line: 'Sahi daam, achhi service' },
      { headline: 'Is hafte naya', line: 'Poori range site par dekhiye' },
    ],
  },
};

// ---------------------------------------------------------------------------------------------

const NO_SUGGESTION = {
  refused:
    'No suggestion this time. Try describing the product differently, or write the ad yourself.',
  invalid: 'No option passed the ad checks this time. Try again or write the ad yourself.',
  error: 'AI suggestions are not available right now. Try again in a few minutes.',
} as const;

/** The landing URL and category to use: the request's, else the campaign's newest ad's. */
async function landingFor(
  advertiserId: string,
  input: Input,
): Promise<{ url: string | null; categorySlug: string | null }> {
  let url = input.landingUrl ?? null;
  let categorySlug = input.categorySlug ?? null;
  if (input.campaignId) {
    const campaign = await ownCampaign(advertiserId, input.campaignId);
    if (!url || !categorySlug) {
      const ad = await AdModel.findOne({
        campaignId: campaign._id,
        status: trusted({ $ne: AdStatus.Archived }),
      })
        .sort({ createdAt: -1 })
        .select('landingUrl categorySlug')
        .lean();
      url ??= ad?.landingUrl ?? null;
      categorySlug ??= ad?.categorySlug ?? null;
    }
  }
  return { url, categorySlug };
}

export async function writeAdText(
  advertiserId: string,
  input: Input,
  now = new Date(),
): Promise<AiAdTextAnswer> {
  const { url, categorySlug } = await landingFor(advertiserId, input);
  await admitRequest(advertiserId, AiFeature.AdText, now);
  const base = { format: input.format, language: input.language };

  if (isTestMode()) {
    const { options, dropped } = acceptOptions(
      input.format,
      SAMPLES[input.format][input.language],
      categorySlug,
    );
    await recordTestModeUsage(AiFeature.AdText, advertiserId, 'advertiser', 'ok', now);
    return {
      ...base,
      testMode: true,
      result: 'ok',
      options,
      dropped,
      landingPageUsed: false,
      message: 'Test mode: these are fixed sample texts, not written for your product.',
    };
  }

  const [profile, landingText] = await Promise.all([
    AdvertiserProfileModel.findOne({ userId: new Types.ObjectId(advertiserId) })
      .select('businessName')
      .lean(),
    url ? landingPageText(url) : Promise.resolve(null),
  ]);
  let dropped = 0;
  const outcome = await callAi({
    feature: AiFeature.AdText,
    schema: AD_TEXT_WIRE_SCHEMAS[input.format],
    effort: 'low',
    maxTokens: 8_000,
    user: adTextUserMessage({
      ...base,
      businessName: profile?.businessName ?? null,
      product: input.product,
      offer: input.offer,
      landing: url && landingText ? { domain: new URL(url).hostname, text: landingText } : null,
    }),
    accountId: advertiserId,
    role: 'advertiser',
    now,
    accept: (output) => {
      const checked = acceptOptions(input.format, output.options, categorySlug);
      dropped = checked.dropped;
      return checked.options.length > 0 ? checked.options : null;
    },
  });
  if (outcome.result !== 'ok')
    return {
      ...base,
      testMode: false,
      result: 'no_suggestion',
      options: [],
      dropped,
      landingPageUsed: landingText !== null,
      message: NO_SUGGESTION[outcome.result],
    };
  return {
    ...base,
    testMode: false,
    result: 'ok',
    options: outcome.output,
    dropped,
    landingPageUsed: landingText !== null,
    message: null,
  };
}
