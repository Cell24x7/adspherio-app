import type { AccessTokenResponse, HouseAdsInfo } from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Rocket } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Money } from '@/components/ui/money';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { switchSession } from '@/lib/auth/session';

const KEY = ['admin', 'house-ads'] as const;

/**
 * Admin → House ads (super admin only): Adspherio's own campaigns, run from a built-in advertiser
 * account. "Open" switches this tab to that account and its normal advertiser screens; the banner
 * there brings the super admin back. House campaigns spend the credit added here; their ads need
 * no review.
 */
export function HouseAdsPage() {
  const navigate = useNavigate();
  const info = useQuery({
    queryKey: KEY,
    queryFn: () => apiRequest<HouseAdsInfo>('/admin/house-ads'),
  });
  const open = useMutation({
    mutationFn: () => apiRequest<AccessTokenResponse>('/admin/house-ads/open', { method: 'POST' }),
    onSuccess: (token) => {
      switchSession(token);
      void navigate('/advertiser/campaigns');
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <>
      <PageHeader
        title="House ads"
        description="Run Adspherio's own ads on publisher websites, without an advertiser."
      />
      {info.data ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{info.data.name}</CardTitle>
              <CardDescription>
                Make campaigns and ads with the normal advertiser screens. House ads are approved at
                once and spend the house credit below. Publishers are paid as for any ad.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <dl className="grid grid-cols-3 gap-4 text-sm">
                <div>
                  <dt className="text-muted-foreground">House credit</dt>
                  <dd className="text-lg font-semibold">
                    <Money paise={info.data.wallet.availablePaise} />
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Campaigns</dt>
                  <dd className="text-lg font-semibold">{info.data.campaigns.total}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Running</dt>
                  <dd className="text-lg font-semibold">{info.data.campaigns.running}</dd>
                </div>
              </dl>
              <Button onClick={() => open.mutate()} disabled={open.isPending}>
                <Rocket />
                {open.isPending ? 'Opening…' : 'Open house ads'}
              </Button>
            </CardContent>
          </Card>
          <HouseCreditCard />
        </div>
      ) : null}
    </>
  );
}

function HouseCreditCard() {
  const queryClient = useQueryClient();
  const [rupees, setRupees] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Partial<Record<'amountPaise' | 'reason', string>>>({});
  const add = useMutation({
    mutationFn: () =>
      apiRequest<HouseAdsInfo>('/admin/house-ads/credit', {
        method: 'POST',
        body: { amountPaise: Math.round(Number(rupees) * 100), reason },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(KEY, data);
      setRupees('');
      setReason('');
      setErrors({});
      toast.success('House credit added');
    },
    onError: (error) => {
      if (error instanceof ApiError && error.details.length) {
        setErrors(Object.fromEntries(error.details.map((detail) => [detail.path, detail.message])));
      } else toast.error(errorMessage(error));
    },
  });
  const amountOk = Number(rupees) >= 1;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Add house credit</CardTitle>
        <CardDescription>
          Credit that house campaigns spend. It is recorded as a promotional adjustment.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="house-amount">Amount (₹)</Label>
            <Input
              id="house-amount"
              inputMode="decimal"
              value={rupees}
              onChange={(event) => setRupees(event.target.value.replace(/[^\d.]/g, ''))}
              aria-invalid={Boolean(errors.amountPaise)}
            />
            {errors.amountPaise ? (
              <p className="text-sm text-destructive">{errors.amountPaise}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="house-reason">Reason</Label>
            <Input
              id="house-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="For example: Ghoomo Rajasthan launch campaign"
              aria-invalid={Boolean(errors.reason)}
            />
            {errors.reason ? <p className="text-sm text-destructive">{errors.reason}</p> : null}
          </div>
          <Button type="submit" variant="outline" disabled={!amountOk || add.isPending}>
            {add.isPending ? 'Adding…' : 'Add credit'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
