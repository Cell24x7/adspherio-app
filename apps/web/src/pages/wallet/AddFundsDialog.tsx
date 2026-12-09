import { formatINR, paise, type Checkout, type TopupQuote } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { Label } from '@/components/ui/label';
import { Money } from '@/components/ui/money';
import { RupeeInput } from '@/components/ui/rupee-input';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { usePublicConfig } from '@/lib/publicConfig';
import { openRazorpayCheckout } from '@/lib/razorpay';
import { cn } from '@/lib/utils';

const QUICK_AMOUNTS = [1_000_00, 5_000_00, 10_000_00, 25_000_00];

/** Waits until typing stops before asking for a quote. */
function useDebouncedValue<T>(value: T, delay = 400): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function Breakdown({ quote }: { quote: TopupQuote }) {
  const rate = quote.gstRateBps / 100;
  const rows: [string, number][] = [['Wallet credit', quote.creditPaise]];
  if (quote.type === 'intra')
    rows.push([`CGST (${rate / 2}%)`, quote.cgstPaise], [`SGST (${rate / 2}%)`, quote.sgstPaise]);
  else rows.push([`IGST (${rate}%)`, quote.igstPaise]);
  return (
    <dl className="space-y-1.5 rounded-control border bg-page p-4 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between">
          <dt className="text-muted-foreground">{label}</dt>
          <dd>
            <Money paise={value} />
          </dd>
        </div>
      ))}
      <div className="flex justify-between border-t pt-2 font-semibold text-brand-navy">
        <dt>You pay</dt>
        <dd>
          <Money paise={quote.totalPaise} />
        </dd>
      </div>
    </dl>
  );
}

/** "Add funds" (WAL-03): minimum from settings, quick amounts, GST shown before paying. */
export function AddFundsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const { minTopupPaise } = usePublicConfig();
  const [amount, setAmount] = useState<number | null>(5_000_00);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testCheckout, setTestCheckout] = useState<Checkout | null>(null);
  const debounced = useDebouncedValue(amount);
  const tooLow = amount !== null && amount < minTopupPaise;
  const quote = useQuery({
    queryKey: ['wallet', 'quote', debounced],
    queryFn: () =>
      apiRequest<TopupQuote>('/advertiser/wallet/topups/quote', {
        method: 'POST',
        body: { creditPaise: debounced },
      }),
    enabled: open && debounced !== null && debounced >= minTopupPaise,
    meta: { silent: true },
    retry: false,
  });

  const finish = (orderId: string) => {
    onOpenChange(false);
    void navigate(`/advertiser/wallet/payments/${orderId}`);
  };

  const pay = async () => {
    if (amount === null) return;
    setBusy(true);
    setError(null);
    try {
      const checkout = await apiRequest<Checkout>('/advertiser/wallet/topups', {
        method: 'POST',
        body: { creditPaise: amount },
      });
      if (checkout.provider === 'test') {
        setTestCheckout(checkout);
        return;
      }
      const result = await openRazorpayCheckout(checkout);
      if (!result) return; // closed by the user: nothing was charged
      await apiRequest('/advertiser/wallet/topups/verify', { method: 'POST', body: result });
      finish(checkout.orderId);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const completeTest = async (outcome: 'success' | 'fail') => {
    if (!testCheckout) return;
    setBusy(true);
    try {
      await apiRequest(`/advertiser/wallet/topups/${testCheckout.orderId}/test-complete`, {
        method: 'POST',
        body: { outcome },
      });
      finish(testCheckout.orderId);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
      setTestCheckout(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        {testCheckout ? (
          <>
            <DialogHeader>
              <DialogTitle>Test payment</DialogTitle>
              <DialogDescription>
                Local test gateway: no money moves. Razorpay Checkout opens here once API keys are
                set.
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm">
              Order {testCheckout.orderId} · <Money paise={testCheckout.amountPaise} />
            </p>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => void completeTest('fail')}>
                Fail payment
              </Button>
              <Button disabled={busy} onClick={() => void completeTest('success')}>
                Pay <Money paise={testCheckout.amountPaise} />
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add funds</DialogTitle>
              <DialogDescription>
                Pay by UPI, card or net banking. GST is added on top and you get a GST invoice.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="topup-amount">Amount to add to your wallet</Label>
              <RupeeInput
                id="topup-amount"
                value={amount}
                onChange={setAmount}
                aria-invalid={tooLow || undefined}
                autoFocus
              />
              <div className="flex flex-wrap gap-2">
                {QUICK_AMOUNTS.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant="outline"
                    className={cn(amount === value && 'border-primary bg-brand-light-blue')}
                    onClick={() => setAmount(value)}
                  >
                    {formatINR(paise(value), { showPaise: false })}
                  </Button>
                ))}
              </div>
              <p className={cn('text-xs', tooLow ? 'text-destructive' : 'text-muted-foreground')}>
                Minimum {formatINR(paise(minTopupPaise), { showPaise: false })}
              </p>
            </div>
            {quote.data && !tooLow && amount === debounced ? (
              <Breakdown quote={quote.data} />
            ) : null}
            {quote.isFetching ? <Skeleton className="h-24" /> : null}
            {quote.isError && !tooLow ? (
              <Alert tone="error">{errorMessage(quote.error)}</Alert>
            ) : null}
            {error ? <Alert tone="error">{error}</Alert> : null}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                disabled={busy || amount === null || tooLow || !quote.data || amount !== debounced}
                onClick={() => void pay()}
              >
                {busy ? (
                  'Opening payment…'
                ) : quote.data ? (
                  <>
                    Pay <Money paise={quote.data.totalPaise} />
                  </>
                ) : (
                  'Pay'
                )}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
