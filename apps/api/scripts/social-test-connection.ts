/**
 * Checks the live Meta and Google connections with the owner's sandbox credentials (plan 17,
 * M15 Batch 2). Never run in CI; it calls the real APIs.
 *
 *   pnpm --filter @adspherio/api social:test-connection -- --channel meta|google|all
 *   pnpm --filter @adspherio/api social:test-connection -- --channel google --create-test-campaign
 *
 * By default it only reads: the token (scopes, expiry), the business or manager account and its
 * ad accounts. It creates nothing unless `--create-test-campaign` is given; then it creates one
 * PAUSED campaign without ads (no spend possible) in the test ad account and reads it back.
 *
 * Environment (apps/api/.env, see docs/runbooks/social-ads-setup.md):
 * - Meta: META_APP_ID, META_APP_SECRET, META_BUSINESS_ID, META_PAGE_ID, META_API_VERSION and
 *   META_TEST_ACCESS_TOKEN (a system user or user token with ads_management, ads_read,
 *   business_management); META_TEST_AD_ACCOUNT_ID (act_…) for --create-test-campaign.
 * - Google: GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_LOGIN_CUSTOMER_ID,
 *   GOOGLE_ADS_API_VERSION and GOOGLE_ADS_TEST_REFRESH_TOKEN; GOOGLE_ADS_TEST_CUSTOMER_ID (10
 *   digits, a test client account under the manager) for --create-test-campaign.
 *
 * Tokens and secrets are never printed: only ids, names, scopes and expiry times.
 */
import { createHmac } from 'node:crypto';
import { parseArgs } from 'node:util';

import { logger } from '@/lib/logger';
import { ChannelError } from '@/modules/social/providers';
import { createGoogleAdsProvider } from '@/modules/social/providers/google';
import { channelRequest, isRecord, type LiveDeps } from '@/modules/social/providers/http';
import {
  googleConfigFromEnv,
  loadOwnMedia,
  metaConfigFromEnv,
} from '@/modules/social/providers/live';
import { createMetaAdsProvider } from '@/modules/social/providers/meta';
import type { CallContext } from '@/modules/social/providers/types';

const deps: LiveDeps = { fetch: (url, init) => fetch(url, init), loadMedia: loadOwnMedia };
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);

function contextOf(accessToken: string, managerAccountId: string): CallContext {
  return {
    accessToken,
    managerAccountId,
    reportUsage: (percent) => logger.info({ usagePercent: percent }, 'rate-limit use reported'),
  };
}

// ---------------------------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------------------------

