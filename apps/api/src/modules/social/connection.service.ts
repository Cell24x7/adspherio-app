/**
 * Adspherio's manager-account connections (M15, plan 17 S4, SOC-01): the admin OAuth flow,
 * encrypted tokens and their refresh, the health page, the advertisers' child accounts (S5) and
 * `callChannel`, the one way the rest of the module calls a channel (rate-limit backoff with
 * jitter, error and usage tracking, S13).
 *
 * Tokens are encrypted with `encryptField` and only decrypted to make a call; they are never
 * logged, audited or returned.
 */
import { createHash, randomBytes } from 'node:crypto';

import {
  SOCIAL_CHANNELS,
  SOCIAL_CHANNEL_LABELS,
  SocialConnectionStatus,
  type SocialAccountInfo,
  type SocialChannel,
  type SocialConnectionInfo,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';

import { env } from '@/config/env';
import { decryptField, encryptField } from '@/lib/crypto';
import { badRequest, conflict } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT, type RequestContext } from '@/lib/requestContext';
import { safeEqual } from '@/lib/safeEqual';
import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { notifyAdmins } from '@/modules/notifications/notification.service';
import { UserModel } from '@/modules/users/user.model';

import { ChannelError, providerFor, type CallContext, type ChannelProvider } from './providers';
import { SocialAccountModel, type SocialAccount } from './socialAccount.model';
import { SocialChargeHoldModel } from './socialChargeHold.model';
import { SocialConnectionModel, type SocialConnection } from './socialConnection.model';

const STATE_TTL_MS = 10 * 60_000;
/** Refresh on use when the token has less than this left. */
const REFRESH_ON_USE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Meta long-lived tokens: warn admins this long before they run out (S4). */
const EXPIRY_WARNING_MS = 7 * DAY_MS;
const MAX_ATTEMPTS = 3;

let backoffBaseMs = 1_000;
/** Tests: no waiting between retries. */
export function setChannelBackoffForTests(ms: number): void {
  backoffBaseMs = ms;
}

const sleep = (ms: number) =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
const hashState = (state: string) => createHash('sha256').update(state).digest('base64url');
const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const oid = (id: string | Types.ObjectId) => new Types.ObjectId(id.toString());

/** Where the channel sends the admin back: a web app page that posts the code to the API. */
export const redirectUriFor = (channel: SocialChannel) =>
  `${env.WEB_APP_URL.replace(/\/+$/, '')}/admin/social/callback/${channel}`;

export function toChannelError(error: unknown): ChannelError {
  if (error instanceof ChannelError) return error;
  return new ChannelError('unavailable', 'unexpected channel error');
}

/** A short, safe text for health and audit: our code and the adapter's message, cut short. */
export const shortReason = (error: ChannelError) => `${error.code}: ${error.message}`.slice(0, 300);

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------

async function recordError(channel: SocialChannel, operation: string, error: ChannelError) {
  await SocialConnectionModel.updateOne(
    { channel },
    {
      $push: {
        'health.errors': {
          $each: [
            { at: new Date(), code: error.code, operation, message: error.message.slice(0, 300) },
          ],
          $slice: -20,
        },
      },
    },
  );
}

async function recordRateLimit(channel: SocialChannel) {
  await SocialConnectionModel.updateOne(
    { channel },
    { $push: { 'health.rateLimitedAt': { $each: [new Date()], $slice: -50 } } },
  );
}

/** Tells the admins about a connection problem, at most once a day per channel. */
export async function alertAdmins(channel: SocialChannel, problem: string, now = new Date()) {
  const claimed = await SocialConnectionModel.updateOne(
    {
      channel,
      $or: [
        { 'health.alertedAt': trusted({ $exists: false }) },
        { 'health.alertedAt': trusted({ $lt: new Date(now.getTime() - DAY_MS) }) },
      ],
    },
    { $set: { 'health.alertedAt': now } },
  );
  if (claimed.modifiedCount === 0) return;
  await notifyAdmins('admin.social_connection_problem', {
    channel: SOCIAL_CHANNEL_LABELS[channel],
    problem,
  });
}

type ConnectionDoc = SocialConnection & { updatedAt?: Date };

