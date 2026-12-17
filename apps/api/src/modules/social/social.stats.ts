/**
 * "All channels" numbers (M15, plan 17 S11, SOC-05): Adspherio from the report rollups,
 * Instagram, Facebook and Google from `socialStatsDaily`, side by side and in total. Spend is
 * what the wallet pays: Adspherio's charges, and for social channels spend plus the service fee.
 * The total is the sum of the channel rows, so they always add up.
 */
import {
  CHANNEL_LABELS,
  MICROS_PER_PAISE,
  SocialPlacementChannel,
  type ChannelStats,
  type ChannelTotals,
} from '@adspherio/shared';
import { Types, type Model } from 'mongoose';

import { StatsDailyModel } from '@/modules/stats/statsDaily.model';

import { SocialStatsDailyModel } from './socialStatsDaily.model';

interface Sums {
  impressions: number;
  clicks: number;
  spendMicros: number;
  conversions: number;
}

const ORDER = [
  'adspherio',
  SocialPlacementChannel.Instagram,
  SocialPlacementChannel.Facebook,
  SocialPlacementChannel.Google,
] as const;

const LABELS: Record<(typeof ORDER)[number], string> = {
  adspherio: 'Adspherio',
  instagram: CHANNEL_LABELS.instagram,
  facebook: CHANNEL_LABELS.facebook,
  google: CHANNEL_LABELS.google,
};

const ctrOf = (clicks: number, impressions: number) =>
  impressions > 0 ? clicks / impressions : null;

/** Each channel's totals for an advertiser (or everyone, for admins) over IST days. */
export async function channelStats(
  advertiserId: string | null,
  from: string,
  to: string,
): Promise<ChannelStats> {
  const match: Record<string, unknown> = { date: { $gte: from, $lte: to } };
  if (advertiserId) match.advertiserId = new Types.ObjectId(advertiserId);
  const [own] = await (StatsDailyModel as unknown as Model<never>).aggregate<Sums>([
    { $match: match },
    {
      $group: {
        _id: null,
        impressions: { $sum: '$impressions' },
        clicks: { $sum: '$clicks' },
        spendMicros: { $sum: '$spendMicros' },
        conversions: { $sum: '$conversions' },
      },
    },
  ]);
  const social = await (SocialStatsDailyModel as unknown as Model<never>).aggregate<
    Sums & { _id: string }
  >([
    { $match: match },
    {
      $group: {
        _id: '$placement',
        impressions: { $sum: '$impressions' },
        clicks: { $sum: '$clicks' },
        spendMicros: { $sum: { $add: ['$spendMicros', '$feeMicros'] } },
        conversions: { $sum: '$conversions' },
      },
    },
  ]);
  const sums = (key: (typeof ORDER)[number]): Sums =>
    (key === 'adspherio' ? own : social.find((row) => row._id === key)) ?? {
      impressions: 0,
      clicks: 0,
      spendMicros: 0,
      conversions: 0,
    };
  const channels: ChannelTotals[] = ORDER.map((key) => {
    const row = sums(key);
    return {
      channel: key,
      label: LABELS[key],
      impressions: row.impressions,
      clicks: row.clicks,
      spendPaise: Math.round(row.spendMicros / MICROS_PER_PAISE),
      conversions: row.conversions,
      ctr: ctrOf(row.clicks, row.impressions),
    };
  });
  const total = channels.reduce(
    (sum, row) => ({
      impressions: sum.impressions + row.impressions,
      clicks: sum.clicks + row.clicks,
      spendPaise: sum.spendPaise + row.spendPaise,
      conversions: sum.conversions + row.conversions,
    }),
    { impressions: 0, clicks: 0, spendPaise: 0, conversions: 0 },
  );
  return { from, to, channels, total: { ...total, ctr: ctrOf(total.clicks, total.impressions) } };
}
