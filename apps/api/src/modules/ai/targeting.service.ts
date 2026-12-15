/**
 * Targeting and budget suggestions (AIA-03, plan 16 A10). The server builds every choice:
 * candidate locations from the geo data, radius options, device and hour presets, the 25
 * interests, and daily budget levels from the reach estimate and the platform's prices. The model
 * only picks from them and explains; its picks are checked against the choices, and the answer
 * carries the server's own reach estimate for them. "Apply" fills the wizard; nothing is saved.
 */
import {
  AI_BUDGET_LEVELS,
  AI_DEVICE_PRESETS,
  AI_RADIUS_OPTIONS_KM,
  AdFormat,
  AiFeature,
  AiGoal,
  CampaignStatus,
  DAY_PART_PRESETS,
  GeoLevel,
  INTERESTS,
  INTEREST_SLUGS,
  PricingModel,
  adTextSchema,
  dayPartsFromGrid,
  gridFromPreset,
  reachEstimateRequestSchema,
  type AiBudgetLevel,
  type AiBudgetOption,
  type AiDevicePreset,
  type AiHoursPreset,
  type AiTargetingAnswer,
  type AiTargetingSuggestion,
  type GeoRule,
  type InterestSlug,
  type ReachEstimate,
  type aiTargetingRequestSchema,
} from '@adspherio/shared';
import type { Model } from 'mongoose';
import { z } from 'zod';

import { badRequest } from '@/lib/errors';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { estimateReach } from '@/modules/campaigns/reach.service';
import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { GeoPincodeModel } from '@/modules/geo/geoPincode.model';
import { searchCities } from '@/modules/geo/geo.service';
import { GeoStateModel } from '@/modules/geo/geoState.model';
import { matchInterests } from '@/modules/interests/match';
import { getSettings, type SettingValues } from '@/modules/settings/settings.service';

import { AI_MAX_TOKENS, callAi, isTestMode, recordTestModeUsage } from './client';
import { admitRequest } from './limits';
import { dataText } from './policy';

type Input = z.output<typeof aiTargetingRequestSchema>;
type Business = SettingValues<'business'>;

const MAX_INTERESTS = 5;
const RADIUS_KEYS = ['none', ...AI_RADIUS_OPTIONS_KM.map(String)] as [string, ...string[]];
const HOURS_KEYS = DAY_PART_PRESETS.map((preset) => preset.key) as [
  AiHoursPreset,
  ...AiHoursPreset[],
];
const DEVICE_KEYS = AI_DEVICE_PRESETS.map((preset) => preset.key) as [
  AiDevicePreset,
  ...AiDevicePreset[],
];

/**
 * The answer's shape for structured output. Static, so the cached prefix never changes: the
 * location id is checked against this request's choices afterwards.
 */
export const TARGETING_WIRE_SCHEMA = z.object({
  locationId: z.string(),
  radiusKm: z.enum(RADIUS_KEYS),
  devicePreset: z.enum(DEVICE_KEYS),
  hoursPreset: z.enum(HOURS_KEYS),
  interests: z.array(z.enum(INTEREST_SLUGS)),
  budgetLevel: z.enum(AI_BUDGET_LEVELS),
  explanation: z.string(),
});
type Picks = z.output<typeof TARGETING_WIRE_SCHEMA>;

export interface LocationChoice {
  id: string;
  rule: GeoRule;
  point: { lat: number; lng: number } | null;
}

export interface TargetingChoices {
  locations: LocationChoice[];
  interests: InterestSlug[];
  pricingModel: PricingModel;
  bidPaise: number;
  budgets: AiBudgetOption[];
}

const pointOf = (location: { coordinates: number[] } | null | undefined) =>
  location?.coordinates.length === 2
    ? { lat: location.coordinates[1]!, lng: location.coordinates[0]! }
    : null;

async function stateChoice(stateCode: string): Promise<GeoRule | null> {
  const state = await GeoStateModel.findOne({ countryCode: 'IN', code: stateCode })
    .select('name')
    .lean();
  return state ? { level: GeoLevel.State, code: `IN-${stateCode}`, label: state.name } : null;
}

