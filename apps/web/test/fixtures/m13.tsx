/** Shared fixtures of the plan 15 (M13) web tests: an app, its keys and its units. */
import type {
  AdUnitInfo,
  AppInfo,
  AppLookupPreview,
  AppSdkVersions,
  AppUnitCode,
} from '@adspherio/shared';

import { site, unit } from './m12';

/** Fake app keys: never real, only for the tests. */
export const FAKE_KEY_1 = 'fake-app-key-one-0000000000000000000000000000'; // gitleaks:allow
export const FAKE_KEY_2 = 'fake-app-key-two-1111111111111111111111111111'; // gitleaks:allow

export const app = (over: Partial<AppInfo> = {}): AppInfo => ({
  ...site({
    id: 'a1',
    publicId: 'app1pub',
    kind: 'app',
    domain: 'example-games.in',
    name: 'Cricket Quiz',
    primaryCategory: 'sports',
    secondaryCategory: null,
    status: 'pending_verification',
    adUnitCount: 0,
    verification: {
      token: 't',
      method: null,
      verifiedAt: null,
      lastCheckedAt: null,
      lastCheckOk: null,
      failingSince: null,
      instructions: {
        metaTag: '',
        htmlFileUrl: '',
        htmlFileContent: '',
        dnsTxtName: '',
        dnsTxtValue: '',
      },
    },
    adsTxt: { status: 'unknown', lastCheckedAt: null, line: 'adspherio.com, pub-123, DIRECT' },
  }),
  app: {
    platform: 'android',
    storeId: 'in.example.cricketquiz',
    bundleId: 'in.example.cricketquiz',
    storeUrl: 'https://play.google.com/store/apps/details?id=in.example.cricketquiz',
    iconUrl: null,
    developerName: 'Example Games',
    developerUrl: 'https://example-games.in',
    storeGenre: 'GAME_TRIVIA',
    storeStatus: 'live',
    lastLookupAt: '2026-12-13T10:00:00.000Z',
    shareLocation: false,
  },
  keys: [{ id: 'k1', key: FAKE_KEY_1, createdAt: '2026-12-13T10:00:00.000Z' }],
  ...over,
});

export const preview = (over: Partial<AppLookupPreview> = {}): AppLookupPreview => ({
  platform: 'android',
  storeId: 'in.example.cricketquiz',
  storeUrl: 'https://play.google.com/store/apps/details?id=in.example.cricketquiz',
  storeStatus: 'live',
  name: 'Cricket Quiz',
  bundleId: 'in.example.cricketquiz',
  iconDataUrl: null,
  developerName: 'Example Games',
  developerUrl: 'https://example-games.in',
  developerDomain: 'example-games.in',
  storeGenre: 'SPORTS',
  suggestedCategory: 'sports',
  forChildren: false,
  alreadyAdded: false,
  ...over,
});

export const appCode = (over: Partial<AppUnitCode> = {}): AppUnitCode => ({
  kind: 'app',
  platform: 'android',
  gradle: 'implementation("com.adspherio:sdk:1.0.0")',
  kotlinInit: 'Adspherio.initialize(this, "app1pub", "YOUR_APP_KEY", AdspherioConfig())',
  kotlinUnit: 'val banner = BannerView(this, "unit9", AdSize.BANNER_320x50)',
  spm: '.package(url: "https://github.com/adspherio/adspherio-ios", from: "1.0.0")',
  podfile: "pod 'Adspherio', :git => 'https://github.com/adspherio/adspherio-ios.git'",
  swiftInit: 'Adspherio.initialize(appId: "app1pub", appKey: "YOUR_APP_KEY")',
  swiftUnit: 'let banner = BannerView(unitId: "unit9", size: .banner320x50)',
  ...over,
});

export const appUnit = (over: Partial<AdUnitInfo> = {}): AdUnitInfo =>
  unit({
    id: 'u9',
    siteId: 'a1',
    publicId: 'unit9',
    name: 'Home bottom',
    sizes: ['320x50'],
    placement: 'footer',
    code: appCode(),
    ...over,
  });

export const sdkVersions = (versions: AppSdkVersions['versions'] = []): AppSdkVersions => ({
  platform: 'android',
  latest: '1.2.0',
  minSupported: '1.1.0',
  versions,
});
