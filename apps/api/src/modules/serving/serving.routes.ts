/**
 * The ad server's public, cookie-free area (plan 07 G1), meant for the `ads.` domain:
 * - POST /ad/v1/request: choose an ad (SRV-01)
 * - POST /ad/v1/events: tag events (TRK-01), answered 204 at once
 * - GET  /ad/v1/click: signed click redirect (SRV-06)
 * - GET  /ad/v1/auto?s=: the spaces the site script places by itself (auto ads, plan 19)
 * - GET  /ad/v1/house/:size.svg: house and test creatives (SRV-07)
 * - GET  /ad/v1/vast, /ad/v1/vt, /ad/v1/test-ad/…: in-stream video (VST-01, vast.routes.ts)
 * CORS is `*` without credentials (app.ts), except `/vast` (Origin echoed with credentials, V15).
 * Requests use text/plain, so browsers send no preflight. No path reads or sets a cookie.
 */
import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import sharp from 'sharp';
import { z } from 'zod';

import { env } from '@/config/env';
import { enqueueEvents, TRACKED_EVENT_TYPES } from '@/jobs/queues';
import { logger } from '@/lib/logger';
import { LIMITS, consume } from '@/lib/rateLimit';
import { clickIdForImpression, withClickId } from '@/modules/conversions/clickId';
import { addConversionRoutes } from '@/modules/conversions/conversion.routes';

import { adRequestSchema, decide, type AdResponse } from './decide';
import { pageDomainOf } from './eligibility';
import { houseSvg } from './house';
import { getSnapshot } from './snapshot';
import { verifyAdToken } from './token';
import { addVastRoutes } from './vast.routes';

const CLICK_TOKEN_MAX_AGE_MS = 60 * 60_000;

/** Body as JSON: sendBeacon and our fetch send text/plain; tests may send JSON. */
function jsonBody(req: Request): unknown {
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as unknown;
    } catch {
      return undefined;
    }
  }
  return req.body as unknown;
}

const NO_AD: AdResponse = {
  fill: false,
  noFill: { behavior: 'collapse', html: null },
  reason: 'error',
};

/** Pages on other sites load these: let them (helmet's default is same-origin). */
const crossOrigin: RequestHandler = (_req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
};

const eventsBodySchema = z.object({
  url: z.string().max(2_000).optional(),
  wd: z.boolean().optional(),
  hl: z.boolean().optional(),
  e: z
    .array(
      z.object({
        t: z.string().min(10).max(2_000),
        y: z.enum(TRACKED_EVENT_TYPES),
        w: z.number().min(0).max(3_600).optional(),
      }),
    )
    .min(1)
    .max(20),
});

const ip = (req: Request) => req.ip ?? 'unknown';
const userAgent = (req: Request) => (req.get('user-agent') ?? '').slice(0, 500);

export const adServerRouter: Router = Router();
adServerRouter.use(crossOrigin);
adServerRouter.use(express.text({ type: 'text/plain', limit: '16kb' }));

adServerRouter.post('/request', (async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const parsed = adRequestSchema.safeParse(jsonBody(req));
  if (!parsed.success) {
    res.status(400).json({ ...NO_AD, reason: 'bad_request' });
    return;
  }
  try {
    const answer = await decide(parsed.data, {
      ip: ip(req),
      userAgent: userAgent(req),
      acceptLanguage: req.get('accept-language'),
      hints: { mobile: req.get('sec-ch-ua-mobile'), platform: req.get('sec-ch-ua-platform') },
    });
    res.json(answer);
  } catch (error) {
    // The tag must never break the page: answer "no ad".
    logger.error({ err: error }, 'ad request failed');
    res.json(NO_AD);
  }
}) as RequestHandler);

const autoQuerySchema = z.object({ s: z.string().regex(/^[A-Za-z0-9_-]{8,24}$/) });

/**
 * Auto ads (plan 19): the ad spaces the super admin set for a website. Empty for unknown sites,
 * apps and websites with auto ads off. Cached a minute, so a change shows within about a minute.
 */
