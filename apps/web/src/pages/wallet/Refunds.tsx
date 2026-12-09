import type { RefundInfo } from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Label } from '@/components/ui/label';
import { Money } from '@/components/ui/money';
import { RupeeInput } from '@/components/ui/rupee-input';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';
import { REFUNDS_KEY, useRefunds } from '@/lib/refunds';
import { WALLET_KEY } from '@/lib/wallet';

/** WAL-06: ask for unused paid credit back. The amount is held at once. */
export function RefundDialog({
  open,
  onOpenChange,
  refundablePaise,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refundablePaise: number;
}) {
  const client = useQueryClient();
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const tooMuch = amount !== null && amount > refundablePaise;
  const submit = async () => {
    setSaving(true);
    try {
      await apiRequest('/advertiser/refunds', {
        method: 'POST',
        body: { amountPaise: amount, reason: reason.trim() },
      });
      toast.success('Refund requested. The amount is on hold until our team reviews it.');
      onOpenChange(false);
      setAmount(null);
      setReason('');
      await Promise.all([
        client.invalidateQueries({ queryKey: REFUNDS_KEY }),
        client.invalidateQueries({ queryKey: WALLET_KEY }),
      ]);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Request a refund</DialogTitle>
          <DialogDescription>
            Only paid credit you have not spent can be refunded (promotional credit cannot). We
            refund it with the GST to the card or UPI you paid with, or by bank transfer, and send a
            GST credit note.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="refund-amount">Amount</Label>
            <RupeeInput id="refund-amount" value={amount} onChange={setAmount} />
            <p className={tooMuch ? 'text-sm text-error' : 'text-xs text-muted-foreground'}>
              You can get back up to <Money paise={refundablePaise} />.
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAmount(refundablePaise)}
            >
              Refund everything
            </Button>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="refund-reason">Why do you want a refund?</Label>
            <Textarea
              id="refund-reason"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <Alert tone="info">
            While we review it (usually 2–3 working days), the amount is on hold and campaigns
            cannot spend it.
          </Alert>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={saving || !amount || amount < 100 || tooMuch || reason.trim().length < 10}
            onClick={() => void submit()}
          >
            Request refund
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The wallet's "Refunds" tab: every request and where it is. */
export function RefundsList() {
  const refunds = useRefunds();
  const columns: Column<RefundInfo>[] = [
    { key: 'date', header: 'Requested', cell: (row) => formatDateTime(row.createdAt) },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      cell: (row) => <Money paise={row.amountPaise} />,
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'detail',
      header: 'Details',
      cell: (row) => (
        <span className="text-xs text-muted-foreground">
          {row.status === 'rejected' && row.rejectionReason
            ? row.rejectionReason
            : row.status === 'completed'
              ? `${row.method === 'razorpay' ? 'To your card or UPI' : `Bank transfer ${row.manualReference ?? ''}`} · credit note ${row.creditNotes.map((note) => note.number).join(', ') || '—'}`
              : row.reason}
        </span>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={refunds.data?.items}
      rowKey={(row) => row.id}
      loading={refunds.isFetching}
      empty={{
        title: 'No refunds',
        description: 'Ask for unused paid credit back with “Request refund”.',
      }}
    />
  );
}
