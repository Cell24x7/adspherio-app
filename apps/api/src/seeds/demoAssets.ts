/**
 * Files for the demo ads: the Diwali banners and the native ad images (drawn here with sharp), and
 * the 15-second video and its poster (in ./assets). Uploaded to the public bucket under `demo/`, so the demo ads really
 * show on the publisher demo page. Local and staging demo data only.
 */
import { readFileSync } from 'node:fs';

import sharp from 'sharp';

import { putObject } from '@/lib/storage';

export interface DemoAsset {
  key: string;
  mime: string;
  bytes: number;
}

const BANNER_SIZES = [
  { width: 300, height: 250 },
  { width: 728, height: 90 },
  { width: 320, height: 50 },
  // App interstitials (plan 15 D9): phone and tablet portrait.
  { width: 320, height: 480 },
  { width: 768, height: 1024 },
] as const;

function bannerSvg(width: number, height: number): string {
  const tall = height >= 200;
  const title = Math.round(tall ? width / 7.5 : height * 0.42);
  const line = Math.round(title * 0.42);
  const text = tall
    ? `<text x="50%" y="42%" font-size="${title}" font-weight="700" fill="#fff7ed" text-anchor="middle">Diwali sale</text>
       <text x="50%" y="62%" font-size="${line * 1.6}" font-weight="700" fill="#fde047" text-anchor="middle">40% off</text>
       <text x="50%" y="80%" font-size="${line}" fill="#fff7ed" text-anchor="middle">Ethnic wear · Shree Fashion</text>`
    : `<text x="4%" y="62%" font-size="${title}" font-weight="700" fill="#fff7ed">Diwali sale <tspan fill="#fde047">40% off</tspan></text>
       <text x="96%" y="62%" font-size="${line * 1.3}" fill="#fff7ed" text-anchor="end">Shop now ›</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7c2d12"/><stop offset="1" stop-color="#ea580c"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <g font-family="Helvetica, Arial, sans-serif">${text}</g>
  </svg>`;
}

/** Native demo images (plan 14 N2): main 1200×628, square 600×600, logo 256×256. */
const NATIVE_THEMES = {
  silk: {
    from: '#831843',
    to: '#db2777',
    title: 'Silk sarees',
    line: 'Festive offer · up to 40% off',
  },
  diya: {
    from: '#7c2d12',
    to: '#f59e0b',
    title: 'Diwali gift box',
    line: 'Handmade diyas and sweets',
  },
} as const;

function nativeSvg(width: number, height: number, theme: keyof typeof NATIVE_THEMES): string {
  const { from, to, title, line } = NATIVE_THEMES[theme];
  const size = Math.round(Math.min(width, height) / 7);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${width * 0.82}" cy="${height * 0.3}" r="${Math.min(width, height) * 0.28}" fill="#fff7ed" opacity="0.18"/>
    <g font-family="Helvetica, Arial, sans-serif" fill="#fff7ed" text-anchor="middle">
      <text x="50%" y="48%" font-size="${size}" font-weight="700">${title}</text>
      <text x="50%" y="62%" font-size="${Math.round(size * 0.45)}">${line}</text>
    </g>
  </svg>`;
}

function logoSvg(size: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <rect width="100%" height="100%" rx="${size * 0.2}" fill="#7c2d12"/>
    <text x="50%" y="66%" font-family="Helvetica, Arial, sans-serif" font-size="${size * 0.5}" font-weight="700" fill="#fde047" text-anchor="middle">SF</text>
  </svg>`;
}

const svgFile = async (name: string, svg: string, format: 'png' | 'jpeg') => ({
  name,
  mime: format === 'png' ? 'image/png' : 'image/jpeg',
  body:
    format === 'png'
      ? await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer()
      : await sharp(Buffer.from(svg)).jpeg({ quality: 80, mozjpeg: true }).toBuffer(),
});

/** Builds and uploads the demo files. Returns them by file name, with their real sizes. */
export async function uploadDemoAssets(): Promise<Map<string, DemoAsset>> {
  const files: { name: string; mime: string; body: Buffer }[] = [];
  for (const { width, height } of BANNER_SIZES)
    files.push({
      name: `diwali-${width}x${height}.png`,
      mime: 'image/png',
      body: await sharp(Buffer.from(bannerSvg(width, height)))
        .png({ compressionLevel: 9 })
        .toBuffer(),
    });
  for (const theme of Object.keys(NATIVE_THEMES) as (keyof typeof NATIVE_THEMES)[]) {
    files.push(await svgFile(`native-${theme}-1200x628.jpg`, nativeSvg(1200, 628, theme), 'jpeg'));
    files.push(await svgFile(`native-${theme}-600x314.jpg`, nativeSvg(600, 314, theme), 'jpeg'));
  }
  files.push(await svgFile('native-silk-600x600.jpg', nativeSvg(600, 600, 'silk'), 'jpeg'));
  files.push(await svgFile('native-silk-300x300.jpg', nativeSvg(300, 300, 'silk'), 'jpeg'));
  files.push(await svgFile('native-logo-256.png', logoSvg(256), 'png'));
  files.push(await svgFile('native-logo-96.png', logoSvg(96), 'png'));
  for (const [name, mime] of [
    ['collection-15s.mp4', 'video/mp4'],
    ['collection-15s-poster.jpg', 'image/jpeg'],
  ] as const)
    files.push({ name, mime, body: readFileSync(new URL(`./assets/${name}`, import.meta.url)) });

  const uploaded = new Map<string, DemoAsset>();
  for (const file of files) {
    const key = `demo/${file.name}`;
    await putObject('public', key, file.body, file.mime);
    uploaded.set(file.name, { key, mime: file.mime, bytes: file.body.length });
  }
  return uploaded;
}
