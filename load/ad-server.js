/**
 * Load test for the ad server (SRV-08, QA-04): ad requests, and impression events for the ads that
 * fill. Each request comes from a different Indian IP (X-Forwarded-For; the API must run with
 * TRUST_PROXY=1), so per-IP limits behave as they do with real visitors.
 *
 *   k6 run -e BASE_URL=http://localhost:4800 -e SITE=<site id> -e UNITS=<unit>,<unit> \
 *     -e PAGE_URL=https://www.example.com/news load/ad-server.js
 *
 * App traffic (plan 15, QA2-01): with APP, APP_BUNDLE, APP_UNITS and APP_KEY set, a second
 * scenario sends what the Android and iOS SDKs send: signed `/ad/v1/app/request` calls from
 * random installs, then the `rendered` and `viewable` events of the ads that fill. APP_RATE
 * (default 40% of RATE) is its rate; the website scenario keeps RATE. SITE and UNITS may be left
 * out to load the app side only.
 *
 * Target (plan 11 H9): 95% of ad requests under 50 ms at 200 requests per second per instance.
 */
import { check } from 'k6';
import crypto from 'k6/crypto';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:4800';
const SITE = __ENV.SITE;
const UNITS = (__ENV.UNITS || '').split(',').filter(Boolean);
const PAGE_URL = __ENV.PAGE_URL || 'https://www.example.com/';
const RATE = Number(__ENV.RATE || 200);
const DURATION = __ENV.DURATION || '60s';
const APP = __ENV.APP;
const APP_BUNDLE = __ENV.APP_BUNDLE;
const APP_UNITS = (__ENV.APP_UNITS || '').split(',').filter(Boolean);
const APP_KEY = __ENV.APP_KEY || '';
const APP_RATE = Number(__ENV.APP_RATE || Math.round(RATE * 0.4));

const web = Boolean(SITE) && UNITS.length > 0;
const app = Boolean(APP) && Boolean(APP_BUNDLE) && APP_UNITS.length > 0;
if (!web && !app)
  throw new Error('Set SITE and UNITS, or APP, APP_BUNDLE, APP_UNITS and APP_KEY (see the top)');
if (app && !APP_KEY && APP !== 'adsp-test-app') throw new Error('Set APP_KEY to sign app calls');

const filled = new Rate('ad_filled');
const appFilled = new Rate('app_ad_filled');
const eventsSent = new Counter('events_sent');

const arrival = (rate, exec) => ({
  executor: 'constant-arrival-rate',
  exec,
  rate,
  timeUnit: '1s',
  duration: DURATION,
  preAllocatedVUs: 50,
  maxVUs: 400,
});

