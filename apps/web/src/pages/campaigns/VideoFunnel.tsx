import type { AdInfo, VideoFunnel } from '@adspherio/shared';
import { useState } from 'react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DateRangePicker, presetRange, type DayRange } from '@/components/ui/date-range-picker';
import { Skeleton } from '@/components/ui/feedback';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { countOf, percentOf } from '@/lib/reports';
import { averageWatchedText, useVideoFunnel } from '@/lib/videoFunnel';

const STEPS = [
  { key: 'starts', label: 'Started' },
  { key: 'q25', label: 'Watched 25%' },
  { key: 'q50', label: 'Watched 50%' },
  { key: 'q75', label: 'Watched 75%' },
  { key: 'completes', label: 'Watched to the end' },
] as const;

/** Starts → 25% → 50% → 75% → complete as plain bars with the numbers written next to them. */
export function FunnelBars({ funnel }: { funnel: VideoFunnel }) {
  return (
    <ol className="space-y-3" aria-label="Video funnel">
      {STEPS.map((step) => {
        const count = funnel[step.key];
        const share = funnel.starts > 0 ? count / funnel.starts : 0;
        return (
          <li key={step.key} className="grid gap-1 sm:grid-cols-[160px_1fr_140px] sm:items-center">
            <span className="text-sm text-brand-navy">{step.label}</span>
            <span className="h-3 w-full rounded-full bg-muted" aria-hidden="true">
              <span
                className="block h-3 rounded-full bg-brand-blue"
                style={{ width: `${String(Math.min(100, share * 100))}%` }}
              />
            </span>
            <span className="text-sm tabular-nums sm:text-right">
              {countOf(count)}
              <span className="ml-1 text-muted-foreground">({percentOf(share, 0)})</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const ALL = 'all';

/** Where the video played (plan 14 V21): every place, in the page, or in the player. */
const WHERE = [
  { value: ALL, label: 'In pages and players' },
  { value: 'video_outstream', label: 'In pages (outstream)' },
  { value: 'video_instream', label: 'In players (in-stream)' },
] as const;
type Where = (typeof WHERE)[number]['value'];

/** Campaign detail: the video funnel with its own date range (default last 30 days). */
export function VideoFunnelCard({
  campaignId,
  ads = [],
}: {
  campaignId: string;
  /** The campaign's ads, to look at one ad (adds the average seconds watched). */
  ads?: readonly Pick<AdInfo, 'id' | 'name'>[];
}) {
  const [range, setRange] = useState<DayRange>(() => presetRange('last30'));
  const [adId, setAdId] = useState(ALL);
  const [where, setWhere] = useState<Where>(ALL);
  const funnel = useVideoFunnel({
    ...range,
    campaignId,
    ...(adId === ALL ? {} : { adId }),
    ...(where === ALL ? {} : { unitType: where }),
  });
  const totals = funnel.data?.totals;
  const stats = totals
    ? [
        { label: 'View rate', value: percentOf(totals.viewRate) },
        { label: 'Completion rate', value: percentOf(totals.completionRate) },
        { label: 'Watched on average', value: averageWatchedText(totals) },
        { label: 'Skips', value: countOf(totals.skips) },
        {
          label: 'Mutes / unmutes',
          value: `${countOf(totals.mutes)} / ${countOf(totals.unmutes)}`,
        },
      ]
    : [];
  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>Video funnel</CardTitle>
          <CardDescription>
            How far people watched your video.
            {where === 'video_outstream' ? null : (
              <span className="block">
                In players (in-stream), an ad is viewable (played 2 s) after 2 seconds of play.
              </span>
            )}
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-52 space-y-1.5">
            <Label htmlFor="funnel-where" className="sr-only">
              Where the video played
            </Label>
            <Select value={where} onValueChange={(value) => setWhere(value as Where)}>
              <SelectTrigger id="funnel-where">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WHERE.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {ads.length > 1 ? (
            <div className="w-48 space-y-1.5">
              <Label htmlFor="funnel-ad" className="sr-only">
                Ad
              </Label>
              <Select value={adId} onValueChange={setAdId}>
                <SelectTrigger id="funnel-ad">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All ads</SelectItem>
                  {ads.map((ad) => (
                    <SelectItem key={ad.id} value={ad.id}>
                      {ad.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <DateRangePicker value={range} onChange={setRange} />
        </div>
      </CardHeader>
      <CardContent className="min-h-72">
        {!totals ? (
          funnel.isError ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              The video funnel could not load. Try again in a minute.
            </p>
          ) : (
            <div className="space-y-3" aria-hidden="true">
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          )
        ) : totals.starts === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            No video plays in this period.
          </p>
        ) : (
          <div className="space-y-5">
            <FunnelBars funnel={totals} />
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {stats.map((stat) => (
                <div key={stat.label} className="rounded-control border p-3">
                  <dt className="text-xs text-muted-foreground">{stat.label}</dt>
                  <dd className="mt-1 font-semibold text-brand-navy">{stat.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