adServerRouter.get('/auto', (async (req: Request, res: Response) => {
  const parsed = autoQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(400).json({ slots: [] });
    return;
  }
  try {
    const site = (await getSnapshot()).sites.get(parsed.data.s);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({ slots: site?.autoSlots ?? [] });
  } catch (error) {
    logger.error({ err: error }, 'auto ads request failed');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ slots: [] });
  }
}) as RequestHandler);

adServerRouter.post('/events', (async (req: Request, res: Response) => {
  // Always 204 at once: the tag does not retry, and bots learn nothing.
  res.status(204).end();
  const parsed = eventsBodySchema.safeParse(jsonBody(req));
  if (!parsed.success) return;
  try {
    await consume(LIMITS.adEventsPerIp, ip(req));
    await enqueueEvents({
      events: parsed.data.e.map((event) => ({
        token: event.t,
        type: event.y,
        ...(event.w !== undefined ? { watched: event.w } : {}),
      })),
      ip: ip(req),
      userAgent: userAgent(req),
      pageDomain: pageDomainOf(parsed.data.url),
      webdriver: parsed.data.wd === true,
      headless: parsed.data.hl === true,
      receivedAt: Date.now(),
    });
  } catch (error) {
    // Rate limited or Redis down: the events are dropped (never billed).
    logger.warn({ err: error }, 'ad events not queued');
  }
}) as RequestHandler);

adServerRouter.get('/click', (async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
  const token = typeof req.query.t === 'string' ? req.query.t : '';
  const check = verifyAdToken(token, CLICK_TOKEN_MAX_AGE_MS);
  // The landing page always comes from the snapshot, never from the request (no open redirect).
  const payload = check.ok || check.reason === 'expired_token' ? check.payload : undefined;
  let target = `${env.PUBLIC_SITE_URL}/`;
  try {
    // Conversion tracking (CNV-02): a valid paid click gets its impression's click id, added to
    // the landing URL.
    let clickId: string | undefined;
    if (payload?.k === 'test') target = `${env.WEB_APP_URL}/publisher/install-guide?test_click=1`;
    else if (payload?.k === 'house') target = `${env.PUBLIC_SITE_URL}/advertisers`;
    else if (payload?.a) {
      const snapshot = await getSnapshot();
      const ad = snapshot.adsById.get(payload.a);
      if (ad) {
        target = ad.landingUrl;
        if (check.ok && ad.appendClickId) {
          // The same id for every click on this impression (a repeat click is not stored).
          clickId = clickIdForImpression(check.payload.i);
          target = withClickId(ad.landingUrl, clickId);
        }
      }
    }
    if (check.ok) {
      await enqueueEvents({
        events: [{ token, type: 'click', ...(clickId ? { clickId } : {}) }],
        ip: ip(req),
        userAgent: userAgent(req),
        pageDomain: pageDomainOf(req.get('referer')),
        webdriver: false,
        headless: false,
        receivedAt: Date.now(),
      });
    }
  } catch (error) {
    logger.warn({ err: error }, 'click not queued');
  }
  res.redirect(302, target);
}) as RequestHandler);

// Conversion calls from advertisers' sites (CNV-02).
addConversionRoutes(adServerRouter);
// In-stream video through VAST (VST-01).
addVastRoutes(adServerRouter);

/** PNG copies of the test creatives, made once (the SDKs draw images natively, not SVG). */
const pngCache = new Map<string, Buffer>();
adServerRouter.get('/house/:size.png', (async (req: Request, res: Response) => {
  const size = String(req.params.size);
  const test = req.query.test === '1';
  const key = `${size}|${String(test)}`;
  let png = pngCache.get(key);
  if (!png) {
    const svg = houseSvg(size, test);
    if (!svg) {
      res.status(404).end();
      return;
    }
    png = await sharp(Buffer.from(svg)).png().toBuffer();
    if (pngCache.size < 64) pngCache.set(key, png);
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('image/png').send(png);
}) as RequestHandler);

adServerRouter.get('/house/:size.svg', (req: Request, res: Response) => {
  const svg = houseSvg(String(req.params.size), req.query.test === '1');
  if (!svg) {
    res.status(404).end();
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('image/svg+xml').send(svg);
});
