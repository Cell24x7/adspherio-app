/**
 * Video processing job (CRE-02, plan 06 A6): download the upload, check it with ffprobe, make a
 * poster and, when needed, a 720p H.264 copy. Then the ad (or its pending change) is marked
 * `ready` or `failed`, and a ready ad in a submitted campaign goes to review.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AdStatus, CampaignStatus, matchesAspectRatio, toIST } from '@adspherio/shared';

import type { MediaJobData } from '@/jobs/queues';
import { MediaError, ffmpegTools, type MediaTools, type VideoProbe } from '@/lib/ffmpeg';
import { logger } from '@/lib/logger';
import { SYSTEM_CONTEXT } from '@/lib/requestContext';
import { getObjectBuffer, publicUrl, putObject } from '@/lib/storage';
import { queueAiReviews } from '@/modules/ai/reviewQueue';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { syncCampaignWithAds } from '@/modules/campaigns/campaign.service';
import { notifyAdmins } from '@/modules/notifications/notification.service';
import { getSettings } from '@/modules/settings/settings.service';
import { UserModel } from '@/modules/users/user.model';

import { AdModel } from './ad.model';

const ALLOWED_CODECS = ['h264', 'vp8', 'vp9'];

/** Problems with the video, in words the advertiser understands. Empty = fine. */
export function videoProblems(
  probe: VideoProbe,
  limits: { maxDurationSeconds: number; minDurationSeconds: number },
): string[] {
  const problems: string[] = [];
  if (!ALLOWED_CODECS.includes(probe.codec))
    problems.push(`The video uses ${probe.codec}. Use H.264 (MP4) or VP8/VP9 (WebM)`);
  const seconds = probe.durationMs / 1000;
  if (seconds < limits.minDurationSeconds)
    problems.push(
      `The video is ${seconds.toFixed(1)} s. It must be at least ${limits.minDurationSeconds.toString()} s`,
    );
  if (seconds > limits.maxDurationSeconds + 0.5)
    problems.push(
      `The video is ${seconds.toFixed(1)} s. The limit is ${limits.maxDurationSeconds.toString()} s`,
    );
  if (!matchesAspectRatio(probe.width, probe.height))
    problems.push(
      `The video is ${probe.width.toString()}×${probe.height.toString()}. Use 16:9, 9:16 or 1:1`,
    );
  return problems;
}

const needsTranscode = (probe: VideoProbe) => probe.codec !== 'h264' || probe.height > 720;

function derivedKey(folder: string, ext: string, now: Date): string {
  const { year, month } = toIST(now);
  return `creatives/${folder}/${year.toString()}/${month.toString().padStart(2, '0')}/${randomUUID()}.${ext}`;
}

let tools: MediaTools = ffmpegTools;
/** Tests: replace ffmpeg. */
export function setMediaToolsForTests(next: MediaTools | null): void {
  tools = next ?? ffmpegTools;
}

export interface ProcessResult {
  status: 'ready' | 'failed' | 'skipped';
  problems?: string[];
}

