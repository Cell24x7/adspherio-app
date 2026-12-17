/**
 * The fake channel provider (M15, plan 17 S3): a pretend Meta and Google kept in MongoDB, so the
 * API, the worker, tests and e2e all see the same channel without calling the real APIs.
 *
 * Deterministic rules:
 * - ids come from counters: `act_fake_1000001`, `fake-meta-cmp-1000002`, … (Google customer ids
 *   are 10 digits starting with 9).
 * - A new campaign's review is `pending`. The first read approves it, unless its ad text or a
 *   creative name contains `REJECT` (then rejected); `review()` sets it by hand.
 * - `accrue()` adds one hour of spend per hour to every active, approved campaign: the daily
 *   budget ÷ 24 in whole paise, never past the day's budget. Impressions = spend ÷ ₹0.002,
 *   clicks = impressions ÷ 50, conversions = clicks ÷ 10. Meta spend is split 60/40 between
 *   Instagram and Facebook when both are chosen.
 * - `failNext()` makes the next calls fail with a channel error (rate limits, auth, outages);
 *   with `lost: true` the call is carried out first and only its answer is lost (a timeout after
 *   the channel made the object, security fixes M7).
 */
import {
  ChannelReviewStatus,
  SocialChannel,
  istDayKey,
  type SocialPlacementChannel,
} from '@adspherio/shared';

import { trusted } from 'mongoose';

import { SocialFakeObjectModel } from './fakeChannel.model';
import {
  ChannelError,
  type CallContext,
  type ChannelCampaignIds,
  type ChannelCampaignPatch,
  type ChannelCampaignSpec,
  type ChannelCampaignState,
  type ChannelErrorCode,
  type ChannelInsightRow,
  type ChannelProvider,
  type DesiredStatus,
  type TokenSet,
} from './types';

type Channel = SocialChannel;

interface DayStats {
  impressions: number;
  clicks: number;
  spendMicros: number;
  conversions: number;
}

interface FakeCampaignData {
  name: string;
  status: 'active' | 'paused' | 'removed';
  review: { status: ChannelReviewStatus; reason: string | null };
  /** False after `review()` set it by hand: reads no longer decide it. */
  autoReview: boolean;
  dailyBudgetMicros: number;
  endAt: string | null;
  adSetId: string;
  adIds: string[];
  creativeIds: string[];
  placements: SocialPlacementChannel[];
  rejectHint: boolean;
  spec: unknown;
  /** date → placement → stats. */
  insights: Record<string, Record<string, DayStats>>;
}

const MICROS_PER_PAISE = 10_000;
const HOUR_MS = 3_600_000;
const META_TOKEN_MS = 60 * 24 * HOUR_MS;
const GOOGLE_TOKEN_MS = HOUR_MS;

async function nextId(channel: Channel, name: string): Promise<number> {
  const row = await SocialFakeObjectModel.findOneAndUpdate(
    { channel, kind: 'counter', externalId: name },
    { $inc: { 'data.n': 1 } },
    { upsert: true, new: true },
  ).lean();
  return 1_000_000 + Number((row?.data as { n?: number } | undefined)?.n ?? 1);
}

// ---------------------------------------------------------------------------------------------
// Failure controls
// ---------------------------------------------------------------------------------------------

interface Failure {
  channel?: Channel;
  operation?: string;
  code: ChannelErrorCode;
  times: number;
  /** The call is carried out, then fails as if its answer was lost on the way back. */
  lost?: boolean;
}

const CONTROL = { channel: 'any', kind: 'control', externalId: 'failures' } as const;

/** The next `times` calls (of one channel or operation, if given) fail with `code`. */
export async function failNext(failure: Failure): Promise<void> {
  await SocialFakeObjectModel.updateOne(
    CONTROL,
    { $push: { 'data.queue': failure } },
    { upsert: true },
  );
}

async function maybeFail(channel: Channel, operation: string, lost = false): Promise<void> {
  const control = await SocialFakeObjectModel.findOne(CONTROL).lean();
  const queue = ((control?.data as { queue?: Failure[] } | undefined)?.queue ?? []).slice();
  const index = queue.findIndex(
    (item) =>
      item.times > 0 &&
      Boolean(item.lost) === lost &&
      (!item.channel || item.channel === channel) &&
      (!item.operation || item.operation === operation),
  );
  if (index < 0) return;
  const failure = queue[index]!;
  queue[index] = { ...failure, times: failure.times - 1 };
  await SocialFakeObjectModel.updateOne(CONTROL, {
    $set: { 'data.queue': queue.filter((item) => item.times > 0) },
  });
  throw new ChannelError(
    failure.code,
    `fake ${channel} ${operation} failed (${failure.code})`,
    failure.code === 'rate_limited' ? 0 : undefined,
  );
}