/** Candidate locations from the geo data: the pincode or city, its city and its state. */
export async function locationChoices(input: Input): Promise<LocationChoice[]> {
  const rules: { rule: GeoRule; point: LocationChoice['point'] }[] = [];
  if (input.pincode) {
    const pin = await GeoPincodeModel.findOne({ pincode: input.pincode, active: true }).lean();
    if (!pin)
      throw badRequest('We do not know this pincode', [
        { path: 'pincode', message: 'Unknown pincode' },
      ]);
    rules.push({
      rule: {
        level: GeoLevel.Pincode,
        code: pin.pincode,
        label: `${pin.pincode}${pin.district ? ` (${pin.district})` : ''}`,
      },
      point: pointOf(pin.location),
    });
    if (pin.cityCode) {
      const city = await GeoCityModel.findOne({ code: pin.cityCode }).lean();
      if (city)
        rules.push({
          rule: { level: GeoLevel.City, code: city.code, label: city.name },
          point: pointOf(city.location),
        });
    }
    const state = await stateChoice(pin.stateCode);
    if (state) rules.push({ rule: state, point: null });
  } else {
    const cities = (await searchCities({ q: input.city ?? '', country: 'IN' })).slice(0, 3);
    if (cities.length === 0)
      throw badRequest('We could not find this city', [
        { path: 'city', message: 'Check the spelling or enter a pincode' },
      ]);
    for (const city of cities)
      rules.push({
        rule: { level: GeoLevel.City, code: city.code, label: city.label },
        point: city.lat !== null && city.lng !== null ? { lat: city.lat, lng: city.lng } : null,
      });
    const first = await GeoCityModel.findOne({ code: cities[0]!.code }).select('stateCode').lean();
    const state = first ? await stateChoice(first.stateCode) : null;
    if (state) rules.push({ rule: state, point: null });
  }
  return rules.map((item, index) => ({ id: `loc${String(index + 1)}`, ...item }));
}

/** CPM for awareness, else CPC (banner, native) or CPV (video). */
export function pricingFor(goal: Input['goal'], format: AdFormat): PricingModel {
  if (goal === AiGoal.Awareness) return PricingModel.Cpm;
  return format === AdFormat.Video ? PricingModel.Cpv : PricingModel.Cpc;
}

function floorBid(business: Business, format: AdFormat, model: PricingModel): number {
  if (format === AdFormat.Video)
    return model === PricingModel.Cpv ? business.floorCpvPaise : business.floorVideoCpmPaise;
  if (format === AdFormat.Native)
    return model === PricingModel.Cpc ? business.floorNativeCpcPaise : business.floorNativeCpmPaise;
  return model === PricingModel.Cpc ? business.floorBannerCpcPaise : business.floorBannerCpmPaise;
}

/** The bid: the average bid of running campaigns of the same kind, never below the floor. */
async function platformBid(business: Business, format: AdFormat, model: PricingModel) {
  const floor = floorBid(business, format, model);
  const [row] = await (CampaignModel as unknown as Model<never>).aggregate<{ avg: number }>([
    {
      $match: {
        format,
        pricingModel: model,
        status: { $in: [CampaignStatus.Active, CampaignStatus.DailyBudgetReached] },
      },
    },
    { $group: { _id: null, avg: { $avg: '$bidPaise' } } },
  ]);
  return Math.max(floor, Math.round(row?.avg ?? 0));
}

const SHARES: Record<AiBudgetLevel, number> = { low: 0.1, medium: 0.25, high: 0.5 };
const MULTIPLES: Record<AiBudgetLevel, number> = { low: 1, medium: 2, high: 4 };
/** Budgets are rounded up to whole ₹50. */
const ROUND_PAISE = 5_000;

/**
 * Daily budget levels: what it costs to buy 10%, 25% or 50% of the place's daily traffic at
 * the bid, with the platform's click and view rates; at least the minimum daily budget. Without
 * enough traffic data: 1×, 2× and 4× the minimum.
 */
export function budgetLevels(
  reach: ReachEstimate,
  model: PricingModel,
  bidPaise: number,
  business: Business,
): AiBudgetOption[] {
  const perDay = (reach.impressionsPerDay.low + reach.impressionsPerDay.high) / 2;
  const unitsPerImpression =
    model === PricingModel.Cpm
      ? 1 / 1_000
      : model === PricingModel.Cpc
        ? business.defaultCtrBps / 10_000
        : business.defaultViewRateBps / 10_000;
  return AI_BUDGET_LEVELS.map((level) => {
    const raw = reach.enoughData
      ? perDay * SHARES[level] * unitsPerImpression * bidPaise
      : business.minDailyBudgetPaise * MULTIPLES[level];
    const rounded =
      Math.ceil(Math.max(raw, business.minDailyBudgetPaise) / ROUND_PAISE) * ROUND_PAISE;
    return { level, dailyBudgetPaise: rounded };
  });
}