export async function processVideo(data: MediaJobData, now = new Date()): Promise<ProcessResult> {
  const ad = await AdModel.findById(data.adId).lean();
  const video = data.target === 'live' ? ad?.video : ad?.pendingChange?.video;
  // The advertiser replaced the file (or removed the ad) after this job was queued.
  if (!ad || !video || video.file.key !== data.key || video.processing !== 'pending')
    return { status: 'skipped' };

  const field = data.target === 'live' ? 'video' : 'pendingChange.video';
  const dir = await mkdtemp(join(tmpdir(), 'adspherio-video-'));
  try {
    const input = join(dir, 'input');
    await writeFile(input, await getObjectBuffer('public', video.file.key));
    const settings = await getSettings('business');

    let probe: VideoProbe;
    try {
      probe = await tools.probe(input);
    } catch (error) {
      if (!(error instanceof MediaError)) throw error;
      return await markFailed(data, field, ['The file could not be read as a video']);
    }
    const problems = videoProblems(probe, {
      maxDurationSeconds: settings.videoMaxDurationSeconds,
      minDurationSeconds: 5,
    });
    if (problems.length > 0) return await markFailed(data, field, problems);

    const posterPath = join(dir, 'poster.jpg');
    await tools.poster(input, posterPath, probe.durationMs >= 2_000 ? 1 : 0);
    const posterKey = derivedKey('posters', 'jpg', now);
    const posterBytes = await readFile(posterPath);
    await putObject('public', posterKey, posterBytes, 'image/jpeg');

    let transcoded: Record<string, unknown> | undefined;
    if (needsTranscode(probe)) {
      const outPath = join(dir, 'out.mp4');
      await tools.transcode720(input, outPath);
      const outKey = derivedKey('videos', 'mp4', now);
      const outBytes = await readFile(outPath);
      await putObject('public', outKey, outBytes, 'video/mp4');
      transcoded = {
        bucket: 'public',
        key: outKey,
        url: publicUrl(outKey),
        mime: 'video/mp4',
        bytes: outBytes.length,
      };
    }

    const result = await AdModel.updateOne(
      { _id: ad._id, [`${field}.file.key`]: data.key, [`${field}.processing`]: 'pending' },
      {
        $set: {
          [`${field}.processing`]: 'ready',
          [`${field}.durationMs`]: probe.durationMs,
          [`${field}.size`]: { width: probe.width, height: probe.height },
          [`${field}.aspectRatio`]: matchesAspectRatio(probe.width, probe.height),
          [`${field}.codec`]: probe.codec,
          [`${field}.poster`]: {
            bucket: 'public',
            key: posterKey,
            url: publicUrl(posterKey),
            mime: 'image/jpeg',
            bytes: posterBytes.length,
          },
          ...(transcoded ? { [`${field}.transcoded`]: transcoded } : {}),
        },
        $unset: { [`${field}.processingError`]: 1 },
      },
    );
    if (result.modifiedCount === 1) await afterReady(ad._id.toString(), data.target, now);
    return { status: 'ready' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function markFailed(
  data: MediaJobData,
  field: string,
  problems: string[],
): Promise<ProcessResult> {
  await AdModel.updateOne(
    { _id: data.adId, [`${field}.file.key`]: data.key },
    {
      $set: {
        [`${field}.processing`]: 'failed',
        [`${field}.processingError`]: problems.join('. ').slice(0, 500),
      },
    },
  );
  logger.info({ adId: data.adId, problems }, 'video refused');
  return { status: 'failed', problems };
}

/** A ready video lets the ad go to review if its campaign was already submitted. */
async function afterReady(adId: string, target: 'live' | 'pending', now: Date): Promise<void> {
  const ad = await AdModel.findById(adId).lean();
  if (!ad) return;
  const advertiser = await UserModel.findById(ad.advertiserId).select('name isHouse').lean();
  const notifyReview = async () => {
    if (advertiser?.isHouse) {
      // House ads need no review (house ads): approved at once.
      const { approveHouseAds } = await import('@/modules/house/house.service');
      await approveHouseAds(ad.advertiserId, SYSTEM_CONTEXT, now);
      return;
    }
    await notifyAdmins('admin.ad_review_needed', {
      count: 1,
      advertiser: advertiser?.name ?? 'An advertiser',
    });
  };

  if (target === 'pending') {
    await notifyReview();
    await queueAiReviews([ad._id]);
    return;
  }
  const campaign = await CampaignModel.findById(ad.campaignId).select('status').lean();
  if (!campaign || campaign.status === CampaignStatus.Draft || ad.status !== AdStatus.Draft) return;
  if (campaign.status === CampaignStatus.Completed || campaign.status === CampaignStatus.Stopped)
    return;
  const moved = await AdModel.updateOne(
    { _id: ad._id, status: AdStatus.Draft },
    {
      $set: { status: AdStatus.PendingReview, submittedAt: now },
      $push: { statusHistory: { status: AdStatus.PendingReview, at: now, reason: 'video_ready' } },
    },
  );
  if (moved.modifiedCount === 1) {
    await syncCampaignWithAds(ad.campaignId, SYSTEM_CONTEXT, now);
    await notifyReview();
    await queueAiReviews([ad._id]);
  }
}
