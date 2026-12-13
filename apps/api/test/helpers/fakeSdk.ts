/**
 * A fake SDK client (plan 15 Batch 1 step 10): sends `/ad/v1/app/*` calls signed exactly as the
 * Android and iOS SDKs will (R4): `X-Adspherio-Ts`, and `X-Adspherio-Sig` = base64url
 * HMAC-SHA256 of `ts \n method \n path \n sha256(body)` with the app key's UTF-8 bytes.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';

import {
  SDK_HEADERS,
  SDK_PATHS,
  sdkSigningString,
  sdkUserAgent,
  type SdkAdRequest,
  type SdkDevice,
} from '@adspherio/shared';
import type { Express } from 'express';
import request from 'supertest';

export interface FakeSdkOptions {
  appId: string;
  /** The app key; null = send no signature (the public test app). */
  key: string | null;
  bundle: string;
  platform?: 'android' | 'ios';
  sdkVersion?: string;
  install?: string;
  device?: Partial<SdkDevice>;
  /** The client IP the API sees (X-Forwarded-For; the test app trusts the proxy). */
  ip?: string;
}

export interface SendOptions {
  /** Shifts the signed time (clock skew tests). */
  clockOffsetMs?: number;
  /** Signs with another key. */
  key?: string | null;
  /** Another body than the one signed (tamper tests). */
  tamper?: (body: string) => string;
  ip?: string;
}

/** The signature the SDK sends (R4). Also used by the vector test. */
export function sdkSignature(
  key: string,
  timestampMs: number | string,
  method: string,
  path: string,
  body: string,
): string {
  const hash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(sdkSigningString(timestampMs, method, path, hash))
    .digest('base64url');
}

export class FakeSdk {
  readonly platform: 'android' | 'ios';
  readonly install: string;
  readonly device: SdkDevice;
  readonly sdkVersion: string;
  ip: string;

  constructor(
    private readonly app: Express,
    private readonly options: FakeSdkOptions,
  ) {
    this.platform = options.platform ?? 'android';
    this.install = options.install ?? randomUUID();
    this.sdkVersion = options.sdkVersion ?? '1.0.0';
    this.ip = options.ip ?? '49.36.10.20';
    this.device = {
      os: this.platform,
      osVersion: this.platform === 'android' ? '14' : '18.2',
      type: 'phone',
      screen: { w: 411, h: 914 },
      orientation: 'portrait',
      lang: ['en-IN'],
      conn: 'wifi',
      emu: false,
      root: false,
      ...options.device,
    };
  }

  get userAgent(): string {
    return sdkUserAgent({
      platform: this.platform,
      sdkVersion: this.sdkVersion,
      osVersion: this.device.osVersion,
      deviceType: this.device.type,
    });
  }

  private base() {
    return {
      v: 1 as const,
      app: { id: this.options.appId, bundle: this.options.bundle, version: '4.2.0' },
      sdk: { platform: this.platform, version: this.sdkVersion },
      device: this.device,
      install: this.install,
    };
  }

  /** Sends a signed POST with the exact bytes that were signed. */
  async post(path: string, payload: unknown, send: SendOptions = {}) {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const ts = Date.now() + (send.clockOffsetMs ?? 0);
    const key = send.key === undefined ? this.options.key : send.key;
    let call = request(this.app)
      .post(path)
      .set('Content-Type', 'application/json')
      .set('User-Agent', this.userAgent)
      .set('X-Forwarded-For', send.ip ?? this.ip)
      .set(SDK_HEADERS.app, this.options.appId);
    if (key) {
      call = call
        .set(SDK_HEADERS.timestamp, String(ts))
        .set(SDK_HEADERS.signature, sdkSignature(key, ts, 'POST', path, body));
    }
    return call.send(send.tamper ? send.tamper(body) : body);
  }

  init(send: SendOptions = {}) {
    return this.post(SDK_PATHS.init, this.base(), send);
  }

  /** `/app/request` for a unit; `extra` adds slot, count, loc or test. */
  request(
    unit: string,
    extra: Partial<Pick<SdkAdRequest, 'slot' | 'count' | 'loc' | 'test'>> & {
      device?: Partial<SdkDevice>;
      bundle?: string;
    } = {},
    send: SendOptions = {},
  ) {
    const { device, bundle, ...rest } = extra;
    const base = this.base();
    return this.post(
      SDK_PATHS.request,
      {
        ...base,
        app: bundle ? { ...base.app, bundle } : base.app,
        device: { ...base.device, ...device },
        unit,
        ...rest,
      },
      send,
    );
  }

  /** `/app/events` with `[token, type, watched?]` events. */
  events(
    events: [token: string, type: string, watched?: number][],
    extra: { bundle?: string; install?: string; emu?: boolean; root?: boolean } = {},
    send: SendOptions = {},
  ) {
    return this.post(
      SDK_PATHS.events,
      {
        v: 1,
        app: this.options.appId,
        bundle: extra.bundle ?? this.options.bundle,
        install: extra.install ?? this.install,
        sdk: { platform: this.platform, version: this.sdkVersion },
        emu: extra.emu ?? this.device.emu,
        root: extra.root ?? this.device.root,
        e: events.map(([t, y, w]) => ({ t, y, ...(w !== undefined ? { w } : {}) })),
      },
      send,
    );
  }
}
