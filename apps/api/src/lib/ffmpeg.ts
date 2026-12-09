/**
 * ffprobe and ffmpeg for video ads (CRE-02, plan 06 A6). Arguments are passed as an array (never
 * through a shell), with time limits, so a bad file cannot run commands or hang the worker.
 */
import { execFile } from 'node:child_process';

import { env } from '@/config/env';

export interface VideoProbe {
  /** Video codec name from ffprobe, for example `h264`, `vp9`. */
  codec: string;
  width: number;
  height: number;
  durationMs: number;
  /** Container format names, for example `mov,mp4,m4a,3gp,3g2,mj2` or `matroska,webm`. */
  container: string;
}

export interface MediaTools {
  probe: (file: string) => Promise<VideoProbe>;
  /** Writes one JPEG frame taken at `atSeconds` (or the first frame of a shorter video). */
  poster: (input: string, output: string, atSeconds: number) => Promise<void>;
  /** Writes an H.264 / AAC MP4 at most 720 pixels high. */
  transcode720: (input: string, output: string) => Promise<void>;
}

export class MediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaError';
  }
}

function run(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.toString().trim().split('\n').at(-1) ?? error.message;
          reject(new MediaError(`${command} failed: ${detail.slice(0, 300)}`));
          return;
        }
        resolve(stdout.toString());
      },
    );
  });
}

interface FfprobeOutput {
  streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number }[];
  format?: { duration?: string; format_name?: string };
}

/** Parses `ffprobe -print_format json -show_streams -show_format` output. */
export function parseProbe(json: string): VideoProbe {
  let data: FfprobeOutput;
  try {
    data = JSON.parse(json) as FfprobeOutput;
  } catch {
    throw new MediaError('The file could not be read as a video');
  }
  const video = data.streams?.find((stream) => stream.codec_type === 'video');
  if (!video?.codec_name || !video.width || !video.height)
    throw new MediaError('The file has no video track');
  const seconds = Number(data.format?.duration);
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw new MediaError('The video length could not be read');
  return {
    codec: video.codec_name,
    width: video.width,
    height: video.height,
    durationMs: Math.round(seconds * 1000),
    container: data.format?.format_name ?? '',
  };
}

export const ffmpegTools: MediaTools = {
  async probe(file) {
    const out = await run(
      env.FFPROBE_PATH,
      ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file],
      30_000,
    );
    return parseProbe(out);
  },
  async poster(input, output, atSeconds) {
    await run(
      env.FFMPEG_PATH,
      [
        '-v',
        'error',
        '-y',
        '-ss',
        atSeconds.toString(),
        '-i',
        input,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        '-f',
        'image2',
        output,
      ],
      60_000,
    );
  },
  async transcode720(input, output) {
    await run(
      env.FFMPEG_PATH,
      [
        '-v',
        'error',
        '-y',
        '-i',
        input,
        '-vf',
        "scale=-2:'min(720,ih)'",
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        output,
      ],
      10 * 60_000,
    );
  },
};
