/**
 * In-stream video (VST-01, VST-02; plan 14 V13, V20): what IAB VAST error codes mean, for the admin
 * dashboard, and the player examples of the in-stream code dialog.
 */

/** IAB VAST 4.2 error codes (section 2.3.6), in plain words. `other` = a code the IAB does not define. */
export const VAST_ERROR_LABELS: Readonly<Record<string, string>> = {
  '100': 'The player could not read the XML',
  '101': 'The XML did not match the VAST schema',
  '102': 'The player does not support this VAST version',
  '200': 'The ad did not fit what the player expected',
  '201': 'The player expected a different ad type (linear or not)',
  '202': 'The ad was not the length the player expected',
  '203': 'The ad was not the size the player expected',
  '204': 'The ad category was blocked by the player',
  '205': 'The ad breaks the player’s ad rules',
  '206': 'The player skipped the ad (for example the break was cancelled)',
  '300': 'Wrapper error',
  '301': 'Timeout while following a wrapper',
  '302': 'Too many wrappers',
  '303': 'No ad answer after following wrappers',
  '400': 'The video could not play',
  '401': 'The video file was not found',
  '402': 'The video file took too long to load',
  '403': 'No video file the player can play',
  '405': 'The video file could not be shown',
  '406': 'A needed video file was missing',
  '407': 'The video file was not ready yet',
  '408': 'The video file type is not supported',
  '409': 'The video file is too big',
  '410': 'The video file failed to load in time',
  '500': 'Non-linear ad error',
  '501': 'Non-linear ad did not fit',
  '502': 'Non-linear ad file not found',
  '503': 'No non-linear file the player can show',
  '600': 'Companion ad error',
  '601': 'Companion ad did not fit',
  '602': 'Companion ad could not be shown',
  '603': 'Companion ad file not found',
  '604': 'No companion file the player can show',
  '900': 'Unknown error',
  '901': 'VPAID error',
  other: 'A code the IAB does not define (or the player sent none)',
};

export const vastErrorLabel = (code: string) => VAST_ERROR_LABELS[code] ?? VAST_ERROR_LABELS.other!;

/** The tag URL for a player: the page address (without query or hash) and a cache buster. */
export interface VastExample {
  key: 'videojs' | 'jwplayer' | 'ima';
  label: string;
  intro: string;
  code: string;
}

/**
 * Copy-ready player examples. `&url=` is the page the video is on (origin and path only, like the
 * ad tag sends) and `&cb=` a fresh number for every ad break; mid-rolls ask at the break, because
 * the links in the answer work for 60 minutes.
 */
export function vastExamples(vastUrl: string, position: 'pre_roll' | 'mid_roll'): VastExample[] {
  const mid = position === 'mid_roll';
  const tag = JSON.stringify(vastUrl);
  return [
    {
      key: 'videojs',
      label: 'Video.js + IMA',
      intro: mid
        ? 'Load Video.js 8, videojs-contrib-ads, the Google IMA SDK and videojs-ima. This plays an ad when the video starts and asks for a new one at the break (as in our demo page).'
        : 'Load Video.js 8, videojs-contrib-ads, the Google IMA SDK and videojs-ima, then add this after your player.',
      code: [
        `var ADSPHERIO_VAST = ${tag};`,
        'function adspherioTag() {',
        "  return ADSPHERIO_VAST + '&url=' + encodeURIComponent(location.origin + location.pathname) + '&cb=' + Date.now();",
        '}',
        "var player = videojs('my-video');",
        'player.ima({ adTagUrl: adspherioTag() });',
        ...(mid
          ? [
              '// At the break (for example after 30 seconds), ask for a fresh ad:',
              'var asked = false;',
              "player.on('timeupdate', function () {",
              '  if (!asked && player.currentTime() >= 30) {',
              '    asked = true;',
              '    player.ima.changeAdTag(adspherioTag());',
              '    player.ima.requestAds();',
              '  }',
              '});',
            ]
          : []),
      ].join('\n'),
    },
    {
      key: 'jwplayer',
      label: 'JW Player',
      intro:
        'JW Player fills in __page-url__ and __random-number__ itself. Use the VAST client in your player setup.',
      code: [
        "jwplayer('my-video').setup({",
        "  file: 'https://example.com/your-video.mp4',",
        '  advertising: {',
        "    client: 'vast',",
        `    schedule: [{ offset: ${mid ? '30' : "'pre'"}, tag: ${JSON.stringify(`${vastUrl}&url=__page-url__&cb=__random-number__`)} }],`,
        '  },',
        '});',
      ].join('\n'),
    },
    {
      key: 'ima',
      label: 'Google IMA SDK',
      intro: `With the IMA SDK for HTML5 directly: set the tag on the ads request${mid ? ' when the break starts' : ' before the video starts'}.`,
      code: [
        'var adsRequest = new google.ima.AdsRequest();',
        `adsRequest.adTagUrl = ${tag} +`,
        "  '&url=' + encodeURIComponent(location.origin + location.pathname) +",
        "  '&cb=' + Date.now();",
        'adsRequest.linearAdSlotWidth = 640;',
        'adsRequest.linearAdSlotHeight = 360;',
        'adsLoader.requestAds(adsRequest);',
      ].join('\n'),
    },
  ];
}
