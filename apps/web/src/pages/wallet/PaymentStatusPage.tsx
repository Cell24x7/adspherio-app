import type { PaymentOrderInfo } from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, Download, XCircle } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useParams } from 'react-router';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PageSpinner } from '@/components/ui/feedback';
import { Money } from '@/components/ui/money';
import { apiRequest } from '@/lib/api/client';

import { WALLET_KEY, openInvoice } from '@/lib/wallet';

/** After Checkout (WAL-02): waits for the payment and shows success, failure or pending. */
export function PaymentStatusPage() {
  const { orderId = '' } = useParams();
  const client = useQueryClient();
  const order = useQuery({
    queryKey: ['payment', orderId],
    queryFn: () => apiRequest<PaymentOrderInfo>(`/advertiser/wallet/topups/${orderId}`),
    // The webhook may arrive a little later: check every 3 s for up to 2 minutes.
    refetchInterval: (query) =>
      query.state.data?.status === 'created' && query.state.dataUpdateCount < 40 ? 3_000 : false,
  });
  const status = order.data?.status;
  useEffect(() => {
    if (status === 'captured') void client.invalidateQueries({ queryKey: WALLET_KEY });
    if (status === 'captured') void client.invalidateQueries({ queryKey: ['me', 'summary'] });
  }, [status, client]);
  if (order.isPending) return <PageSpinner />;
  if (!order.data) return null;
  const data = order.data;
  const states = {
    captured: {
      icon: <CheckCircle2 className="size-12 text-success" />,
      title: 'Payment successful',
      text: (
        <>
          <Money paise={data.creditPaise} /> has been added to your wallet. Your GST invoice is on
          its way by email.
        </>
      ),
    },
    failed: {
      icon: <XCircle className="size-12 text-error" />,
      title: 'Payment failed',
      text: (
        <>
          {data.failureReason ?? 'The payment did not go through.'} If money left your account, your
          bank returns it within 5–7 working days.
        </>
      ),
    },
    pending: {
      icon: <Clock className="size-12 text-warning" />,
      title: 'Waiting for the payment',
      text: (
        <>
          We have not received confirmation yet. This page updates by itself; you can also leave it,
          and the wallet is credited as soon as the payment arrives.
        </>
      ),
    },
  };
  const view =
    status === 'captured' ? states.captured : status === 'failed' ? states.failed : states.pending;
  return (
    <div className="mx-auto max-w-lg">
      <Card>
        <CardContent className="flex flex-col items-center gap-4 pt-8 pb-8 text-center">
          {view.icon}
          <h1 className="text-2xl">{view.title}</h1>
          <p className="text-sm text-muted-foreground">{view.text}</p>
          <dl className="grid w-full grid-cols-2 gap-2 rounded-control border bg-page p-4 text-left text-sm">
            <dt className="text-muted-foreground">Wallet credit</dt>
            <dd className="text-right">
              <Money paise={data.creditPaise} />
            </dd>
            <dt className="text-muted-foreground">GST</dt>
            <dd className="text-right">
              <Money paise={data.gstPaise} />
            </dd>
            <dt className="font-semibold">Total</dt>
            <dd className="text-right font-semibold">
              <Money paise={data.totalPaise} />
            </dd>
            {data.invoiceNumber ? (
              <>
                <dt className="text-muted-foreground">Invoice</dt>
                <dd className="text-right">{data.invoiceNumber}</dd>
              </>
            ) : null}
          </dl>
          <div className="flex flex-wrap justify-center gap-2">
            {data.invoiceId ? (
              <Button
                variant="outline"
                onClick={() =>
                  void openInvoice(`/advertiser/wallet/invoices/${data.invoiceId}/download`)
                }
              >
                <Download /> Invoice PDF
              </Button>
            ) : null}
            <Button asChild>
              <Link to="/advertiser/wallet">
                {status === 'failed' ? 'Try again' : 'Back to wallet'}
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