function reachInput(
  format: AdFormat,
  model: PricingModel,
  bidPaise: number,
  dailyBudgetPaise: number | null,
  targeting: {
    geoInclude: GeoRule[];
    devices?: string[];
    dayParts?: unknown[];
    interests?: string[];
  },
) {
  return reachEstimateRequestSchema.parse({
    format,
    pricingModel: model,
    bidPaise,
    dailyBudgetPaise,
    placement: { type: 'all' },
    targeting,
  });
}

export async function buildChoices(input: Input, business: Business): Promise<TargetingChoices> {
  const locations = await locationChoices(input);
  const pricingModel = pricingFor(input.goal, input.format);
  const bidPaise = await platformBid(business, input.format, pricingModel);
  const base = await estimateReach(
    reachInput(input.format, pricingModel, bidPaise, null, { geoInclude: [locations[0]!.rule] }),
  );
  return {
    locations,
    // Interest targeting switched off: campaigns with interests would not run (plan 14 S7).
    interests: business.interestTargetingEnabled ? [...INTEREST_SLUGS] : [],
    pricingModel,
    bidPaise,
    budgets: budgetLevels(base, pricingModel, bidPaise, business),
  };
}

const GOAL_TEXT: Record<Input['goal'], string> = {
  visits: 'visits (clicks to the website)',
  calls: 'calls (people contacting the business)',
  sales: 'sales (purchases)',
  awareness: 'awareness (many people seeing the ad)',
};

/** The user message (A4): the server's request block with the choices, then the data block. */
export function targetingUserMessage(input: Input, choices: TargetingChoices): string {
  const locationLines = choices.locations.map(
    (choice) =>
      `- ${choice.id}: ${choice.rule.level} ${dataText(choice.rule.label, 120)}${choice.point ? ' (radius possible)' : ''}`,
  );
  return [
    '<request>',
    'Task: pick the targeting and daily budget for a new campaign from these choices, and explain.',
    `Goal: ${GOAL_TEXT[input.goal]}`,
    `Ad format: ${input.format}`,
    'Locations (pick one locationId):',
    ...locationLines,
    `Radius in km around the location, only for a location marked "radius possible" (radiusKm): ${RADIUS_KEYS.join(', ')}`,
    `Device presets (devicePreset): ${AI_DEVICE_PRESETS.map((preset) => `${preset.key} (${preset.label})`).join(', ')}`,
    `Hour presets (hoursPreset): ${DAY_PART_PRESETS.map((preset) => `${preset.key} (${preset.label})`).join(', ')}`,
    choices.interests.length > 0
      ? `Interests (pick 1 to ${String(MAX_INTERESTS)}): ${INTERESTS.map((interest) => `${interest.slug} (${interest.name})`).join(', ')}`
      : 'Interests: interest targeting is off; return an empty list.',
    `Daily budget levels (budgetLevel), ${choices.pricingModel.toUpperCase()} bid ₹${(choices.bidPaise / 100).toFixed(2)}: ${choices.budgets.map((option) => `${option.level} ₹${String(option.dailyBudgetPaise / 100)}`).join(', ')}`,
    '</request>',
    '<data source="advertiser">',
    `Business type: ${dataText(input.businessType, 100)}`,
    '</data>',
  ].join('\n');
}

const explanationSchema = adTextSchema(2, 600);

/**
 * Turns the picks into wizard values, checking each against the choices. Null when the location
 * is not one of the choices (the answer is not used).
 */
