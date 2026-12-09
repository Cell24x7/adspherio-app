/**
 * Files for the demo ads: the Diwali banners (drawn here with sharp) and the 15-second video and
 * its poster (in ./assets). Uploaded to the public bucket under `demo/`, so the demo ads really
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