export const options = {
  scenarios: {
    ...(web ? { ads: arrival(RATE, 'website') } : {}),
    ...(app ? { app: arrival(APP_RATE, 'appSdk') } : {}),
  },
  thresholds: {
    ...(web
      ? {
          'http_req_duration{endpoint:request}': ['p(95)<50'],
          'http_req_failed{endpoint:request}': ['rate<0.01'],
          'http_req_duration{endpoint:events}': ['p(95)<50'],
        }
      : {}),
    ...(app
      ? {
          'http_req_duration{endpoint:app_request}': ['p(95)<50'],
          'http_req_failed{endpoint:app_request}': ['rate<0.01'],
          'http_req_duration{endpoint:app_events}': ['p(95)<50'],
        }
      : {}),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const AGENTS = [
  'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
];
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const octet = () => Math.floor(Math.random() * 254) + 1;
/** A random address in 49.36.0.0/14 (a large Indian mobile network). */
const indianIp = () => `49.${36 + Math.floor(Math.random() * 4)}.${octet()}.${octet()}`;

/** A website visitor's ad request and, when it fills, its events. */
export function website() {
  const headers = {
    'Content-Type': 'text/plain',
    'User-Agent': pick(AGENTS),
    'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8',
    'X-Forwarded-For': indianIp(),
  };
  const body = JSON.stringify({
    s: SITE,
    u: pick(UNITS),
    url: PAGE_URL,
    w: 728,
    l: ['en-IN', 'hi'],
    fp: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
  });
  const res = http.post(`${BASE_URL}/ad/v1/request`, body, {
    headers,
    tags: { endpoint: 'request' },
  });
  check(res, { 'ad request 200': (r) => r.status === 200 });
  const answer = res.status === 200 ? res.json() : null;
  filled.add(Boolean(answer && answer.fill));
  if (answer && answer.fill && answer.token) {
    const events = http.post(
      `${BASE_URL}/ad/v1/events`,
      JSON.stringify({
        url: PAGE_URL,
        e: [
          { t: answer.token, y: 'rendered' },
          { t: answer.token, y: 'viewable' },
        ],
      }),
      { headers, tags: { endpoint: 'events' } },
    );
    check(events, { 'events 204': (r) => r.status === 204 });
    eventsSent.add(1);
  }
}

// ---------------------------------------------------------------------------------------------
// App (SDK) traffic: the same calls, body and signature as sdks/contract/v1.
// ---------------------------------------------------------------------------------------------

const PHONES = [
  { os: 'android', osVersion: '14', ua: 'AdspherioSDK/1.0.0 (Linux; Android 14; Mobile)' },
  { os: 'android', osVersion: '13', ua: 'AdspherioSDK/1.0.0 (Linux; Android 13; Mobile)' },
  {
    os: 'ios',
    osVersion: '18.2',
    ua: 'AdspherioSDK/1.0.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)',
  },
];
const hex = (count) =>
  Array.from({ length: count }, () => Math.floor(Math.random() * 16).toString(16)).join('');
/** A random install id, as the SDK makes one on the phone (UUID v4). */
const installId = () =>
  `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;

/** POSTs a signed SDK call (contract v1: HMAC-SHA256 of ts, method, path and the body's hash). */
function signedPost(path, body, phone, ip, endpoint) {
  const ts = String(Date.now());
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': phone.ua,
    'X-Forwarded-For': ip,
    'X-Adspherio-App': APP,
    'X-Adspherio-Ts': ts,
  };
  if (APP_KEY) {
    const signing = `${ts}\nPOST\n${path}\n${crypto.sha256(body, 'hex')}`;
    headers['X-Adspherio-Sig'] = crypto.hmac('sha256', APP_KEY, signing, 'base64rawurl');
  }
  return http.post(`${BASE_URL}${path}`, body, { headers, tags: { endpoint } });
}

/** One SDK ad request from a new install and, when it fills, its events. */
export function appSdk() {
  const phone = pick(PHONES);
  const ip = indianIp();
  const install = installId();
  const sdk = { platform: phone.os, version: '1.0.0' };
  const device = {
    os: phone.os,
    osVersion: phone.osVersion,
    type: 'phone',
    screen: { w: 411, h: 914 },
    orientation: 'portrait',
    lang: ['en-IN', 'hi-IN'],
    conn: Math.random() < 0.6 ? 'cellular' : 'wifi',
    emu: false,
    root: false,
  };
  const res = signedPost(
    '/ad/v1/app/request',
    JSON.stringify({
      v: 1,
      app: { id: APP, bundle: APP_BUNDLE, version: '1.0.0' },
      unit: pick(APP_UNITS),
      sdk,
      device,
      install,
      slot: { w: 320, h: 50 },
    }),
    phone,
    ip,
    'app_request',
  );
  check(res, { 'app ad request 200': (r) => r.status === 200 });
  const answer = res.status === 200 ? res.json() : null;
  appFilled.add(Boolean(answer && answer.fill));
  if (answer && answer.fill && answer.token) {
    const events = signedPost(
      '/ad/v1/app/events',
      JSON.stringify({
        v: 1,
        app: APP,
        bundle: APP_BUNDLE,
        install,
        sdk,
        emu: false,
        root: false,
        e: [
          { t: answer.token, y: 'rendered' },
          { t: answer.token, y: 'viewable' },
        ],
      }),
      phone,
      ip,
      'app_events',
    );
    check(events, { 'app events 204': (r) => r.status === 204 });
    eventsSent.add(1);
  }
}
