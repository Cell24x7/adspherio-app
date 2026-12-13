/**
 * VAST routes of the ad server (VST-01, plan 14 V4, V10, V13–V17):
 * - GET /ad/v1/vast: one in-stream ad as VAST 4.2 (or 3.0 with `v=3`), or an empty VAST
 * - GET /ad/v1/vt: tracking pings from the player, answered with a 1×1 GIF at once
 * - GET /ad/v1/test-ad/test-ad.mp4|webm: the 10-second test video
 * `/vast` is the only ad-server path whose CORS echoes the Origin with credentials (app.ts, V15);
 * like every ad-server path it never reads or sets a cookie.
 */
import type { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';

import { enqueueEvents, type TRACKED_EVENT_TYPES } from '@/jobs/queues';
import { logger } from '@/lib/logger';
import { vastErrorsTotal } from '@/lib/metrics';
import { LIMITS, consume } from '@/lib/rateLimit';

import { countVastError, vastErrorCode } from './counters';
import { PIXEL } from './pixel';
import { verifyAdToken } from './token';
import {
  TEST_VIDEO,
  VAST_TRACKING_CODES,
  decideVast,
  testVideoPath,
  vastQuerySchema,
  type VastTrackingCode,
} from './vast';
import { emptyVast, type VastVersion } from './vastXml';

/**
 * What each tracking ping stores (V10). `complete` is also a view (a video shorter than
 * `cpvViewSeconds` counts its view there); repeats are dropped by the per-impression dedupe.
 */
export const VAST_EVENTS: Record<
  Exclude<VastTrackingCode, 'error'>,
  (typeof TRACKED_EVENT_TYPES)[number][]
> = {
  imp: ['rendered'],
  start: ['video_start'],
  q1: ['video_q25'],
  mid: ['video_q50'],
  q3: ['video_q75'],
  complete: ['video_complete', 'video_view'],
  viewable: ['viewable'],
  view: ['video_view'],
  skip: ['video_skip'],
  mute: ['video_mute'],
  unmute: ['video_unmute'],
};

const trackingQuerySchema = z.object({
  t: z.string().min(10).max(2_000),
  y: z.enum(VAST_TRACKING_CODES),
  code: z.string().max(20).optional(),
});

/** Tokens are checked again when the events are processed; an hour covers VAST tokens. */
const VAST_TOKEN_MAX_AGE_MS = 60 * 60_000;

const ip = (req: Request) => req.ip ?? 'unknown';
const userAgent = (req: Request) => (req.get('user-agent') ?? '').slice(0, 500);

function sendVast(res: Response, xml: string, reason: string | null): void {
  res.setHeader('Cache-Control', 'no-store');
  if (reason) res.setHeader('X-Adspherio-Reason', reason);
  res.status(200).type('application/xml; charset=utf-8').send(xml);
}

export function addVastRoutes(router: Router): void {
  router.get('/vast', (async (req: Request, res: Response) => {
    const asked: VastVersion = req.query.v === '3' ? '3.0' : '4.2';
    const parsed = vastQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendVast(res, emptyVast(asked), 'bad_request');
      return;
    }
    try {
      const answer = await decideVast(parsed.data, {
        ip: ip(req),
        userAgent: userAgent(req),
        acceptLanguage: req.get('accept-language'),
        referer: req.get('referer'),
        hints: { mobile: req.get('sec-ch-ua-mobile'), platform: req.get('sec-ch-ua-platform') },
      });
      if (answer.fill) sendVast(res, answer.xml, null);
      else sendVast(res, emptyVast(answer.version), answer.reason);
    } catch (error) {
      // Never a 500 (V14): the player gets an empty VAST and plays the content.
      logger.error({ err: error }, 'vast request failed');
      sendVast(res, emptyVast(asked), 'error');
    }
  }) as RequestHandler);

  router.get('/vt', (async (req: Request, res: Response) => {
    // Always the pixel at once: players do not retry, and bots learn nothing.
    res.setHeader('Cache-Control', 'no-store');
    res.type('image/gif').send(PIXEL);
    const parsed = trackingQuerySchema.safeParse(req.query);
    if (!parsed.success) return;
    const { t: token, y: code } = parsed.data;
    try {
      await consume(LIMITS.adEventsPerIp, ip(req));
      if (code === 'error') {
        // Counted only for a token we signed (expired is fine), never stored as events (V13).
        const check = verifyAdToken(token, VAST_TOKEN_MAX_AGE_MS);
        if (!check.ok && !check.payload) return;
        const errorCode = vastErrorCode(parsed.data.code);
        vastErrorsTotal.inc({ code: errorCode });
        await countVastError(errorCode, new Date());
        return;
      }
      await enqueueEvents({
        events: VAST_EVENTS[code].map((type) => ({ token, type })),
        ip: ip(req),
        userAgent: userAgent(req),
        // Players send their own page as the Referer: no page domain check (V16).
        pageDomain: null,
        webdriver: false,
        headless: false,
        receivedAt: Date.now(),
      });
    } catch (error) {
      // Rate limited or Redis down: dropped (never billed).
      logger.warn({ err: error }, 'vast tracking not queued');
    }
  }) as RequestHandler);

  router.get('/test-ad/:file', (req: Request, res: Response) => {
    const name = String(req.params.file);
    const file = TEST_VIDEO.files.find((item) => item.name === name);
    if (!file) {
      res.status(404).end();
      return;
    }
    // sendFile answers Range requests, which players need to seek and some browsers to play.
    res.sendFile(testVideoPath(file.name), {
      maxAge: 86_400_000,
      headers: { 'Content-Type': file.mime },
    });
  });
}