/** Adds to (or takes from) what the channel bills an account for a day (reconciliation tests). */
export async function adjustAccountSpend(
  channel: Channel,
  accountId: string,
  date: string,
  micros: number,
): Promise<void> {
  await SocialFakeObjectModel.updateOne(
    { channel, kind: 'account', externalId: accountId },
    { $inc: { [`data.spendAdjust.${date}`]: micros } },
  );
}

// ---------------------------------------------------------------------------------------------
// Test and e2e controls
// ---------------------------------------------------------------------------------------------

async function campaignDoc(campaignId: string) {
  const doc = await SocialFakeObjectModel.findOne({ kind: 'campaign', externalId: campaignId });
  if (!doc) throw new ChannelError('not_found', `fake campaign ${campaignId} not found`);
  return doc;
}

const dataOf = (doc: { data: unknown }) => doc.data as FakeCampaignData;

/** What the channel reports as a campaign's spend for one day and placement (tests). */
export async function setDaySpend(
  campaignId: string,
  date: string,
  spendMicros: number,
  placement: SocialPlacementChannel = 'instagram',
): Promise<void> {
  await campaignDoc(campaignId);
  await SocialFakeObjectModel.updateOne(
    { kind: 'campaign', externalId: campaignId },
    {
      $set: {
        [`data.insights.${date}.${placement}`]: {
          impressions: Math.max(0, Math.floor(spendMicros / 2_000)),
          clicks: 0,
          spendMicros,
          conversions: 0,
        },
      },
    },
  );
}

/** The currency the channel reports for an account (tests: anything but INR is refused). */
export async function setAccountCurrency(
  channel: Channel,
  accountId: string,
  currency: string,
): Promise<void> {
  await SocialFakeObjectModel.updateOne(
    { channel, kind: 'account', externalId: accountId },
    { $set: { 'data.currency': currency } },
  );
}

/** Fake objects of one kind on a channel (tests count duplicates). */
export async function fakeObjects(channel: Channel, kind: 'account' | 'campaign') {
  return SocialFakeObjectModel.find({ channel, kind }).lean();
}

/** How many tokens were given back to the fake channel (disconnect, L1). */
export async function revokedTokens(channel: Channel): Promise<number> {
  const row = await SocialFakeObjectModel.findOne({
    channel,
    kind: 'control',
    externalId: 'revoked',
  }).lean();
  return (row?.data as { n?: number } | undefined)?.n ?? 0;
}

/** A fake campaign as stored (assertions). */
export async function fakeCampaign(campaignId: string): Promise<FakeCampaignData | null> {
  const doc = await SocialFakeObjectModel.findOne({
    kind: 'campaign',
    externalId: campaignId,
  }).lean();
  return doc ? (doc.data as FakeCampaignData) : null;
}

/** The channel's reviewer decides by hand. */
export async function review(
  campaignId: string,
  status: 'approved' | 'rejected',
  reason?: string,
): Promise<void> {
  await campaignDoc(campaignId);
  await SocialFakeObjectModel.updateOne(
    { kind: 'campaign', externalId: campaignId },
    {
      $set: {
        'data.review': { status, reason: status === 'rejected' ? (reason ?? 'Policy') : null },
        'data.autoReview': false,
      },
    },
  );
}

/** A change made on the channel's own website (S8: the channel's state wins). */
export async function setChannelStatus(
  campaignId: string,
  status: 'active' | 'paused' | 'removed',
): Promise<void> {
  await campaignDoc(campaignId);
  await SocialFakeObjectModel.updateOne(
    { kind: 'campaign', externalId: campaignId },
    { $set: { 'data.status': status } },
  );
}

export async function setChannelBudget(campaignId: string, dailyBudgetMicros: number) {
  await campaignDoc(campaignId);
  await SocialFakeObjectModel.updateOne(
    { kind: 'campaign', externalId: campaignId },
    { $set: { 'data.dailyBudgetMicros': dailyBudgetMicros } },
  );
}

