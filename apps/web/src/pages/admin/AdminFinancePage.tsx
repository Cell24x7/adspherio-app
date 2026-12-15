import type {
  AdminKycItem,
  FinanceLedgerItem,
  FinancePaymentItem,
  PayoutBatchInfo,
  PayoutInfo,
  ReconciliationItem,
  RefundInfo,
} from '@adspherio/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, FileText } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DateRangePicker, presetRange } from '@/components/ui/date-range-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Money } from '@/components/ui/money';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiDownload, apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, formatDateTime, saveBlob } from '@/lib/format';

const ALL = 'all';
const TABS = [
  'payments',
  'ledger',
  'invoices',
  'refunds',
  'kyc',
  'payouts',
  'reconciliation',
] as const;
type Tab = (typeof TABS)[number];

async function download(path: string, query?: Record<string, string | undefined>) {
  try {
    const { blob, fileName } = await apiDownload(path, query ? { query } : {});
    saveBlob(blob, fileName);
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

function StatusFilter({
  value,
  onChange,
  options,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  options: [string, string][];
}) {
  return (
    <Select
      value={value ?? ALL}
      onValueChange={(next) => onChange(next === ALL ? undefined : next)}
    >
      <SelectTrigger className="sm:w-48" aria-label="Status">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All statuses</SelectItem>
        {options.map(([key, label]) => (
          <SelectItem key={key} value={key}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A dialog asking for one text value (a reason or a UTR). */
function AskDialog({
  ask,
  onClose,
}: {
  ask: {
    title: string;
    description: string;
    label: string;
    min: number;
    action: string;
    destructive?: boolean;
    run: (value: string) => Promise<void>;
  } | null;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={ask !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{ask?.title}</DialogTitle>
          <DialogDescription>{ask?.description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="ask-value">{ask?.label}</Label>
          <Textarea
            id="ask-value"
            rows={2}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={ask?.destructive ? 'destructive' : 'default'}
            disabled={busy || value.trim().length < (ask?.min ?? 1)}
            onClick={() =>
              void (async () => {
                if (!ask) return;
                setBusy(true);
                try {
                  await ask.run(value.trim());
                  setValue('');
                  onClose();
                } catch (error) {
                  toast.error(errorMessage(error));
                } finally {
                  setBusy(false);
                }
              })()
            }
          >
            {ask?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
type Ask = Parameters<typeof AskDialog>[0]['ask'];

// --- Payments and ledger ---------------------------------------------------------------------

function PaymentsTab() {
  const [range, setRange] = useState(presetRange('last30'));
  const [status, setStatus] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const query = { ...range, ...(status ? { status } : {}), page, limit: 25 };
  const list = useQuery({
    queryKey: ['admin', 'finance', 'payments', query],
    queryFn: () => apiList<FinancePaymentItem>('/admin/finance/payments', { query }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<FinancePaymentItem>[] = [
    { key: 'when', header: 'Created', cell: (row) => formatDateTime(row.createdAt) },
    {
      key: 'receipt',
      header: 'Receipt',
      cell: (row) => <code className="text-xs">{row.receipt}</code>,
    },
    {
      key: 'who',
      header: 'Advertiser',
      cell: (row) => row.advertiser?.businessName ?? row.advertiser?.name ?? '—',
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'credit',
      header: 'Credit',
      align: 'right',
      cell: (row) => <Money paise={row.creditPaise} />,
    },
    { key: 'gst', header: 'GST', align: 'right', cell: (row) => <Money paise={row.gstPaise} /> },
    {
      key: 'total',
      header: 'Paid',
      align: 'right',
      cell: (row) => <Money paise={row.totalPaise} />,
    },
    {
      key: 'refunded',
      header: 'Refunded',
      align: 'right',
      cell: (row) => (row.refundedPaise ? <Money paise={row.refundedPaise} /> : '—'),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list.data?.items}
      rowKey={(row) => row.id}
      loading={list.isFetching}
      meta={list.data?.meta}
      onPageChange={setPage}
      filters={
        <>
          <DateRangePicker
            value={range}
            onChange={(next) => {
              setRange(next);
              setPage(1);
            }}
          />
          <StatusFilter
            value={status}
            onChange={(next) => {
              setStatus(next);
              setPage(1);
            }}
            options={[
              ['captured', 'Captured'],
              ['failed', 'Failed'],
              ['created', 'Started'],
              ['refunded', 'Refunded'],
              ['partially_refunded', 'Partly refunded'],
            ]}
          />
        </>
      }
      toolbarActions={
        <Button
          variant="outline"
          onClick={() =>
            void download('/admin/finance/payments', {
              ...range,
              ...(status ? { status } : {}),
              format: 'csv',
            })
          }
        >
          <Download /> CSV
        </Button>
      }
      empty={{ title: 'No payments in this period' }}
    />
  );
}

const LEDGER_TYPES: [string, string][] = [
  ['topup_credit', 'Top-up'],
  ['promo_credit', 'Promotional credit'],
  ['spend_debit', 'Ad spend'],
  ['ivt_reversal_credit', 'Invalid traffic refund'],
  ['refund_hold', 'Refund hold'],
  ['refund_hold_release', 'Refund hold released'],
  ['refund_debit', 'Refund paid'],
  ['adjustment_credit', 'Adjustment credit'],
  ['adjustment_debit', 'Adjustment debit'],
];

function LedgerTab() {
  const [range, setRange] = useState(presetRange('last30'));
  const [type, setType] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const query = { ...range, ...(type ? { type } : {}), page, limit: 25 };
  const list = useQuery({
    queryKey: ['admin', 'finance', 'ledger', query],
    queryFn: () => apiList<FinanceLedgerItem>('/admin/finance/ledger', { query }),
    placeholderData: keepPreviousData,
  });
  const label = (key: string) => LEDGER_TYPES.find(([value]) => value === key)?.[1] ?? key;
  const columns: Column<FinanceLedgerItem>[] = [
    { key: 'when', header: 'When', cell: (row) => formatDateTime(row.createdAt) },
    {
      key: 'who',
      header: 'Advertiser',
      cell: (row) => row.advertiser?.businessName ?? row.advertiser?.name ?? '—',
    },
    { key: 'type', header: 'Type', cell: (row) => label(row.type) },
    {
      key: 'bucket',
      header: 'Bucket',
      cell: (row) => <Badge variant="outline">{row.bucket}</Badge>,
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      cell: (row) => (
        <Money
          paise={row.amountPaise}
          className={row.amountPaise < 0 ? 'text-error' : 'text-success'}
        />
      ),
    },
    {
      key: 'after',
      header: 'Available after',
      align: 'right',
      cell: (row) =>
        row.balanceAfterPaise === null ? '—' : <Money paise={row.balanceAfterPaise} />,
    },
    {
      key: 'desc',
      header: 'Description',
      cell: (row) => <span className="text-xs text-muted-foreground">{row.description}</span>,
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list.data?.items}
      rowKey={(row) => row.id}
      loading={list.isFetching}
      meta={list.data?.meta}
      onPageChange={setPage}
      filters={
        <>
          <DateRangePicker
            value={range}
            onChange={(next) => {
              setRange(next);
              setPage(1);
            }}
          />
          <Select
            value={type ?? ALL}
            onValueChange={(next) => {
              setType(next === ALL ? undefined : next);
              setPage(1);
            }}
          >
            <SelectTrigger className="sm:w-52" aria-label="Type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All types</SelectItem>
              {LEDGER_TYPES.map(([key, name]) => (
                <SelectItem key={key} value={key}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      }
      toolbarActions={
        <Button
          variant="outline"
          onClick={() =>
            void download('/admin/finance/ledger', {
              ...range,
              ...(type ? { type } : {}),
              format: 'csv',
            })
          }
        >
          <Download /> CSV
        </Button>
      }
      empty={{ title: 'No ledger entries in this period' }}
    />
  );
}

// --- Refunds ---------------------------------------------------------------------------------

function RefundsTab({ setAsk }: { setAsk: (ask: Ask) => void }) {
  const client = useQueryClient();
  const [status, setStatus] = useState<string | undefined>('requested');
  const [page, setPage] = useState(1);
  const [approving, setApproving] = useState<RefundInfo | null>(null);
  const query = { ...(status ? { status } : {}), page, limit: 25 };
  const list = useQuery({
    queryKey: ['admin', 'finance', 'refunds', query],
    queryFn: () => apiList<RefundInfo>('/admin/refunds', { query }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'finance', 'refunds'] });
  const act = async (path: string, body?: unknown, done = 'Saved') => {
    await apiRequest(path, { method: 'POST', ...(body ? { body } : {}) });
    toast.success(done);
    await refresh();
  };
  const columns: Column<RefundInfo>[] = [
    { key: 'when', header: 'Requested', cell: (row) => formatDateTime(row.createdAt) },
    {
      key: 'who',
      header: 'Advertiser',
      cell: (row) =>
        row.advertiser ? (
          <Link
            to={`/admin/users/${row.advertiser.id}`}
            className="text-brand-blue hover:underline"
          >
            {row.advertiser.businessName ?? row.advertiser.name}
          </Link>
        ) : (
          '—'
        ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      cell: (row) => <Money paise={row.amountPaise} />,
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'reason',
      header: 'Reason',
      cell: (row) => (
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {row.rejectionReason ?? row.reason}
        </span>
      ),
    },
    {
      key: 'notes',
      header: 'Credit notes',
      cell: (row) => row.creditNotes.map((note) => note.number).join(', ') || '—',
    },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={setPage}
        filters={
          <StatusFilter
            value={status}
            onChange={(next) => {
              setStatus(next);
              setPage(1);
            }}
            options={[
              ['requested', 'Requested'],
              ['processing', 'Processing'],
              ['completed', 'Completed'],
              ['rejected', 'Rejected'],
              ['failed', 'Failed'],
            ]}
          />
        }
        rowActions={[
          {
            label: 'Approve…',
            onSelect: (row) => setApproving(row),
            hidden: (row) => row.status !== 'requested',
          },
          {
            label: 'Reject…',
            destructive: true,
            hidden: (row) => row.status !== 'requested',
            onSelect: (row) =>
              setAsk({
                title: 'Reject this refund?',
                description: 'The amount goes back to the wallet. The advertiser sees the reason.',
                label: 'Reason',
                min: 5,
                action: 'Reject',
                destructive: true,
                run: (reason) =>
                  act(`/admin/refunds/${row.id}/reject`, { reason }, 'Refund rejected'),
              }),
          },
          {
            label: 'Mark paid by bank…',
            hidden: (row) => !(row.status === 'processing' && row.method === 'manual_bank'),
            onSelect: (row) =>
              setAsk({
                title: 'Bank refund done',
                description:
                  'Enter the UTR of the transfer. The credit note is sent to the advertiser.',
                label: 'UTR or reference',
                min: 4,
                action: 'Complete refund',
                run: (reference) =>
                  act(`/admin/refunds/${row.id}/complete`, { reference }, 'Refund completed'),
              }),
          },
          {
            label: 'Check Razorpay again',
            hidden: (row) => !(row.status === 'processing' && row.method === 'razorpay'),
            onSelect: (row) =>
              void act(`/admin/refunds/${row.id}/refresh`, undefined, 'Checked').catch(
                (error: unknown) => toast.error(errorMessage(error)),
              ),
          },
        ]}
        empty={{ title: 'No refunds here' }}
      />
      <Dialog open={approving !== null} onOpenChange={(next) => !next && setApproving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Approve the refund of {approving ? <Money paise={approving.amountPaise} /> : null}
            </DialogTitle>
            <DialogDescription>
              Choose how the money goes back. Both issue GST credit notes.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <Button
              onClick={() => {
                const row = approving;
                setApproving(null);
                if (row)
                  void act(
                    `/admin/refunds/${row.id}/approve`,
                    { method: 'razorpay' },
                    'Refund sent through Razorpay',
                  ).catch((error: unknown) => toast.error(errorMessage(error)));
              }}
            >
              Refund through Razorpay (credit + GST to the card or UPI)
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                const row = approving;
                setApproving(null);
                if (row)
                  void act(
                    `/admin/refunds/${row.id}/approve`,
                    { method: 'manual_bank' },
                    'Approved: pay it by bank transfer, then mark it paid',
                  ).catch((error: unknown) => toast.error(errorMessage(error)));
              }}
            >
              Pay by bank transfer myself
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// --- KYC -------------------------------------------------------------------------------------

const DOC_LABEL: Record<string, string> = {
  pan_card: 'PAN card',
  cancelled_cheque: 'Bank proof',
  gst_certificate: 'GST certificate',
  other: 'Other',
};

function KycTab({ setAsk }: { setAsk: (ask: Ask) => void }) {
  const client = useQueryClient();
  const [status, setStatus] = useState<string | undefined>('pending_review');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<AdminKycItem | null>(null);
  const [pan, setPan] = useState<string | null>(null);
  const query = { ...(status ? { status } : {}), page, limit: 25 };
  const list = useQuery({
    queryKey: ['admin', 'finance', 'kyc', query],
    queryFn: () => apiList<AdminKycItem>('/admin/kyc', { query }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'finance', 'kyc'] });
  const openDoc = async (item: AdminKycItem, type: string) => {
    try {
      const { url } = await apiRequest<{ url: string }>(
        `/admin/kyc/${item.userId}/documents/${type}`,
      );
      window.open(url, '_blank', 'noopener');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const columns: Column<AdminKycItem>[] = [
    {
      key: 'who',
      header: 'Publisher',
      cell: (row) => (
        <span>
          {row.publisher.displayName ?? row.publisher.name}
          <span className="block text-xs text-muted-foreground">{row.publisher.email}</span>
        </span>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'pan',
      header: 'PAN',
      cell: (row) => (row.pan ? `••••${row.pan.last4} · ${row.pan.name}` : '—'),
    },
    {
      key: 'method',
      header: 'Pays to',
      cell: (row) =>
        row.preferredMethod === 'upi'
          ? `UPI ${row.upi?.masked ?? ''}`
          : row.bank
            ? `${row.bank.bankName ?? row.bank.ifsc} ••••${row.bank.accountLast4}`
            : '—',
    },
    {
      key: 'flags',
      header: '',
      cell: (row) =>
        row.samePanElsewhere ? <Badge variant="error">PAN on another account</Badge> : null,
    },
    { key: 'sent', header: 'Sent', cell: (row) => formatDate(row.submittedAt) },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.userId}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={setPage}
        onRowClick={(row) => {
          setPan(null);
          setOpen(row);
        }}
        filters={
          <StatusFilter
            value={status}
            onChange={(next) => {
              setStatus(next);
              setPage(1);
            }}
            options={[
              ['pending_review', 'Waiting for review'],
              ['approved', 'Approved'],
              ['rejected', 'Rejected'],
            ]}
          />
        }
        empty={{ title: 'Nothing waiting', description: 'New KYC submissions appear here.' }}
      />
      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>KYC: {open?.publisher.displayName ?? open?.publisher.name}</DialogTitle>
            <DialogDescription>
              Every document you open and every decision is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          {open ? (
            <div className="space-y-3 text-sm">
              {open.samePanElsewhere ? (
                <Alert tone="error">This PAN is also on another publisher account.</Alert>
              ) : null}
              <dl className="grid grid-cols-[10rem_1fr] gap-2">
                <dt className="text-muted-foreground">PAN</dt>
                <dd>
                  {pan ?? `••••${open.pan?.last4 ?? ''}`} · {open.pan?.name}{' '}
                  {!pan ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void apiRequest<{ pan: string }>(`/admin/kyc/${open.userId}/reveal-pan`, {
                          method: 'POST',
                        })
                          .then((result) => setPan(result.pan))
                          .catch((error: unknown) => toast.error(errorMessage(error)))
                      }
                    >
                      Show full PAN
                    </Button>
                  ) : null}
                </dd>
                <dt className="text-muted-foreground">GSTIN</dt>
                <dd>{open.gstin ?? '—'}</dd>
                <dt className="text-muted-foreground">Bank</dt>
                <dd>
                  {open.bank
                    ? `${open.bank.holderName} · ${open.bank.bankName ?? ''} ${open.bank.ifsc} · ••••${open.bank.accountLast4}`
                    : '—'}
                </dd>
                <dt className="text-muted-foreground">UPI</dt>
                <dd>{open.upi?.masked ?? '—'}</dd>
                <dt className="text-muted-foreground">Default method</dt>
                <dd>{open.preferredMethod === 'upi' ? 'UPI' : 'Bank transfer'}</dd>
              </dl>
              <div className="flex flex-wrap gap-2">
                {open.documents.map((doc) => (
                  <Button
                    key={doc.type}
                    size="sm"
                    variant="outline"
                    onClick={() => void openDoc(open, doc.type)}
                  >
                    <ExternalLink /> {DOC_LABEL[doc.type] ?? doc.type}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          {open?.status === 'pending_review' ? (
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  const item = open;
                  setOpen(null);
                  setAsk({
                    title: 'Reject this KYC?',
                    description: 'The publisher sees the reason and can send it again.',
                    label: 'What needs to change',
                    min: 5,
                    action: 'Reject',
                    destructive: true,
                    run: async (reason) => {
                      await apiRequest(`/admin/kyc/${item.userId}/reject`, {
                        method: 'POST',
                        body: { reason },
                      });
                      toast.success('KYC rejected');
                      await refresh();
                    },
                  });
                }}
              >
                Reject…
              </Button>
              <Button
                onClick={() =>
                  void apiRequest(`/admin/kyc/${open.userId}/approve`, { method: 'POST' })
                    .then(async () => {
                      toast.success('KYC approved');
                      setOpen(null);
                      await refresh();
                    })
                    .catch((error: unknown) => toast.error(errorMessage(error)))
                }
              >
                Approve
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

// --- Payouts ---------------------------------------------------------------------------------

const thisMonth = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);

function PayoutsTab({ setAsk }: { setAsk: (ask: Ask) => void }) {
  const client = useQueryClient();
  const [status, setStatus] = useState<string | undefined>();
  const [month, setMonth] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const [newMonth, setNewMonth] = useState(thisMonth());
  const query = { ...(status ? { status } : {}), ...(month ? { month } : {}), page, limit: 25 };
  const list = useQuery({
    queryKey: ['admin', 'finance', 'payouts', query],
    queryFn: () => apiList<PayoutInfo>('/admin/payouts', { query }),
    placeholderData: keepPreviousData,
  });
  const batches = useQuery({
    queryKey: ['admin', 'finance', 'payouts', 'batches'],
    queryFn: () => apiRequest<PayoutBatchInfo[]>('/admin/payouts/batches'),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'finance', 'payouts'] });
  const act = async (path: string, body?: unknown, done = 'Saved') => {
    await apiRequest(path, { method: 'POST', ...(body ? { body } : {}) });
    toast.success(done);
    await refresh();
  };
  const safe = (work: Promise<void>) =>
    void work.catch((error: unknown) => toast.error(errorMessage(error)));
  const columns: Column<PayoutInfo>[] = [
    { key: 'month', header: 'Month', cell: (row) => row.month },
    {
      key: 'who',
      header: 'Publisher',
      cell: (row) =>
        row.publisher ? (
          <Link to={`/admin/users/${row.publisher.id}`} className="text-brand-blue hover:underline">
            {row.publisher.displayName ?? row.publisher.name}
          </Link>
        ) : (
          '—'
        ),
    },
    {
      key: 'gross',
      header: 'Gross',
      align: 'right',
      cell: (row) => <Money paise={row.grossPaise} />,
    },
    { key: 'tds', header: 'TDS', align: 'right', cell: (row) => <Money paise={row.tdsPaise} /> },
    {
      key: 'net',
      header: 'Net',
      align: 'right',
      cell: (row) => <Money paise={row.netPaise} className="font-semibold" />,
    },
    {
      key: 'to',
      header: 'To',
      cell: (row) => (
        <span className="text-xs">
          {row.method === 'upi' ? 'UPI' : 'Bank'} · {row.destination}
        </span>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'utr',
      header: 'UTR',
      cell: (row) => <span className="text-xs">{row.utr ?? row.failureReason ?? '—'}</span>,
    },
  ];
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Monthly batches</CardTitle>
          <CardDescription>
            The payout job makes the batch on the payout day. Approve the payouts, download the bank
            file (payouts move to processing), pay them, then mark each one paid with its UTR.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="batch-month">Make or refresh a batch</Label>
              <Input
                id="batch-month"
                type="month"
                value={newMonth}
                onChange={(event) => setNewMonth(event.target.value)}
                className="w-44"
              />
            </div>
            <Button
              variant="outline"
              onClick={() =>
                safe(act('/admin/payouts/batches', { month: newMonth }, 'Batch updated'))
              }
            >
              Make payouts
            </Button>
          </div>
          {(batches.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No batches yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {(batches.data ?? []).map((batch) => (
                <li key={batch.id} className="flex flex-wrap items-center gap-3 py-2">
                  <span className="font-medium text-brand-navy">{batch.month}</span>
                  <StatusBadge status={batch.status} />
                  <span>{batch.payoutCount} payouts</span>
                  <span>
                    Net <Money paise={batch.totalNetPaise} /> · TDS{' '}
                    <Money paise={batch.totalTdsPaise} />
                  </span>
                  {batch.tdsNotSet ? <Badge variant="warning">TDS rate not set</Badge> : null}
                  <span className="ml-auto flex gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setMonth(batch.month);
                        setPage(1);
                      }}
                    >
                      Show payouts
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void (async () => {
                          try {
                            const { blob, fileName } = await apiDownload(
                              `/admin/payouts/batches/${batch.month}/bank-file`,
                              { method: 'POST' },
                            );
                            saveBlob(blob, fileName);
                            await refresh();
                          } catch (error) {
                            toast.error(errorMessage(error));
                          }
                        })()
                      }
                    >
                      <Download /> Bank file
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={setPage}
        filters={
          <>
            <StatusFilter
              value={status}
              onChange={(next) => {
                setStatus(next);
                setPage(1);
              }}
              options={[
                ['pending', 'Pending'],
                ['approved', 'Approved'],
                ['processing', 'Processing'],
                ['paid', 'Paid'],
                ['on_hold', 'On hold'],
                ['failed', 'Failed'],
                ['rejected', 'Rejected'],
              ]}
            />
            {month ? (
              <Button variant="ghost" size="sm" onClick={() => setMonth(undefined)}>
                {month} ✕
              </Button>
            ) : null}
          </>
        }
        rowActions={[
          {
            label: 'Approve',
            hidden: (row) => !['pending', 'on_hold'].includes(row.status),
            onSelect: (row) =>
              safe(act(`/admin/payouts/${row.id}/approve`, undefined, 'Payout approved')),
          },
          {
            label: 'Hold…',
            hidden: (row) => !['pending', 'approved'].includes(row.status),
            onSelect: (row) =>
              setAsk({
                title: 'Hold this payout?',
                description: 'The publisher is told the reason. Approve it later to pay it.',
                label: 'Reason',
                min: 5,
                action: 'Hold',
                run: (reason) => act(`/admin/payouts/${row.id}/hold`, { reason }, 'Payout on hold'),
              }),
          },
          {
            label: 'Mark paid…',
            hidden: (row) => !['approved', 'processing'].includes(row.status),
            onSelect: (row) =>
              setAsk({
                title: 'Mark as paid',
                description:
                  'Enter the UTR or UPI reference of the transfer. The publisher gets an email.',
                label: 'UTR / reference',
                min: 6,
                action: 'Mark paid',
                run: (utr) => act(`/admin/payouts/${row.id}/paid`, { utr }, 'Marked paid'),
              }),
          },
          {
            label: 'Mark failed…',
            destructive: true,
            hidden: (row) => !['approved', 'processing'].includes(row.status),
            onSelect: (row) =>
              setAsk({
                title: 'The transfer failed?',
                description:
                  'The money goes back to the publisher’s available balance for the next payout.',
                label: 'What went wrong',
                min: 5,
                action: 'Mark failed',
                destructive: true,
                run: (reason) =>
                  act(`/admin/payouts/${row.id}/failed`, { reason }, 'Marked failed'),
              }),
          },
          {
            label: 'Reject…',
            destructive: true,
            hidden: (row) => !['pending', 'on_hold'].includes(row.status),
            onSelect: (row) =>
              setAsk({
                title: 'Reject this payout?',
                description: 'The earnings go back to the available balance.',
                label: 'Reason',
                min: 5,
                action: 'Reject',
                destructive: true,
                run: (reason) =>
                  act(`/admin/payouts/${row.id}/reject`, { reason }, 'Payout rejected'),
              }),
          },
          {
            label: 'Statement (PDF)',
            onSelect: (row) => void download(`/admin/payouts/${row.id}/statement`),
          },
        ]}
        empty={{ title: 'No payouts here' }}
      />
    </div>
  );
}

// --- Reconciliation --------------------------------------------------------------------------

const CHECK_LABEL: Record<string, string> = {
  billed_events_vs_wallet_debits: 'Billed events = wallet debits',
  wallet_charges_vs_earnings_and_commission: 'Charges = publisher earnings + commission',
  payments_vs_topup_credits: 'Payments = top-up credits',
};

const SOCIAL_CHECK =
  /^social_(meta|google)_(pulled_vs_channel|charged_vs_pulled|channel_unreachable)$/;
const SOCIAL_NAMES = { meta: 'Instagram and Facebook', google: 'Google' } as const;

/**
 * Instagram, Facebook and Google checks (plan 17 S10): our pulled spend against what the
 * channel bills, and the wallet charges against the pulled spend. Null for other checks.
 */
function socialCheckLabel(name: string): { channel: string; label: string } | null {
  const match = SOCIAL_CHECK.exec(name);
  if (!match) return null;
  const channel = SOCIAL_NAMES[match[1] as keyof typeof SOCIAL_NAMES];
  const label =
    match[2] === 'pulled_vs_channel'
      ? `${channel}: billed by the channel = spend we pulled`
      : match[2] === 'charged_vs_pulled'
        ? `${channel}: charged to wallets = spend we pulled`
        : `${channel}: could not reach the channel`;
  return { channel, label };
}

const checkLabel = (name: string) => CHECK_LABEL[name] ?? socialCheckLabel(name)?.label ?? name;

/** The social checks that did not match, newest day first (plan 17 S10). */
function SocialDifferences({ rows }: { rows: ReconciliationItem[] | undefined }) {
  const differences = (rows ?? []).flatMap((row) =>
    row.checks
      .filter((check) => !check.ok && socialCheckLabel(check.name))
      .map((check) => ({ date: row.date, ...check, ...socialCheckLabel(check.name)! })),
  );
  if (!differences.length) return null;
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Instagram, Facebook and Google differences</CardTitle>
        <CardDescription>
          Days on this page where the channel’s bill, our pulled spend and the wallet charges differ
          by more than ₹1. Check the channel’s billing page for that day.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm">
          <caption className="sr-only">Social reconciliation differences</caption>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="py-2 font-medium">
                Day
              </th>
              <th scope="col" className="py-2 font-medium">
                Check
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Expected
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Actual
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Difference
              </th>
            </tr>
          </thead>
          <tbody>
            {differences.map((item) => (
              <tr key={`${item.date}-${item.name}`} className="border-b last:border-b-0">
                <td className="py-2 whitespace-nowrap">{item.date}</td>
                <td className="py-2">{item.label}</td>
                <td className="py-2 text-right">
                  <Money paise={item.expected} />
                </td>
                <td className="py-2 text-right">
                  <Money paise={item.actual} />
                </td>
                <td className="py-2 text-right font-semibold text-error">
                  {item.name.endsWith('_channel_unreachable') ? (
                    'Not checked'
                  ) : (
                    <Money paise={item.actual - item.expected} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function ReconciliationTab() {
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ['admin', 'finance', 'reconciliation', page],
    queryFn: () =>
      apiList<ReconciliationItem>('/admin/finance/reconciliations', { query: { page, limit: 30 } }),
    placeholderData: keepPreviousData,
  });
  const amount = (value: number, unit: string) =>
    unit === 'micros' ? <Money paise={Math.round(value / 10_000)} /> : <Money paise={value} />;
  const columns: Column<ReconciliationItem>[] = [
    { key: 'date', header: 'Day', cell: (row) => row.date },
    {
      key: 'ok',
      header: 'Result',
      cell: (row) =>
        row.ok ? (
          <Badge variant="success">All match</Badge>
        ) : (
          <Badge variant="error">Difference</Badge>
        ),
    },
    {
      key: 'checks',
      header: 'Checks',
      cell: (row) => (
        <ul className="space-y-1 text-xs">
          {row.checks.map((check) => (
            <li key={check.name} className={check.ok ? 'text-muted-foreground' : 'text-error'}>
              {check.ok ? '✓' : '✗'} {checkLabel(check.name)}: {amount(check.expected, check.unit)}{' '}
              vs {amount(check.actual, check.unit)}
            </li>
          ))}
        </ul>
      ),
    },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.date}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={setPage}
        empty={{
          title: 'No checks yet',
          description: 'The daily money check runs at 01:30 IST for the day before.',
        }}
      />
      {/* Below the table, so nothing above it moves when the list arrives. */}
      <SocialDifferences rows={list.data?.items} />
    </>
  );
}

/** ADM-07: the finance centre. */
export function AdminFinancePage() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = requested && TABS.includes(requested) ? requested : 'payments';
  const [ask, setAsk] = useState<Ask>(null);
  return (
    <>
      <PageHeader
        title="Finance"
        description="Money in, money out, and the checks that it adds up."
      />
      <Tabs value={tab} onValueChange={(next) => setParams({ tab: next }, { replace: true })}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="payments">Payments</TabsTrigger>
          <TabsTrigger value="ledger">Ledger</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="refunds">Refunds</TabsTrigger>
          <TabsTrigger value="kyc">KYC</TabsTrigger>
          <TabsTrigger value="payouts">Payouts</TabsTrigger>
          <TabsTrigger value="reconciliation">Reconciliation</TabsTrigger>
        </TabsList>
        <TabsContent value="payments">
          <PaymentsTab />
        </TabsContent>
        <TabsContent value="ledger">
          <LedgerTab />
        </TabsContent>
        <TabsContent value="invoices">
          <Card>
            <CardContent className="flex flex-wrap items-center gap-3 pt-6 text-sm">
              <FileText className="size-5 text-brand-blue" />
              <span className="flex-1">
                Tax invoices and credit notes, with filters, downloads and resend, are on their own
                page.
              </span>
              <Button asChild variant="outline">
                <Link to="/admin/invoices">Open invoices</Link>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="refunds">
          <RefundsTab setAsk={setAsk} />
        </TabsContent>
        <TabsContent value="kyc">
          <KycTab setAsk={setAsk} />
        </TabsContent>
        <TabsContent value="payouts">
          <PayoutsTab setAsk={setAsk} />
        </TabsContent>
        <TabsContent value="reconciliation">
          <ReconciliationTab />
        </TabsContent>
      </Tabs>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}