async function toInfo(
  channel: SocialChannel,
  row: ConnectionDoc | null,
  now: Date,
): Promise<SocialConnectionInfo> {
  const since = now.getTime() - DAY_MS;
  const errors = row?.health.errors ?? [];
  const last = errors.at(-1);
  const connectedBy = row?.connectedBy
    ? await UserModel.findById(row.connectedBy).select('name').lean()
    : null;
  return {
    channel,
    status: row?.status ?? SocialConnectionStatus.NotConnected,
    managerAccount: row?.managerAccount
      ? { id: row.managerAccount.id, name: row.managerAccount.name }
      : null,
    scopes: row?.scopes ?? [],
    tokenExpiresAt: iso(row?.tokenExpiresAt),
    connectedAt: iso(row?.connectedAt),
    connectedBy: connectedBy ? { id: connectedBy._id.toString(), name: connectedBy.name } : null,
    childAccounts: await SocialAccountModel.countDocuments({ channel }),
    health: {
      lastRefreshAt: iso(row?.health.lastRefreshAt),
      lastErrorAt: iso(last?.at),
      lastError: last ? `${last.operation}: ${last.code}` : null,
      errorsLast24h: errors.filter((item) => item.at.getTime() >= since).length,
      rateLimit: {
        usagePercent: row?.health.usagePercent ?? null,
        hitsLast24h: (row?.health.rateLimitedAt ?? []).filter((at) => at.getTime() >= since).length,
        lastLimitedAt: iso(row?.health.rateLimitedAt.at(-1)),
      },
      lastSyncAt: iso(row?.health.lastSyncAt),
      lastSpendPullAt: iso(row?.health.lastSpendPullAt),
      heldCharges: await SocialChargeHoldModel.countDocuments({ channel, status: 'open' }),
    },
  };
}

/** Both channels, connected or not, with their health (S4 health page). */
export async function listConnections(now = new Date()): Promise<SocialConnectionInfo[]> {
  const rows = await SocialConnectionModel.find({}).lean<ConnectionDoc[]>();
  return Promise.all(
    SOCIAL_CHANNELS.map((channel) =>
      toInfo(channel, rows.find((row) => row.channel === channel) ?? null, now),
    ),
  );
}

export async function connectedChannels(): Promise<SocialChannel[]> {
  const rows = await SocialConnectionModel.find({ status: SocialConnectionStatus.Connected })
    .select('channel')
    .lean();
  return SOCIAL_CHANNELS.filter((channel) => rows.some((row) => row.channel === channel));
}

export async function markJobRun(
  channel: SocialChannel,
  field: 'lastSyncAt' | 'lastSpendPullAt',
  now: Date,
): Promise<void> {
  await SocialConnectionModel.updateOne({ channel }, { $set: { [`health.${field}`]: now } });
}

// ---------------------------------------------------------------------------------------------
// OAuth (S4)
// ---------------------------------------------------------------------------------------------

function authorizeUrlOf(provider: ChannelProvider, state: string, redirectUri: string): string {
  try {
    return provider.authorizeUrl({ state, redirectUri });
  } catch (error) {
    const channelError = toChannelError(error);
    throw conflict(
      channelError.code === 'not_configured'
        ? 'This channel cannot be connected yet: its live adapter is not set up'
        : 'The channel could not start the sign-in',
    );
  }
}

/** Starts the OAuth flow: a one-time state (stored hashed, 10 minutes) and the consent URL. */
export async function startConnection(
  channel: SocialChannel,
  ctx: RequestContext,
  now = new Date(),
): Promise<{ authorizeUrl: string }> {
  if (!ctx.actorId) throw badRequest('An admin must start the connection');
  const state = randomBytes(24).toString('base64url');
  const redirectUri = redirectUriFor(channel);
  const authorizeUrl = authorizeUrlOf(providerFor(channel), state, redirectUri);
  await SocialConnectionModel.updateOne(
    { channel },
    {
      $set: {
        oauth: {
          stateHash: hashState(state),
          adminId: oid(ctx.actorId),
          redirectUri,
          expiresAt: new Date(now.getTime() + STATE_TTL_MS),
        },
      },
      $setOnInsert: { channel, status: SocialConnectionStatus.NotConnected },
    },
    { upsert: true },
  );
  await audit(ctx, {
    action: 'social.connect_start',
    targetType: 'social_connection',
    after: { channel },
  });
  return { authorizeUrl };
}

