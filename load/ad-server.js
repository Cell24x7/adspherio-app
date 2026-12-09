/**
 * Load test for the ad server (SRV-08, QA-04): ad requests, and impression events for the ads that
 * fill. Each request comes from a different Indian IP (X-Forwarded-For; the API must run with
 * TRUST_PROXY=1), so per-IP limits behave as they do with real visitors.
 *
 *   k6 run -e BASE_URL=http://localhost:4800 -e SITE=<site id> -e UNITS=<unit>,<unit> \
 *     -e PAGE_URL=https://www.example.com/news load/ad-server.js
 *
 * Target (plan 11 H9): 95% of ad requests under 50 ms at 200 requests per second per instance.
 */
import { check } from 'k6';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:4800';
const SITE = __ENV.SITE;
const UNITS = (__ENV.UNITS || '').split(',').filter(Boolean);
const PAGE_URL = __ENV.PAGE_URL || 'https://www.example.com/';
const RATE = Number(__ENV.RATE || 200);
const DURATION = __ENV.DURATION || '60s';

if (!SITE || UNITS.length === 0) throw new Error('Set SITE and UNITS (see the comment at the top)');

const filled = new Rate('ad_filled');
const eventsSent = new Counter('events_sent');

export const options = {
  scenarios: {
    ads: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 50,
      maxVUs: 400,
    },
  },
  thresholds: {
    'http_req_duration{endpoint:request}': ['p(95)<50'],
    'http_req_failed{endpoint:request}': ['rate<0.01'],
    'http_req_duration{endpoint:events}': ['p(95)<50'],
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

export default function () {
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
