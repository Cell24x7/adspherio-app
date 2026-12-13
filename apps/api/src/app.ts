import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';

import { env, type Env } from '@/config/env';
import { QUEUE, getQueue } from '@/jobs/queues';
import { logger, requestLogSerializer } from '@/lib/logger';
import { metricsHandler, metricsMiddleware } from '@/lib/metrics';
import { requireBearerToken } from '@/middleware/bearerToken';
import { createErrorHandler } from '@/middleware/errorHandler';
import { notFound } from '@/middleware/notFound';
import { requestId } from '@/middleware/requestId';
import {
  BULL_BOARD_PATH,
  createBullBoardRouter,
  type BullBoardOptions,
} from '@/modules/admin/bullBoard';
import { healthRouter } from '@/modules/health/health.routes';
import { paymentWebhookRouter } from '@/modules/payments/webhook.routes';
import { serveLocalConv, serveLocalTag } from '@/modules/serving/localTag';
import { appAdRouter } from '@/modules/serving/app.routes';
import { adServerRouter } from '@/modules/serving/serving.routes';
import { conversionPostbackRouter } from '@/modules/conversions/conversion.routes';
import { createApiRouter } from '@/routes';

export type AppEnv = Env['APP_ENV'];

export const PUBLIC_CONTACT_PATH = '/api/v1/public/contact';
export const PUBLIC_SELLERS_PATH = '/api/v1/public/sellers.json';
/** The ad server (plan 07 G1): public, cookie-free, CORS `*`. */
export const AD_SERVER_PATH = '/ad/v1';
/**
 * VAST tags (plan 14 V15): Google IMA requests them with credentials, so this one path echoes the
 * request Origin with `Access-Control-Allow-Credentials: true` and `Vary: Origin`. Safe because the
 * ad server never reads or sets cookies (tested: no `Set-Cookie`).
 */
export const VAST_PATH = `${AD_SERVER_PATH}/vast`;

/** Website origins allowed to post the contact form: adspherio.com, and its dev servers locally. */
export function publicSiteOriginsFor(appEnv: AppEnv): string[] {
  const origins = [new URL(env.PUBLIC_SITE_URL).origin];
  if (appEnv === 'local') origins.push('http://localhost:3000', 'http://localhost:4700');
  return origins;
}

export interface AppOptions {
  appEnv?: AppEnv;
  corsOrigins?: readonly string[];
  /** Origins allowed to post the contact form. Default: PUBLIC_SITE_URL (+ dev servers locally). */
  publicSiteOrigins?: readonly string[];
  /** Extra routes mounted before the 404 handler (used by tests). */
  configure?: (app: Express) => void;
  /**
   * Job dashboard. Default: on for local and staging when BULL_BOARD_USER/PASSWORD are set,
   * off in tests. Always off in production, whatever is passed.
   */
  bullBoard?: BullBoardOptions | false;
  /** Bearer token for /metrics and debug-error. Default: METRICS_TOKEN. */
  metricsToken?: string;
  /** What to serve (plan 11 H8). Default: API_ROLE. */
  role?: Env['API_ROLE'];
}

function resolveBullBoard(
  appEnv: AppEnv,
  option: AppOptions['bullBoard'],
): BullBoardOptions | false {
  if (appEnv === 'production') return false;
  if (option !== undefined) return option;
  if (appEnv === 'test' || !env.BULL_BOARD_USER || !env.BULL_BOARD_PASSWORD) return false;
  return {
    queues: Object.values(QUEUE).map((name) => getQueue(name)),
    user: env.BULL_BOARD_USER,
    password: env.BULL_BOARD_PASSWORD,
  };
}

/** Builds the Express app without listening, so tests can call it directly. */
export function createApp(options: AppOptions = {}): Express {
  const appEnv = options.appEnv ?? env.APP_ENV;
  const allowedOrigins = new Set(options.corsOrigins ?? env.CORS_ORIGINS);
  const metricsToken = options.metricsToken ?? env.METRICS_TOKEN;
  const role = options.role ?? env.API_ROLE;
  const servesApp = role !== 'ads';
  const servesAds = role !== 'app';
  const app = express();

  // 1. Real client IP behind Render / Cloudflare
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');
  // 2. Request ID
  app.use(requestId);
  // 3. Request logging (skips /health)
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => (res as express.Response).locals.requestId,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
      customProps: (_req, res) => ({ requestId: (res as express.Response).locals.requestId }),
      // No query strings of ad server calls in the logs: they hold click ids and order ids.
      serializers: { req: requestLogSerializer([AD_SERVER_PATH]) },
    }),
  );
  // Request duration and count by route pattern; GET /metrics for Grafana (bearer token)
  app.use(metricsMiddleware);
  app.get('/metrics', requireBearerToken(metricsToken), metricsHandler);

  // Job dashboard (own auth and CSP, so it is mounted before the global helmet)
  const bullBoard = servesApp && resolveBullBoard(appEnv, options.bullBoard);
  if (bullBoard) app.use(BULL_BOARD_PATH, createBullBoardRouter(bullBoard));

  // 4–8. Security headers, CORS, compression, body and cookie parsing
  app.use(helmet());
  // CORS by path (plan 08): sellers.json is open to all; the contact form only to the website;
  // everything else only to the web app, with cookies.
  const siteOrigins = new Set(options.publicSiteOrigins ?? publicSiteOriginsFor(appEnv));
  app.use(
    cors((req, callback) => {
      const path = (req as express.Request).path;
      // `origin: true` echoes the Origin (any site may embed a player) and the cors package adds
      // `Vary: Origin`; without an Origin no CORS headers are sent.
      if (path === VAST_PATH) {
        callback(null, { origin: true, credentials: true, methods: ['GET', 'HEAD', 'OPTIONS'] });
        return;
      }
      if (path === PUBLIC_SELLERS_PATH || path.startsWith(`${AD_SERVER_PATH}/`)) {
        callback(null, { origin: '*', credentials: false });
        return;
      }
      if (path === PUBLIC_CONTACT_PATH) {
        callback(null, {
          origin: (origin, done) => done(null, origin === undefined || siteOrigins.has(origin)),
          credentials: false,
        });
        return;
      }
      callback(null, {
        origin: (origin, done) => done(null, origin === undefined || allowedOrigins.has(origin)),
        credentials: true,
      });
    }),
  );
  app.use(compression());
  // Payment webhooks need the raw body for the signature check, so they come before express.json.
  if (servesApp) app.use('/api/v1/payments/webhooks', paymentWebhookRouter);
  // Signed conversion postbacks (CNV-02) need the raw body too.
  if (servesAds) app.use(`${AD_SERVER_PATH}/conv/postback`, conversionPostbackRouter);
  // The SDKs' calls are signed over the exact body bytes (plan 15 R4), so they come before it too.
  if (servesAds) app.use(`${AD_SERVER_PATH}/app`, appAdRouter);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // 9. Routes
  app.use(healthRouter);
  if (servesAds) {
    app.use(AD_SERVER_PATH, adServerRouter);
    // The built ad tag, for local development only (the CDN serves it elsewhere).
    if (appEnv === 'local' || appEnv === 'test') {
      app.get('/tag.js', serveLocalTag);
      app.get('/conv.js', serveLocalConv);
    }
  }
  if (servesApp) app.use('/api/v1', createApiRouter({ appEnv, metricsToken, allowedOrigins }));
  options.configure?.(app);

  // 10–11. 404 and errors
  app.use(notFound);
  app.use(createErrorHandler({ exposeInternal: appEnv === 'local' || appEnv === 'test' }));

  return app;
}