/** Spend accrues for `hours` hours (ending at `at`) on every active, approved campaign. */
export async function accrue(options: { at?: Date; hours?: number; channel?: Channel } = {}) {
  const at = options.at ?? new Date();
  const hours = options.hours ?? 1;
  const date = istDayKey(at);
  const rows = await SocialFakeObjectModel.find({
    kind: 'campaign',
    ...(options.channel ? { channel: options.channel } : {}),
  });
  let campaigns = 0;
  for (const doc of rows) {
    const data = dataOf(doc);
    if (data.status !== 'active' || data.review.status !== ChannelReviewStatus.Approved) continue;
    if (data.endAt && Date.parse(data.endAt) <= at.getTime()) continue;
    const day = data.insights[date] ?? {};
    const spentToday = Object.values(day).reduce((sum, row) => sum + row.spendMicros, 0);
    const perHour = Math.floor(data.dailyBudgetMicros / 24 / MICROS_PER_PAISE) * MICROS_PER_PAISE;
    const add = Math.min(perHour * hours, Math.max(0, data.dailyBudgetMicros - spentToday));
    if (add <= 0) continue;
    const placements = data.placements.length ? data.placements : (['google'] as const);
    const shares =
      placements.length === 2
        ? [Math.floor((add * 0.6) / MICROS_PER_PAISE) * MICROS_PER_PAISE]
        : [add];
    if (placements.length === 2) shares.push(add - shares[0]!);
    placements.forEach((placement, index) => {
      const spend = shares[index] ?? 0;
      const row = day[placement] ?? { impressions: 0, clicks: 0, spendMicros: 0, conversions: 0 };
      row.spendMicros += spend;
      row.impressions = Math.floor(row.spendMicros / 2_000);
      row.clicks = Math.floor(row.impressions / 50);
      row.conversions = Math.floor(row.clicks / 10);
      day[placement] = row;
    });
    doc.set(`data.insights.${date}`, day);
    doc.markModified('data');
    await doc.save();
    campaigns += 1;
  }
  return { date, campaigns };
}

// ---------------------------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------------------------

const tokens = (channel: Channel, n: number, refreshed = false): TokenSet => ({
  accessToken: `fake-${channel}-access-${String(n)}${refreshed ? '-r' : ''}`, // gitleaks:allow
  ...(channel === SocialChannel.Google
    ? { refreshToken: `fake-google-refresh-${String(n)}` } // gitleaks:allow
    : {}),
  expiresAt: new Date(
    Date.now() + (channel === SocialChannel.Meta ? META_TOKEN_MS : GOOGLE_TOKEN_MS),
  ),
  scopes:
    channel === SocialChannel.Meta
      ? ['ads_management', 'ads_read', 'business_management']
      : ['https://www.googleapis.com/auth/adwords'],
});

function assertToken(ctx: CallContext, channel: Channel): void {
  if (!ctx.accessToken.startsWith(`fake-${channel}-access-`))
    throw new ChannelError('auth', 'fake token not accepted');
}

