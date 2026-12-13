/**
 * The ad server for the SDKs (APP-03, plan 15 R1, R4, R14, R20–R22), mounted at `/ad/v1/app`
 * before the JSON body parser, because the signature is checked on the exact bytes:
 * - POST /init: the server's time and the app's settings, once per app start and hourly (R21)
 * - POST /request: one ad (appDecide.ts)
 * - POST /events: events of shown ads, answered 204 at once; queued like the tag's (R14)
 * Clicks reuse `GET /ad/v1/click?t=` (opened in the browser); test images and the test video
 * reuse `/ad/v1/house/*` and `/ad/v1/test-ad/*`. Cookie-free like the rest of `/ad/v1`.
 */
import {
  APP_RULES,
  SDK_HEADERS,
  SDK_PATHS,
  TEST_APP_ID,
  sdkEventsRequestSchema,
  sdkInitRequestSchema,
  sdkVersionWarning,
  type SdkInitResponse,
} from '@adspherio/shared';
import express, { Router, type Request, type RequestHandler, type Response } from 'express';

import { enqueueEvents } from '@/jobs/queues';
import { hashIp } from '@/lib/crypto';
import { logger } from '@/lib/logger';
import { appEventsDroppedTotal, appRequestsTotal } from '@/lib/metrics';
import { LIMITS, tryConsume } from '@/lib/rateLimit';
import { captureHandledError } from '@/lib/sentry';
import { appPersonKey } from '@/modules/targeting/frequencyCap';

import { decideApp, sdkReason, type AppCall } from './appDecide';
import { checkSdkSignature } from './appSignature';
import { countSdkVersion } from './counters';
import { getSnapshot } from './snapshot';

const ip = (req: Request) => req.ip ?? 'unknown';
const userAgent = (req: Request) => (req.get('user-agent') ?? '').slice(0, 500);
const header = (req: Request, name: string) => req.get(name)?.slice(0, 200);
const bodyOf = (req: Request) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));

const callOf = (req: Request, path: string): AppCall => ({
  body: bodyOf(req),
  method: req.method,
  path,
  headers: {
    app: header(req, SDK_HEADERS.app),
    timestamp: header(req, SDK_HEADERS.timestamp),
    signature: header(req, SDK_HEADERS.signature),
  },
  ip: ip(req),
  userAgent: userAgent(req),
});

/** Counts the SDK version of a signed call (R20); never fails the call. */
function countVersion(siteId: string | null, platform: string, version: string | null): void {
  if (!siteId || !version) return;
  countSdkVersion(siteId, platform, version, new Date()).catch((error: unknown) =>
    logger.warn({ err: error }, 'sdk version not counted'),
  );
}

export const appAdRouter: Router = Router();
// The exact bytes, whatever the content type (R4); 16 KB is far above any SDK body.
appAdRouter.use(express.raw({ type: () => true, limit: '16kb' }));
appAdRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

appAdRouter.post('/init', (async (req: Request, res: Response) => {
  const now = new Date();
  const fail = (status: number, reason: string) => {
    appRequestsTotal.inc({ platform: 'unknown', endpoint: 'init', reason });
    const body: SdkInitResponse = {
      ok: false,
      reason: sdkReason(reason),
      serverTime: now.getTime(),
    };
    res.status(status).json(body);
  };
  try {
    if (!(await tryConsume(LIMITS.appInitPerIp, ip(req)))) {
      fail(429, 'rate_limited');
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(bodyOf(req).toString('utf8'));
    } catch {
      fail(400, 'bad_request');
      return;
    }
    const parsed = sdkInitRequestSchema.safeParse(json);
    const appHeader = header(req, SDK_HEADERS.app);
    if (!parsed.success || (appHeader !== undefined && appHeader !== parsed.data.app.id)) {
      fail(400, 'bad_request');
      return;
    }
    const request = parsed.data;
    const snapshot = await getSnapshot();
    const answer = (siteTestOnly: boolean, location: boolean): SdkInitResponse => ({
      ok: true,
      v: 1,
      serverTime: now.getTime(),
      locationEnabled: location,
      testOnly: siteTestOnly,
      eventsFlushSeconds: APP_RULES.eventsFlushSeconds,
      refreshSeconds: APP_RULES.initRefreshSeconds,
      minSdkWarning: sdkVersionWarning(request.sdk.platform, request.sdk.version),
    });
    if (request.app.id === TEST_APP_ID) {
      appRequestsTotal.inc({ platform: request.sdk.platform, endpoint: 'init', reason: 'test' });
      res.json(answer(true, false));
      return;
    }
    const site = snapshot.sites.get(request.app.id);
    if (!site || site.kind !== 'app' || !site.app) {
      fail(200, 'unknown_app');
      return;
    }
    if (!snapshot.business.appsEnabled) {
      fail(200, 'apps_disabled');
      return;
    }
    const signature = checkSdkSignature(
      site.app.keys,
      {
        timestamp: header(req, SDK_HEADERS.timestamp),
        signature: header(req, SDK_HEADERS.signature),
      },
      req.method,
      SDK_PATHS.init,
      bodyOf(req),
      now.getTime(),
    );
    if (signature !== 'ok') {
      fail(401, signature);
      return;
    }
    if (!site.app.bundleId || request.app.bundle !== site.app.bundleId) {
      fail(200, 'app_mismatch');
      return;
    }
    countVersion(site.id, request.sdk.platform, request.sdk.version);
    appRequestsTotal.inc({ platform: request.sdk.platform, endpoint: 'init', reason: 'ok' });
    res.json(answer(site.testOnly, site.app.shareLocation));
  } catch (error) {
    const requestId = (res.locals as { requestId?: string }).requestId;
    logger.error({ err: error, requestId }, 'app init failed');
    captureHandledError(error, 'app_init', requestId);
    fail(200, 'error');
  }
}) as RequestHandler);