/** The admin came back from the channel: check the state, exchange the code, keep the tokens. */
export async function finishConnection(
  channel: SocialChannel,
  input: { code: string; state: string },
  ctx: RequestContext,
  now = new Date(),
): Promise<SocialConnectionInfo> {
  const row = await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>();
  const oauth = row?.oauth;
  const valid =
    oauth &&
    safeEqual(oauth.stateHash, hashState(input.state)) &&
    oauth.expiresAt > now &&
    ctx.actorId !== undefined &&
    oauth.adminId.equals(ctx.actorId);
  if (!valid || !oauth) throw badRequest('This sign-in has expired or is not yours. Start again.');
  let tokens;
  try {
    tokens = await providerFor(channel).exchangeCode({
      code: input.code,
      redirectUri: oauth.redirectUri,
    });
  } catch (error) {
    const channelError = toChannelError(error);
    await recordError(channel, 'exchangeCode', channelError);
    throw badRequest('The channel did not accept the sign-in. Start again.');
  }
  await SocialConnectionModel.updateOne(
    { channel },
    {
      $set: {
        status: SocialConnectionStatus.Connected,
        accessTokenEnc: encryptField(tokens.accessToken),
        scopes: tokens.scopes,
        managerAccount: tokens.managerAccount,
        connectedAt: now,
        connectedBy: oid(ctx.actorId!),
        'health.lastRefreshAt': now,
        ...(tokens.refreshToken ? { refreshTokenEnc: encryptField(tokens.refreshToken) } : {}),
        ...(tokens.expiresAt ? { tokenExpiresAt: tokens.expiresAt } : {}),
      },
      $unset: {
        oauth: 1,
        'health.alertedAt': 1,
        ...(tokens.refreshToken ? {} : { refreshTokenEnc: 1 }),
        ...(tokens.expiresAt ? {} : { tokenExpiresAt: 1 }),
      },
    },
  );
  await audit(ctx, {
    action: 'social.connect',
    targetType: 'social_connection',
    targetId: row._id,
    before: { status: row.status },
    after: {
      channel,
      status: SocialConnectionStatus.Connected,
      managerAccount: tokens.managerAccount,
      scopes: tokens.scopes,
      tokenExpiresAt: iso(tokens.expiresAt),
    },
  });
  return toInfo(
    channel,
    await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>(),
    now,
  );
}

/**
 * Disconnects a channel (super admin, L1). First every running campaign on it is paused there
 * (security fixes H2); if any is still running on the channel afterwards (the pause could not be
 * sent), nothing is disconnected. The token is given back to the channel where it allows that.
 */
export async function disconnect(
  channel: SocialChannel,
  ctx: RequestContext,
  now = new Date(),
): Promise<SocialConnectionInfo> {
  const { pauseSocialCampaigns, stillRunningOn } = await import('./social.switchoff');
  await pauseSocialCampaigns({ channel, why: 'channel_disconnected' }, ctx, now);
  const running = await stillRunningOn(channel);
  if (running > 0)
    throw conflict(
      `${String(running)} ${SOCIAL_CHANNEL_LABELS[channel]} campaign${running === 1 ? ' is' : 's are'} still running there and could not be paused. Nothing was disconnected; try again in a few minutes.`,
    );
  const current = await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>();
  if (current?.accessTokenEnc) {
    const provider = providerFor(channel);
    try {
      await provider.revokeToken?.({
        accessToken: decryptField(current.accessTokenEnc),
        ...(current.refreshTokenEnc ? { refreshToken: decryptField(current.refreshTokenEnc) } : {}),
        scopes: current.scopes,
      });
    } catch (error) {
      // Best effort: the token is deleted here either way.
      logger.warn({ channel, code: toChannelError(error).code }, 'social token revoke failed');
    }
  }
  const row = await SocialConnectionModel.findOneAndUpdate(
    { channel },
    {
      $set: { status: SocialConnectionStatus.NotConnected },
      $unset: { accessTokenEnc: 1, refreshTokenEnc: 1, tokenExpiresAt: 1, oauth: 1 },
    },
  ).lean<ConnectionDoc>();
  await audit(ctx, {
    action: 'social.disconnect',
    targetType: 'social_connection',
    ...(row ? { targetId: row._id } : {}),
    before: { status: row?.status ?? SocialConnectionStatus.NotConnected },
    after: { channel, status: SocialConnectionStatus.NotConnected },
  });
  return toInfo(
    channel,
    await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>(),
    now,
  );
}

// ---------------------------------------------------------------------------------------------
// Tokens (S4)
// ---------------------------------------------------------------------------------------------

export type RefreshOutcome = 'refreshed' | 'skipped' | 'failed' | 'not_connected';

