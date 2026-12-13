/**
 * Makes the 10-second in-stream test video (plan 14 V17) in `assets/test-ad/`:
 *   pnpm --filter @adspherio/api exec tsx scripts/make-test-ad-video.ts
 * One still frame drawn with sharp (ffmpeg builds without drawtext are common), a bar that grows
 * over the 10 seconds and silent audio, as H.264/AAC MP4 and VP8/Opus WebM at 640×360, each well
 * under 300 KB. Needs ffmpeg with libx264, libvpx and libopus (FFMPEG_PATH or on the PATH).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import sharp from 'sharp';

const WIDTH = 640;
const HEIGHT = 360;
const SECONDS = 10;
const OUT = resolve(process.cwd(), 'assets/test-ad');
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';

const frame = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
  <rect width="100%" height="100%" fill="#0f172a"/>
  <rect x="24" y="24" width="${WIDTH - 48}" height="${HEIGHT - 48}" rx="18" fill="#1e293b"/>
  <text x="50%" y="140" text-anchor="middle" font-family="Helvetica, Arial, sans-serif"
    font-size="40" font-weight="700" fill="#f8fafc">Adspherio test ad</text>
  <text x="50%" y="190" text-anchor="middle" font-family="Helvetica, Arial, sans-serif"
    font-size="22" fill="#cbd5e1">Your in-stream video unit works</text>
  <text x="50%" y="226" text-anchor="middle" font-family="Helvetica, Arial, sans-serif"
    font-size="16" fill="#94a3b8">Test mode: never billed</text>
  <rect x="80" y="276" width="${WIDTH - 160}" height="10" rx="5" fill="#334155"/>
</svg>`;

const dir = mkdtempSync(join(tmpdir(), 'adspherio-test-ad-'));
try {
  const still = join(dir, 'frame.png');
  await sharp(Buffer.from(frame)).png().toFile(still);
  // The bar slides in from the left over the 10 seconds; the frame's own left edge is laid back
  // over it, so it only shows inside the track.
  const track = WIDTH - 160;
  const video = [
    '-loop',
    '1',
    '-framerate',
    '25',
    '-t',
    String(SECONDS),
    '-i',
    still,
    '-f',
    'lavfi',
    '-t',
    String(SECONDS),
    '-i',
    `color=c=0xf97316:s=${String(track)}x10:r=25`,
    '-f',
    'lavfi',
    '-t',
    String(SECONDS),
    '-i',
    'anullsrc=r=48000:cl=mono',
    '-filter_complex',
    `[0:v]split[a][b];[b]crop=80:10:0:276[edge];` +
      `[a][1:v]overlay=x='80-${String(track)}+t*${String(track / SECONDS)}':y=276[m];` +
      `[m][edge]overlay=0:276,format=yuv420p[v]`,
    '-map',
    '[v]',
    '-map',
    '2:a',
    '-t',
    String(SECONDS),
  ];
  const run = (args: string[]) =>
    execFileSync(ffmpeg, ['-v', 'error', '-y', ...video, ...args], { stdio: 'inherit' });
  run([
    '-c:v',
    'libx264',
    '-profile:v',
    'main',
    '-preset',
    'veryslow',
    '-crf',
    '30',
    '-g',
    '50',
    '-c:a',
    'aac',
    '-b:a',
    '24k',
    '-movflags',
    '+faststart',
    join(OUT, 'test-ad.mp4'),
  ]);
  run([
    '-c:v',
    'libvpx',
    '-b:v',
    '160k',
    '-crf',
    '12',
    '-qmax',
    '40',
    '-g',
    '50',
    '-deadline',
    'good',
    '-c:a',
    'libopus',
    '-b:a',
    '24k',
    join(OUT, 'test-ad.webm'),
  ]);
  for (const name of ['test-ad.mp4', 'test-ad.webm'])
    process.stdout.write(`${name}: ${String(statSync(join(OUT, name)).size)} bytes\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