export function suggestionFrom(
  picks: Picks,
  choices: TargetingChoices,
  fallbackExplanation: string,
): AiTargetingSuggestion | null {
  const location = choices.locations.find((choice) => choice.id === picks.locationId);
  if (!location) return null;
  const radiusKm = picks.radiusKm === 'none' ? null : Number(picks.radiusKm);
  const geo: GeoRule =
    radiusKm !== null &&
    location.point &&
    (AI_RADIUS_OPTIONS_KM as readonly number[]).includes(radiusKm)
      ? {
          level: GeoLevel.Radius,
          center: location.point,
          radiusKm,
          label: `${String(radiusKm)} km around ${location.rule.label}`.slice(0, 120),
        }
      : location.rule;
  const device = AI_DEVICE_PRESETS.find((preset) => preset.key === picks.devicePreset)!;
  const hours = DAY_PART_PRESETS.find((preset) => preset.key === picks.hoursPreset)!;
  const interests = [...new Set(picks.interests)]
    .filter((slug) => choices.interests.includes(slug))
    .slice(0, MAX_INTERESTS);
  const budget = choices.budgets.find((option) => option.level === picks.budgetLevel)!;
  const explanation = explanationSchema.safeParse(picks.explanation);
  return {
    geoInclude: [geo],
    devicePreset: device.key,
    devices: [...device.devices],
    hoursPreset: hours.key,
    dayParts: dayPartsFromGrid(gridFromPreset(hours)),
    interests,
    pricingModel: choices.pricingModel,
    bidPaise: choices.bidPaise,
    budgetLevel: budget.level,
    dailyBudgetPaise: budget.dailyBudgetPaise,
    explanation: explanation.success ? explanation.data : fallbackExplanation,
  };
}

/** Test mode (A1): fixed rules instead of the model. */
function samplePicks(input: Input, choices: TargetingChoices): Picks {
  const location = choices.locations[0]!;
  const matched = matchInterests({ title: input.businessType }).filter((slug) =>
    choices.interests.includes(slug),
  );
  return {
    locationId: location.id,
    radiusKm: location.point && input.goal !== AiGoal.Awareness ? '10' : 'none',
    devicePreset: 'all',
    hoursPreset: 'always',
    interests:
      matched.length > 0 ? matched : choices.interests.includes('shopping') ? ['shopping'] : [],
    budgetLevel: 'medium',
    explanation:
      'Test mode: this is a fixed sample suggestion. With the AI switched on, Claude picks these values for your business and explains why.',
  };
}

const MESSAGES = {
  refused: 'No suggestion this time. You can still choose the targeting yourself.',
  invalid: 'No suggestion this time. Try again, or choose the targeting yourself.',
  error: 'AI suggestions are not available right now. Try again in a few minutes.',
} as const;

export async function suggestTargeting(
  advertiserId: string,
  input: Input,
  now = new Date(),
): Promise<AiTargetingAnswer> {
  // The switch and the limits first: nothing is looked up while the AI is off or used up (an
  // unknown city or pincode then answers 400 and counts as a request).
  await admitRequest(advertiserId, AiFeature.Targeting, now);
  const business = await getSettings('business');
  const choices = await buildChoices(input, business);
  const fallbackExplanation = 'Suggested from your business type, location and goal.';

  let suggestion: AiTargetingSuggestion | null;
  const testMode = isTestMode();
  let failure: keyof typeof MESSAGES | null = null;
  if (testMode) {
    suggestion = suggestionFrom(samplePicks(input, choices), choices, fallbackExplanation);
    await recordTestModeUsage(AiFeature.Targeting, advertiserId, 'advertiser', 'ok', now);
  } else {
    const outcome = await callAi({
      feature: AiFeature.Targeting,
      schema: TARGETING_WIRE_SCHEMA,
      effort: 'medium',
      maxTokens: AI_MAX_TOKENS,
      user: targetingUserMessage(input, choices),
      accountId: advertiserId,
      role: 'advertiser',
      now,
      accept: (picks) => suggestionFrom(picks, choices, fallbackExplanation),
    });
    suggestion = outcome.result === 'ok' ? outcome.output : null;
    if (outcome.result !== 'ok') failure = outcome.result;
  }
  if (!suggestion)
    return {
      testMode,
      result: 'no_suggestion',
      suggestion: null,
      reach: null,
      budgetOptions: choices.budgets,
      message: MESSAGES[failure ?? 'invalid'],
    };
  // The server's estimate for exactly these picks (never numbers from the model).
  const reach = await estimateReach(
    reachInput(
      input.format,
      suggestion.pricingModel,
      suggestion.bidPaise,
      suggestion.dailyBudgetPaise,
      {
        geoInclude: suggestion.geoInclude,
        devices: suggestion.devices,
        dayParts: suggestion.dayParts,
        interests: suggestion.interests,
      },
    ),
    now,
  );
  return {
    testMode,
    result: 'ok',
    suggestion,
    reach,
    budgetOptions: choices.budgets,
    message: testMode ? 'Test mode: a fixed sample suggestion, not made by the AI.' : null,
  };
}