/** Refreshes one channel's token when it is inside the provider's window (or `force`). */
export async function refreshConnection(
  channel: SocialChannel,
  options: { force?: boolean; now?: Date; ctx?: RequestContext } = {},
): Promise<RefreshOutcome> {
  const now = options.now ?? new Date();
  const row = await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>();
  if (!row?.accessTokenEnc || row.status === SocialConnectionStatus.NotConnected)
    return 'not_connected';
  const provider = providerFor(channel);
  const left = row.tokenExpiresAt ? row.tokenExpiresAt.getTime() - now.getTime() : Infinity;
  if (!options.force && left > provider.refreshWindowMs) return 'skipped';
  try {
    const tokens = await provider.refreshToken({
      accessToken: decryptField(row.accessTokenEnc),
      ...(row.refreshTokenEnc ? { refreshToken: decryptField(row.refreshTokenEnc) } : {}),
      ...(row.tokenExpiresAt ? { expiresAt: row.tokenExpiresAt } : {}),
      scopes: row.scopes,
    });
    await SocialConnectionModel.updateOne(
      { channel },
      {
        $set: {
          status: SocialConnectionStatus.Connected,
          accessTokenEnc: encryptField(tokens.accessToken),
          'health.lastRefreshAt': now,
          ...(tokens.refreshToken ? { refreshTokenEnc: encryptField(tokens.refreshToken) } : {}),
          ...(tokens.expiresAt ? { tokenExpiresAt: tokens.expiresAt } : {}),
          ...(tokens.scopes.length ? { scopes: tokens.scopes } : {}),
        },
      },
    );
    if (options.ctx)
      await audit(options.ctx, {
        action: 'social.token_refresh',
        targetType: 'social_connection',
        targetId: row._id,
        after: { channel, tokenExpiresAt: iso(tokens.expiresAt) },
      });
    return 'refreshed';
  } catch (error) {
    const channelError = toChannelError(error);
    await recordError(channel, 'refreshToken', channelError);
    const expired = left <= 0;
    if (expired || channelError.code === 'auth')
      await SocialConnectionModel.updateOne(
        { channel },
        {
          $set: {
            status: expired ? SocialConnectionStatus.Expired : SocialConnectionStatus.Error,
          },
        },
      );
    logger.warn({ channel, code: channelError.code }, 'social token refresh failed');
    await alertAdmins(
      channel,
      expired
        ? 'The connection has expired. Connect the account again.'
        : 'The connection could not be renewed. Connect the account again soon.',
      now,
    );
    return 'failed';
  }
}