appAdRouter.post('/request', (async (req: Request, res: Response) => {
  try {
    const decision = await decideApp(callOf(req, SDK_PATHS.request));
    appRequestsTotal.inc({
      platform: decision.platform,
      endpoint: 'request',
      reason: decision.reason ?? 'filled',
    });
    if (decision.reason) logger.debug({ reason: decision.reason }, 'app request without an ad');
    countVersion(decision.siteId, decision.platform, decision.sdkVersion);
    res.status(decision.status).json(decision.body);
  } catch (error) {
    // The app must never break: answer "error" (the SDK treats it as no fill).
    const requestId = (res.locals as { requestId?: string }).requestId;
    logger.error({ err: error, requestId }, 'app ad request failed');
    captureHandledError(error, 'app_request', requestId);
    appRequestsTotal.inc({ platform: 'unknown', endpoint: 'request', reason: 'error' });
    res.json({ fill: false, reason: 'error', serverTime: Date.now() });
  }
}) as RequestHandler);

appAdRouter.post('/events', (async (req: Request, res: Response) => {
  // Always 204 at once: the SDK retries only on network errors and 5xx/429 (C6).
  res.status(204).end();
  const receivedAt = Date.now();
  const drop = (reason: string) => appEventsDroppedTotal.inc({ reason });
  try {
    let json: unknown;
    try {
      json = JSON.parse(bodyOf(req).toString('utf8'));
    } catch {
      drop('bad_request');
      return;
    }
    const parsed = sdkEventsRequestSchema.safeParse(json);
    if (!parsed.success) {
      drop('bad_request');
      return;
    }
    const body = parsed.data;
    // Test tokens are never billed or stored: nothing to queue.
    if (body.app === TEST_APP_ID) return;
    const appHeader = header(req, SDK_HEADERS.app);
    if (appHeader !== undefined && appHeader !== body.app) {
      drop('bad_request');
      return;
    }
    const snapshot = await getSnapshot();
    const site = snapshot.sites.get(body.app);
    if (!site || site.kind !== 'app' || !site.app) {
      drop('unknown_app');
      return;
    }
    // Events with a bad signature are dropped and counted, never stored (R14).
    const signature = checkSdkSignature(
      site.app.keys,
      {
        timestamp: header(req, SDK_HEADERS.timestamp),
        signature: header(req, SDK_HEADERS.signature),
      },
      req.method,
      SDK_PATHS.events,
      bodyOf(req),
      receivedAt,
    );
    if (signature !== 'ok') {
      drop(signature);
      return;
    }
    const installKey = appPersonKey(site.id, body.install);
    if (
      !(await tryConsume(LIMITS.adEventsPerIp, ip(req))) ||
      !(await tryConsume(LIMITS.appEventsPerInstall, installKey))
    ) {
      drop('rate_limited');
      return;
    }
    await enqueueEvents({
      events: body.e.map((event) => ({
        token: event.t,
        type: event.y,
        ...(event.w !== undefined ? { watched: event.w } : {}),
      })),
      ip: ip(req),
      userAgent: userAgent(req),
      pageDomain: null,
      webdriver: false,
      headless: false,
      receivedAt,
      channel: 'app',
      appBundle: body.bundle,
      installKey,
      emulator: body.emu,
      rooted: body.root,
    });
  } catch (error) {
    // Redis down: the events are dropped (never billed).
    logger.warn({ err: error, ipHash: hashIp(ip(req)).slice(0, 8) }, 'app events not queued');
    drop('error');
  }
}) as RequestHandler);
