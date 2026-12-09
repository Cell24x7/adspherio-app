import type { CampaignDelivery, PricingModel } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/lib/api/client';
import { campaignKeys, rupees } from '@/lib/campaigns';

const number = new Intl.NumberFormat('en-IN');

/**
 * Live delivery from the ad server (M6): today's and total spend, and impressions, clicks or
 * views. Refreshed every minute. Charts and breakdowns come with reports (M7).
 */
export function DeliveryStats({
  campaignId,
  pricingModel,
}: {
  campaignId: string;
  pricingModel: PricingModel;
}) {
  const delivery = useQuery({
    queryKey: campaignKeys.delivery(campaignId),
    queryFn: () => apiRequest<CampaignDelivery>(`/advertiser/campaigns/${campaignId}/delivery`),
    refetchInterval: 60_000,
  });
  const data = delivery.data;
  const items: { label: string; value: string }[] = [
    { label: 'Spent today', value: data ? rupees(data.todaySpentPaise) : '…' },
    { label: 'Spent in total', value: data ? rupees(data.totalSpentPaise) : '…' },
    { label: 'Impressions', value: data ? number.format(data.impressions) : '…' },
    pricingModel === 'cpv'
      ? { label: 'Video views', value: data ? number.format(data.views) : '…' }
      : { label: 'Clicks', value: data ? number.format(data.clicks) : '…' },
  ];
  return (
    <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy={delivery.isLoading}>
      {items.map((item) => (
        <div key={item.label} className="rounded-control border bg-page p-3">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="mt-1 text-lg font-semibold text-brand-navy">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