/** The hourly token job (S4): refresh what is due and warn before a Meta token runs out. */
export async function refreshAllTokens(now = new Date()): Promise<Record<string, RefreshOutcome>> {
  const result: Record<string, RefreshOutcome> = {};
  for (const channel of SOCIAL_CHANNELS) {
    result[channel] = await refreshConnection(channel, { now });
    const row = await SocialConnectionModel.findOne({ channel })
      .select('tokenExpiresAt status refreshTokenEnc')
      .lean();
    // Without a refresh token (Meta), a token close to its end that was not renewed needs an admin.
    if (
      row?.status === SocialConnectionStatus.Connected &&
      !row.refreshTokenEnc &&
      row.tokenExpiresAt &&
      row.tokenExpiresAt.getTime() - now.getTime() < EXPIRY_WARNING_MS
    )
      await alertAdmins(channel, 'The connection runs out within 7 days. Connect it again.', now);
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Calls (S13)
// ---------------------------------------------------------------------------------------------

async function callContext(
  channel: SocialChannel,
  now: Date,
): Promise<CallContext & { usage: { value: number | null } }> {
  let row = await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>();
  if (
    !row?.accessTokenEnc ||
    row.status !== SocialConnectionStatus.Connected ||
    !row.managerAccount
  )
    throw new ChannelError('not_connected', `${channel} is not connected`);
  if (row.tokenExpiresAt && row.tokenExpiresAt.getTime() - now.getTime() < REFRESH_ON_USE_MS) {
    await refreshConnection(channel, { force: true, now });
    row = await SocialConnectionModel.findOne({ channel }).lean<ConnectionDoc>();
    if (!row?.accessTokenEnc || row.status !== SocialConnectionStatus.Connected)
      throw new ChannelError('not_connected', `${channel} token could not be renewed`);
  }
  const usage = { value: null as number | null };
  return {
    accessToken: decryptField(row.accessTokenEnc),
    managerAccountId: row.managerAccount!.id,
    reportUsage: (percent) => {
      usage.value = Math.max(0, Math.min(100, Math.round(percent)));
    },
    usage,
  };
}

/**
 * Runs one channel call: retries rate limits and outages with exponential backoff and jitter
 * (honouring the channel's wait), records errors and rate-limit use on the health page, and
 * marks the connection broken on an auth error. Throws a `ChannelError`.
 */
export async function callChannel<T>(
  channel: SocialChannel,
  operation: string,
  run: (provider: ChannelProvider, ctx: CallContext) => Promise<T>,
  options: {
    /**
     * False for calls that create something (campaign, child account, security fixes M7): a
     * timeout may hide a success, so it is never simply sent again.
     */
    retry?: boolean;
  } = {},
): Promise<T> {
  const provider = providerFor(channel);
  for (let attempt = 0; ; attempt++) {
    const ctx = await callContext(channel, new Date());
    try {
      const result = await run(provider, ctx);
      if (ctx.usage.value !== null)
        await SocialConnectionModel.updateOne(
          { channel },
          { $set: { 'health.usagePercent': ctx.usage.value } },
        );
      return result;
    } catch (error) {
      const channelError = toChannelError(error);
      if (channelError.code === 'rate_limited') await recordRateLimit(channel);
      if (channelError.retryable && options.retry !== false && attempt < MAX_ATTEMPTS - 1) {
        const wait =
          channelError.retryAfterMs ?? backoffBaseMs * 2 ** attempt + Math.random() * backoffBaseMs;
        await sleep(Math.min(wait, 60_000));
        continue;
      }
      await recordError(channel, operation, channelError);
      if (channelError.code === 'auth') {
        await SocialConnectionModel.updateOne(
          { channel },
          { $set: { status: SocialConnectionStatus.Error } },
        );
        await alertAdmins(channel, 'The channel refused Adspherio’s token. Connect it again.');
      }
      throw channelError;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Child accounts (S5)
// ---------------------------------------------------------------------------------------------

/** The advertiser's child account on a channel, created on first use. */
export async function ensureChildAccount(
  advertiserId: Types.ObjectId | string,
  channel: SocialChannel,
  ctx: RequestContext = SYSTEM_CONTEXT,
): Promise<SocialAccount> {
  const id = oid(advertiserId);
  const existing = await SocialAccountModel.findOne({
    advertiserId: id,
    channel,
  }).lean<SocialAccount>();
  if (existing) return existing;
  const profile = await AdvertiserProfileModel.findOne({ userId: id })
    .select('businessName')
    .lean();
  // Security fixes L7: the business name, never a person's name.
  const name = (
    profile?.businessName?.trim() || `Adspherio advertiser ${id.toString().slice(-6)}`
  ).slice(0, 60);
  const reference = `adsp-${id.toString()}`;
  // Security fixes M7: an earlier create whose answer was lost made the account already.
  const found = await callChannel(channel, 'findChildAccount', (provider, call) =>
    provider.findChildAccount(call, reference),
  );
  const { externalId } =
    found ??
    (await callChannel(
      channel,
      'createChildAccount',
      (provider, call) =>
        provider.createChildAccount(call, {
          name: `${name} · ${reference}`,
          currency: 'INR',
          timeZone: 'Asia/Kolkata',
          reference,
        }),
      { retry: false },
    ));
  try {
    const account = await SocialAccountModel.create({
      advertiserId: id,
      channel,
      externalId,
      name,
    });
    await audit(ctx, {
      action: 'social.account_create',
      targetType: 'social_account',
      targetId: account._id,
      after: { advertiserId: id.toString(), channel, externalId, name, found: Boolean(found) },
    });
    return account.toObject();
  } catch (error) {
    // Made at the same moment by another launch: use that one.
    if ((error as { code?: number }).code === 11000) {
      const raced = await SocialAccountModel.findOne({
        advertiserId: id,
        channel,
      }).lean<SocialAccount>();
      if (raced) return raced;
    }
    throw error;
  }
}

export async function listChildAccounts(channel?: SocialChannel): Promise<SocialAccountInfo[]> {
  const rows = await SocialAccountModel.find(channel ? { channel } : {})
    .sort({ createdAt: -1 })
    .limit(500)
    .lean<(SocialAccount & { createdAt: Date })[]>();
  const users = await UserModel.find({ _id: trusted({ $in: rows.map((row) => row.advertiserId) }) })
    .select('name')
    .lean();
  return rows.map((row) => ({
    id: row._id.toString(),
    advertiserId: row.advertiserId.toString(),
    advertiserName: users.find((user) => user._id.equals(row.advertiserId))?.name ?? null,
    channel: row.channel,
    externalId: row.externalId,
    name: row.name,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  }));
}
