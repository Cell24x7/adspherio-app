import { ADJUSTMENT_KINDS } from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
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
import { RupeeInput } from '@/components/ui/rupee-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';

type Kind = (typeof ADJUSTMENT_KINDS)[number];
const KIND_LABELS: Record<Kind, string> = {
  promotional: 'Promotional credit (not refundable, no invoice)',
  goodwill: 'Goodwill credit (not refundable)',
  correction: 'Correction (credit or debit)',
};

/** Admin wallet adjustment (WAL-07). A new idempotency key per opened dialog stops double posts. */
export function WalletAdjustDialog({
  userId,
  open,
  onOpenChange,
}: {
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState<Kind>('promotional');
  const [direction, setDirection] = useState<'credit' | 'debit'>('credit');
  const [bucket, setBucket] = useState<'paid' | 'promo'>('promo');
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const valid = amount !== null && amount > 0 && reason.trim().length >= 5;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/admin/users/${userId}/wallet/adjust`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: {
          kind,
          direction: kind === 'correction' ? direction : 'credit',
          bucket: kind === 'correction' ? bucket : 'promo',
          amountPaise: amount,
          reason: reason.trim(),
        },
      });
      toast.success('Wallet adjusted');
      await client.invalidateQueries({ queryKey: ['admin', 'users', userId] });
      onOpenChange(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adjust wallet</DialogTitle>
          <DialogDescription>
            Recorded in the ledger and the audit log. It cannot be edited later; fix a mistake with
            another correction.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="adjust-kind">Type</Label>
            <Select value={kind} onValueChange={(value) => setKind(value as Kind)}>
              <SelectTrigger id="adjust-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ADJUSTMENT_KINDS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {KIND_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {kind === 'correction' ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="adjust-direction">Direction</Label>
                <Select
                  value={direction}
                  onValueChange={(value) => setDirection(value as 'credit' | 'debit')}
                >
                  <SelectTrigger id="adjust-direction">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="credit">Credit (add)</SelectItem>
                    <SelectItem value="debit">Debit (take)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="adjust-bucket">Balance</Label>
                <Select
                  value={bucket}
                  onValueChange={(value) => setBucket(value as 'paid' | 'promo')}
                >
                  <SelectTrigger id="adjust-bucket">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="paid">Paid credit</SelectItem>
                    <SelectItem value="promo">Promotional credit</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="adjust-amount">Amount</Label>
            <RupeeInput id="adjust-amount" value={amount} onChange={setAmount} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adjust-reason">Reason</Label>
            <Textarea
              id="adjust-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              placeholder="Shown in the advertiser's transaction history"
            />
          </div>
          {error ? <Alert tone="error">{error}</Alert> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={kind === 'correction' && direction === 'debit' ? 'destructive' : 'default'}
            disabled={busy || !valid}
            onClick={() => void submit()}
          >
            {busy ? 'Saving…' : 'Apply'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