async function checkMeta(create: boolean): Promise<void> {
  const config = metaConfigFromEnv();
  if (Array.isArray(config)) throw new Error(`Meta is not configured: set ${config.join(', ')}`);
  const token = process.env.META_TEST_ACCESS_TOKEN;
  if (!token) throw new Error('Set META_TEST_ACCESS_TOKEN (never commit it)');
  const base = `https://graph.facebook.com/${config.apiVersion}`;
  const signed = new URLSearchParams({
    access_token: token,
    appsecret_proof: createHmac('sha256', config.appSecret).update(token).digest('hex'),
  });
  const get = async (path: string, params: Record<string, string>) => {
    const query = new URLSearchParams(params);
    for (const [key, value] of signed) query.set(key, value);
    const response = await channelRequest(
      'meta',
      deps.fetch,
      `${base}/${path}?${query.toString()}`,
      {
        method: 'GET',
      },
    );
    const body = isRecord(response.body) ? response.body : {};
    if (response.status >= 400 || isRecord(body.error))
      throw new Error(`Meta ${path}: ${JSON.stringify(body.error ?? response.status)}`);
    return body;
  };

  const debug = await channelRequest(
    'meta',
    deps.fetch,
    `${base}/debug_token?${new URLSearchParams({
      input_token: token,
      access_token: `${config.appId}|${config.appSecret}`,
    }).toString()}`,
    { method: 'GET' },
  );
  const data = isRecord(debug.body) && isRecord(debug.body.data) ? debug.body.data : {};
  logger.info(
    {
      valid: data.is_valid,
      forThisApp: String(data.app_id) === config.appId,
      type: data.type,
      scopes: data.scopes,
      expiresAt:
        typeof data.expires_at === 'number' && data.expires_at > 0
          ? new Date(data.expires_at * 1000).toISOString()
          : 'never',
    },
    'Meta token',
  );
  const business = await get(config.businessId, { fields: 'id,name,verification_status' });
  logger.info(
    { id: business.id, name: business.name, verification: business.verification_status },
    'Meta business (verification must be "verified" before ads can run)',
  );
  const accounts = await get(`${config.businessId}/owned_ad_accounts`, {
    fields: 'id,name,currency,timezone_name,account_status',
    limit: '50',
  });
  logger.info({ adAccounts: accounts.data }, 'Meta ad accounts owned by the business');
  const page = await get(config.pageId, { fields: 'id,name' });
  logger.info({ id: page.id, name: page.name }, 'Meta page used as the ads identity');

  if (!create) return;
  const account = process.env.META_TEST_AD_ACCOUNT_ID;
  if (!account || !/^act_\d+$/.test(account))
    throw new Error('Set META_TEST_AD_ACCOUNT_ID=act_… to create the test campaign');
  const form = new URLSearchParams({
    name: `Adspherio connection test ${stamp()} (delete me)`,
    objective: 'OUTCOME_TRAFFIC',
    status: 'PAUSED',
    special_ad_categories: '[]',
    is_adset_budget_sharing_enabled: 'false',
  });
  for (const [key, value] of signed) form.set(key, value);
  const created = await channelRequest('meta', deps.fetch, `${base}/${account}/campaigns`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const body = isRecord(created.body) ? created.body : {};
  if (created.status >= 400 || typeof body.id !== 'string')
    throw new Error(`Meta campaign create: ${JSON.stringify(body.error ?? created.status)}`);
  logger.info({ campaignId: body.id, account }, 'Meta test campaign created (PAUSED, no ads)');
  const provider = createMetaAdsProvider(config, deps);
  const [state] = await provider.readCampaigns(contextOf(token, config.businessId), account, [
    body.id,
  ]);
  logger.info({ state }, 'read back through the adapter; archive or delete it in Ads Manager');
}

// ---------------------------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------------------------

async function checkGoogle(create: boolean): Promise<void> {
  const config = googleConfigFromEnv();
  if (Array.isArray(config)) throw new Error(`Google is not configured: set ${config.join(', ')}`);
  const refreshToken = process.env.GOOGLE_ADS_TEST_REFRESH_TOKEN;
  if (!refreshToken) throw new Error('Set GOOGLE_ADS_TEST_REFRESH_TOKEN (never commit it)');
  const provider = createGoogleAdsProvider(config, deps);
  const tokens = await provider.refreshToken({ accessToken: '', refreshToken, scopes: [] });
  logger.info(
    { scopes: tokens.scopes, expiresAt: tokens.expiresAt?.toISOString() },
    'Google access token refreshed',
  );
  const base = `https://googleads.googleapis.com/${config.apiVersion}`;
  const headers = {
    authorization: `Bearer ${tokens.accessToken}`,
    'login-customer-id': config.loginCustomerId,
    'content-type': 'application/json',
  };
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const response = await channelRequest('google', deps.fetch, `${base}/${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status >= 400) throw new Error(`Google ${path}: ${JSON.stringify(response.body)}`);
    return response.body;
  };

  logger.info(
    { customers: await call('GET', 'customers:listAccessibleCustomers') },
    'Google customers this login can reach',
  );
  const clients = (await call(
    'POST',
    `customers/${config.loginCustomerId}/googleAds:searchStream`,
    {
      query:
        'SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.level <= 1',
    },
  )) as unknown[];
  logger.info(
    { accounts: clients.flatMap((batch) => (isRecord(batch) ? (batch.results as unknown[]) : [])) },
    'Google manager account and its client accounts',
  );

  if (!create) return;
  const customer = process.env.GOOGLE_ADS_TEST_CUSTOMER_ID;
  if (!customer || !/^\d{10}$/.test(customer))
    throw new Error('Set GOOGLE_ADS_TEST_CUSTOMER_ID (10 digits) to create the test campaign');
  const result = (await call('POST', `customers/${customer}/googleAds:mutate`, {
    mutateOperations: [
      {
        campaignBudgetOperation: {
          create: {
            resourceName: `customers/${customer}/campaignBudgets/-1`,
            amountMicros: 100_000_000,
            deliveryMethod: 'STANDARD',
            explicitlyShared: false,
          },
        },
      },
      {
        campaignOperation: {
          create: {
            name: `Adspherio connection test ${stamp()} (delete me)`,
            status: 'PAUSED',
            advertisingChannelType: 'SEARCH',
            campaignBudget: `customers/${customer}/campaignBudgets/-1`,
            targetSpend: {},
            containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
            networkSettings: {
              targetGoogleSearch: true,
              targetSearchNetwork: false,
              targetContentNetwork: false,
              targetPartnerSearchNetwork: false,
            },
          },
        },
      },
    ],
  })) as { mutateOperationResponses?: { campaignResult?: { resourceName?: string } }[] };
  const resourceName = result.mutateOperationResponses?.[1]?.campaignResult?.resourceName;
  const campaignId = resourceName?.split('/').at(-1);
  if (!campaignId) throw new Error('Google did not return the campaign');
  logger.info({ campaignId, customer }, 'Google test campaign created (PAUSED, no ads)');
  const [state] = await provider.readCampaigns(
    contextOf(tokens.accessToken, config.loginCustomerId),
    customer,
    [campaignId],
  );
  logger.info({ state }, 'read back through the adapter; remove it in Google Ads');
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      channel: { type: 'string', default: 'all' },
      'create-test-campaign': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const channel = values.channel;
  if (channel !== 'meta' && channel !== 'google' && channel !== 'all') {
    logger.error(
      'usage: social:test-connection -- --channel meta|google|all [--create-test-campaign]',
    );
    return 1;
  }
  const create = values['create-test-campaign'];
  let failed = false;
  for (const name of channel === 'all' ? (['meta', 'google'] as const) : [channel]) {
    try {
      if (name === 'meta') await checkMeta(create);
      else await checkGoogle(create);
      logger.info({ channel: name }, 'connection OK');
    } catch (error) {
      failed = true;
      logger.error(
        {
          channel: name,
          ...(error instanceof ChannelError ? { code: error.code } : {}),
          error: error instanceof Error ? error.message : String(error),
        },
        'connection check failed',
      );
    }
  }
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'failed');
    process.exit(1);
  },
);
