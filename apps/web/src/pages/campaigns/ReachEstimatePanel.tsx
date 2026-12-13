import type { CampaignDetail, ReachEstimate, ReachEstimateRequest } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Card, CardContent } from '@/components/ui/card';
import { apiRequest } from '@/lib/api/client';
import { countOf } from '@/lib/reports';

import type { TargetingValue } from './TargetingEditor';

const span = (range: { low: number; high: number }) =>
  `${countOf(range.low)} – ${countOf(range.high)}`;

/** Waits until the advertiser stops changing the targeting. */
function useDebounced<T>(value: T, delay = 600): T {
  const [current, setCurrent] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setCurrent(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return current;
}

/** CMP-05: estimated reach for the campaign's placement and the targeting being edited. */
export function ReachEstimatePanel({
  campaign,
  targeting,
}: {
  campaign: CampaignDetail;
  targeting: TargetingValue;
}) {
  const body: ReachEstimateRequest = {
    format: campaign.format,
    pricingModel: campaign.pricingModel,
    bidPaise: campaign.bidPaise,
    dailyBudgetPaise: campaign.dailyBudgetPaise,
    placement: campaign.placement,
    targeting: {
      geoInclude: targeting.geoInclude,
      geoExclude: targeting.geoExclude,
      devices: targeting.devices as ReachEstimateRequest['targeting']['devices'],
      os: targeting.os as ReachEstimateRequest['targeting']['os'],
      languages: targeting.languages,
      dayParts: targeting.dayParts,
      // Plan 14 I12: the estimate is scaled by the share of pages with these interests.
      interests: targeting.interests as ReachEstimateRequest['targeting']['interests'],
    },
  };
  const request = useDebounced(body);
  const estimate = useQuery({
    queryKey: ['advertiser', 'reach', request],
    queryFn: () =>
      apiRequest<ReachEstimate>('/advertiser/campaigns/estimate', {
        method: 'POST',
        body: request,
      }),
    staleTime: 60_000,
  });
  const data = estimate.data;
  return (
    <Card className="mt-6 bg-page" aria-live="polite">
      <CardContent className="space-y-2 pt-6 text-sm">
        <p className="flex items-center gap-2 font-semibold text-brand-navy">
          <Users className="size-4" /> Estimated reach
        </p>
        {estimate.isPending ? <p className="text-muted-foreground">Working it out…</p> : null}
        {estimate.isError ? (
          <p className="text-muted-foreground">The estimate is not available right now.</p>
        ) : null}
        {data && !data.enoughData ? (
          <p className="text-muted-foreground">
            Not enough data yet. Adspherio is new, so there is too little matching traffic to
            estimate. Your campaign can still run.
          </p>
        ) : null}
        {data?.enoughData ? (
          <>
            <p>
              About <strong>{span(data.peoplePerDay)}</strong> people and{' '}
              <strong>{span(data.impressionsPerDay)}</strong> impressions a day match these choices.
            </p>
            {data.expected ? (
              <p>
                With your bid and daily budget, expect about{' '}
                <strong>{span(data.expected.impressionsPerDay)}</strong> impressions
                {data.expected.clicksPerDay ? (
                  <>
                    {' '}
                    and <strong>{span(data.expected.clicksPerDay)}</strong> clicks
                  </>
                ) : null}
                {data.expected.viewsPerDay ? (
                  <>
                    {' '}
                    and <strong>{span(data.expected.viewsPerDay)}</strong> video views
                  </>
                ) : null}{' '}
                a day.{' '}
                {data.expected.limitedBy === 'budget'
                  ? 'Your daily budget is the limit: raise it to reach more people.'
                  : 'The matching traffic is the limit: widen the targeting to reach more people.'}
              </p>
            ) : null}
          </>
        ) : null}
        {data ? (
          <p className="text-xs text-muted-foreground">
            This is an estimate from the last 30 days, not a promise. {data.notes.join(' ')}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