export function createFakeProvider(channel: Channel): ChannelProvider {
  const call = async (ctx: CallContext, operation: string) => {
    assertToken(ctx, channel);
    await maybeFail(channel, operation);
    ctx.reportUsage(5);
  };
  const prefix = channel === SocialChannel.Meta ? 'fake-meta' : 'fake-google';

  async function campaignOf(accountId: string, campaignId: string) {
    const doc = await campaignDoc(campaignId);
    if (doc.channel !== channel || doc.accountId !== accountId)
      throw new ChannelError('not_found', 'campaign not in this account');
    return doc;
  }

  function autoReviewed(data: FakeCampaignData): FakeCampaignData['review'] {
    if (!data.autoReview || data.review.status !== ChannelReviewStatus.Pending) return data.review;
    return data.rejectHint
      ? { status: ChannelReviewStatus.Rejected, reason: 'Ad text breaks the channel policy (fake)' }
      : { status: ChannelReviewStatus.Approved, reason: null };
  }

  return {
    channel,
    mode: 'fake',
    refreshWindowMs: channel === SocialChannel.Meta ? 10 * 24 * HOUR_MS : 15 * 60_000,

    authorizeUrl({ state, redirectUri }) {
      const url = new URL(redirectUri);
      url.searchParams.set('code', `fake-code-${channel}`);
      url.searchParams.set('state', state);
      return url.toString();
    },

    async exchangeCode({ code }) {
      await maybeFail(channel, 'exchangeCode');
      if (!code.startsWith('fake-code')) throw new ChannelError('invalid', 'unknown fake code');
      const n = await nextId(channel, 'token');
      return {
        ...tokens(channel, n),
        managerAccount:
          channel === SocialChannel.Meta
            ? { id: 'fake-business-1', name: 'Adspherio Business (fake)' }
            : { id: '9000000001', name: 'Adspherio Manager (fake)' },
      };
    },

    async refreshToken(current) {
      await maybeFail(channel, 'refreshToken');
      if (!current.accessToken.startsWith(`fake-${channel}-access-`))
        throw new ChannelError('auth', 'fake token not accepted');
      return tokens(channel, await nextId(channel, 'token'), true);
    },

    async createChildAccount(ctx, input) {
      await call(ctx, 'createChildAccount');
      const n = await nextId(channel, 'account');
      const externalId =
        channel === SocialChannel.Meta ? `act_fake_${String(n)}` : `9${String(n)}00`;
      await SocialFakeObjectModel.create({
        channel,
        kind: 'account',
        externalId,
        data: { ...input, manager: ctx.managerAccountId, spendAdjust: {} },
      });
      await maybeFail(channel, 'createChildAccount', true);
      return { externalId };
    },

    async findChildAccount(ctx, reference) {
      await call(ctx, 'findChildAccount');
      const rows = await SocialFakeObjectModel.find({ channel, kind: 'account' }).lean();
      const found = rows.find((row) => {
        const data = row.data as { name?: string; manager?: string };
        return data.manager === ctx.managerAccountId && data.name?.includes(reference);
      });
      return found ? { externalId: found.externalId } : null;
    },

    async uploadCreative(ctx, accountId, input) {
      await call(ctx, 'uploadCreative');
      const externalId = `${prefix}-creative-${String(await nextId(channel, 'creative'))}`;
      await SocialFakeObjectModel.create({
        channel,
        kind: 'creative',
        externalId,
        accountId,
        data: { ...input },
      });
      return { externalId };
    },

    async createCampaign(ctx, accountId, spec: ChannelCampaignSpec) {
      await call(ctx, 'createCampaign');
      const account = await SocialFakeObjectModel.findOne({
        channel,
        kind: 'account',
        externalId: accountId,
      }).lean();
      if (!account) throw new ChannelError('not_found', 'fake account not found');
      const n = await nextId(channel, 'campaign');
      const campaignId = `${prefix}-cmp-${String(n)}`;
      const texts = [
        spec.name,
        spec.meta?.primaryText,
        spec.meta?.headline,
        ...(spec.google?.headlines ?? []),
        ...(spec.google?.descriptions ?? []),
        ...spec.creatives.map((creative) => creative.name),
      ];
      const placements: SocialPlacementChannel[] =
        channel === SocialChannel.Google
          ? ['google']
          : [...(spec.meta?.targeting.publisher_platforms ?? [])];
      const data: FakeCampaignData = {
        name: spec.name,
        status: spec.status,
        review: { status: ChannelReviewStatus.Pending, reason: null },
        autoReview: true,
        dailyBudgetMicros: spec.dailyBudgetMicros,
        endAt: spec.endAt?.toISOString() ?? null,
        adSetId: `${campaignId}-set`,
        adIds: spec.creatives.length
          ? spec.creatives.map((_, index) => `${campaignId}-ad-${String(index + 1)}`)
          : [`${campaignId}-ad-1`],
        creativeIds: spec.creatives.map((creative) => creative.externalId),
        placements,
        rejectHint: texts.some((value) => value?.includes('REJECT')),
        spec: JSON.parse(JSON.stringify(spec)) as unknown,
        insights: {},
      };
      await SocialFakeObjectModel.create({
        channel,
        kind: 'campaign',
        externalId: campaignId,
        accountId,
        data,
      });
      await maybeFail(channel, 'createCampaign', true);
      return { campaignId, adSetId: data.adSetId, adIds: data.adIds };
    },

    async findCampaign(ctx, accountId, reference) {
      await call(ctx, 'findCampaign');
      const docs = await SocialFakeObjectModel.find({
        channel,
        kind: 'campaign',
        accountId,
      }).lean();
      const found = docs.find((doc) => {
        const data = doc.data as FakeCampaignData;
        return data.status !== 'removed' && data.name.includes(reference);
      });
      if (!found) return null;
      const data = found.data as FakeCampaignData;
      return {
        ids: { campaignId: found.externalId, adSetId: data.adSetId, adIds: [...data.adIds] },
        complete: Boolean(data.adSetId) && data.adIds.length > 0,
      };
    },

    async updateCampaign(ctx, accountId, ids: ChannelCampaignIds, patch: ChannelCampaignPatch) {
      await call(ctx, 'updateCampaign');
      const doc = await campaignOf(accountId, ids.campaignId);
      const data = dataOf(doc);
      if (data.status === 'removed') throw new ChannelError('invalid', 'campaign was removed');
      if (patch.name !== undefined) doc.set('data.name', patch.name);
      if (patch.dailyBudgetMicros !== undefined)
        doc.set('data.dailyBudgetMicros', patch.dailyBudgetMicros);
      if (patch.endAt !== undefined) doc.set('data.endAt', patch.endAt?.toISOString() ?? null);
      if (patch.meta || patch.google) {
        const spec = { ...(data.spec as object), ...patch };
        doc.set('data.spec', JSON.parse(JSON.stringify(spec)) as unknown);
      }
      doc.markModified('data');
      await doc.save();
    },

    async setStatus(ctx, accountId, ids, status: DesiredStatus) {
      await call(ctx, 'setStatus');
      const doc = await campaignOf(accountId, ids.campaignId);
      if (dataOf(doc).status === 'removed')
        throw new ChannelError('invalid', 'campaign was removed');
      await SocialFakeObjectModel.updateOne({ _id: doc._id }, { $set: { 'data.status': status } });
    },

    async stopCampaign(ctx, accountId, ids) {
      await call(ctx, 'stopCampaign');
      const doc = await campaignOf(accountId, ids.campaignId);
      await SocialFakeObjectModel.updateOne(
        { _id: doc._id },
        { $set: { 'data.status': 'removed' } },
      );
    },

    async readCampaigns(ctx, accountId, campaignIds) {
      await call(ctx, 'readCampaigns');
      const docs = await SocialFakeObjectModel.find({
        channel,
        kind: 'campaign',
        accountId,
        externalId: trusted({ $in: campaignIds }),
      });
      const states: ChannelCampaignState[] = [];
      for (const doc of docs) {
        const data = dataOf(doc);
        const decided = autoReviewed(data);
        if (decided !== data.review)
          await SocialFakeObjectModel.updateOne(
            { _id: doc._id },
            { $set: { 'data.review': decided } },
          );
        states.push({
          campaignId: doc.externalId,
          status: data.status,
          review: decided,
          dailyBudgetMicros: data.dailyBudgetMicros,
          endAt: data.endAt ? new Date(data.endAt) : null,
        });
      }
      return states;
    },

    async readInsights(ctx, accountId, { campaignIds, date }) {
      await call(ctx, 'readInsights');
      const docs = await SocialFakeObjectModel.find({
        channel,
        kind: 'campaign',
        accountId,
        externalId: trusted({ $in: campaignIds }),
      }).lean();
      const account = await SocialFakeObjectModel.findOne({
        channel,
        kind: 'account',
        externalId: accountId,
      }).lean();
      const currency = (account?.data as { currency?: string } | undefined)?.currency ?? 'INR';
      const rows: ChannelInsightRow[] = [];
      for (const doc of docs) {
        const day = (doc.data as FakeCampaignData).insights[date] ?? {};
        for (const [placement, stats] of Object.entries(day))
          rows.push({
            campaignId: doc.externalId,
            date,
            placement: placement as SocialPlacementChannel,
            ...stats,
            currency,
          });
      }
      return rows;
    },

    async readAccountSpend(ctx, accountId, date) {
      await call(ctx, 'readAccountSpend');
      const account = await SocialFakeObjectModel.findOne({
        channel,
        kind: 'account',
        externalId: accountId,
      }).lean();
      const docs = await SocialFakeObjectModel.find({
        channel,
        kind: 'campaign',
        accountId,
      }).lean();
      const spend = docs.reduce(
        (sum, doc) =>
          sum +
          Object.values((doc.data as FakeCampaignData).insights[date] ?? {}).reduce(
            (day, row) => day + row.spendMicros,
            0,
          ),
        0,
      );
      const adjust =
        (account?.data as { spendAdjust?: Record<string, number> } | undefined)?.spendAdjust?.[
          date
        ] ?? 0;
      return spend + adjust;
    },

    async revokeToken(current) {
      await maybeFail(channel, 'revokeToken');
      if (!current.accessToken.startsWith(`fake-${channel}-access-`)) return;
      await SocialFakeObjectModel.updateOne(
        { channel, kind: 'control', externalId: 'revoked' },
        { $inc: { 'data.n': 1 } },
        { upsert: true },
      );
    },
  };
}
