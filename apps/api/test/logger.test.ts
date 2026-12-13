/** Request logs never hold ad server query strings (security review M3). */
import { describe, expect, it } from 'vitest';

import { AD_SERVER_PATH } from '@/app';
import { requestLogSerializer } from '@/lib/logger';

const serialize = requestLogSerializer([AD_SERVER_PATH]);

describe('request log serializer', () => {
  it('drops the query string and Referer of ad server calls', () => {
    const logged = serialize({
      id: 'req-1',
      method: 'GET',
      url: '/ad/v1/conv.gif?g=goalkey_purchase_0001&c=abcdefghijklmnop1234&o=ORDER-77',
      query: { g: 'goalkey_purchase_0001', c: 'abcdefghijklmnop1234', o: 'ORDER-77' },
      headers: {
        'user-agent': 'test',
        referer: 'https://shop.example/thanks?order=ORDER-77&adsp_cid=abcdefghijklmnop1234',
      },
    });
    expect(logged).toEqual({
      id: 'req-1',
      method: 'GET',
      url: '/ad/v1/conv.gif',
      headers: { 'user-agent': 'test' },
    });
    expect(JSON.stringify(logged)).not.toContain('ORDER-77');
    expect(JSON.stringify(logged)).not.toContain('abcdefghijklmnop1234');
    expect(serialize({ url: '/ad/v1/click?t=token' }).url).toBe('/ad/v1/click');
  });

  it('never logs the page texts of an ad request (plan 14 I6)', () => {
    const logged = serialize({
      method: 'POST',
      url: '/ad/v1/request',
      headers: { 'user-agent': 'test' },
      body: { s: 'SITE1234', u: 'UNIT1234', pt: 'Paneer recipe', pd: 'Secret page text' },
    });
    expect(logged).toEqual({
      method: 'POST',
      url: '/ad/v1/request',
      headers: { 'user-agent': 'test' },
    });
    expect(JSON.stringify(logged)).not.toContain('Paneer');
  });

  it('leaves other requests as they are', () => {
    const request = {
      url: '/api/v1/reports?from=2026-12-01',
      query: { from: '2026-12-01' },
      headers: { referer: 'https://app.example/reports' },
    };
    expect(serialize(request)).toEqual(request);
    // A path that only starts with the same letters is not the ad server.
    expect(serialize({ url: '/ad/v10?x=1' }).url).toBe('/ad/v10?x=1');
  });
});
