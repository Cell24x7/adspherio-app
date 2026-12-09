/** Advertiser refunds (WAL-06): the shared query and helpers. */
import type { RefundInfo } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';

import { apiList } from '@/lib/api/client';

export const REFUNDS_KEY = ['advertiser', 'refunds'] as const;
const OPEN = ['requested', 'approved', 'processing'];

export function useRefunds() {
  return useQuery({
    queryKey: REFUNDS_KEY,
    queryFn: () => apiList<RefundInfo>('/advertiser/refunds'),
  });
}

/** Only one refund can be in progress at a time. */
export const hasOpenRefund = (items: RefundInfo[] | undefined) =>
  Array.isArray(items) && items.some((refund) => OPEN.includes(refund.status));
