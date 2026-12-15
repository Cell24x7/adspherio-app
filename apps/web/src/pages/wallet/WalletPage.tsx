import {
  LEDGER_ENTRY_LABELS,
  LedgerEntryType,
  type InvoiceItem,
  type LedgerItem,
  type WalletSummary,
} from '@adspherio/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CalendarClock, Download, Gift, Plus, Wallet } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DateRangePicker, presetRange, type DayRange } from '@/components/ui/date-range-picker';
import { Money } from '@/components/ui/money';
import { RupeeInput } from '@/components/ui/rupee-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatCard } from '@/components/ui/stat-card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiDownload, apiList, apiRequest } from '@/lib/api/client';
import { formatDate, formatDateTime, saveBlob } from '@/lib/format';
import { cn } from '@/lib/utils';
import { hasOpenRefund, useRefunds } from '@/lib/refunds';
import { SOCIAL_LEDGER_TYPES, socialActive, useSocialStatus } from '@/lib/social';
import { WALLET_KEY, openInvoice } from '@/lib/wallet';

import { AddFundsDialog } from './AddFundsDialog';
import { RefundDialog, RefundsList } from './Refunds';

const ALL = 'all';

function useWallet() {
  return useQuery({
    queryKey: [...WALLET_KEY, 'summary'],
    queryFn: () => apiRequest<WalletSummary>('/advertiser/wallet'),
  });
}

function Transactions() {
  /** Instagram, Facebook and Google lines (plan 17 S9) are offered only while that is on. */
  const social = socialActive(useSocialStatus().data);
  const [page, setPage] = useState(1);
  const [type, setType] = useState<string>(ALL);
  const [range, setRange] = useState<DayRange>(presetRange('last30'));
  const query = {
    page,
    limit: 20,
    type: type === ALL ? undefined : type,
    from: range.from,
    to: range.to,
  };
  const list = useQuery({
    queryKey: [...WALLET_KEY, 'transactions', query],
    queryFn: () => apiList<LedgerItem>('/advertiser/wallet/transactions', { query }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<LedgerItem>[] = [
    {
      key: 'date',
      header: 'Date',
      cell: (row) => <span className="whitespace-nowrap">{formatDateTime(row.createdAt)}</span>,
    },
    { key: 'type', header: 'Type', cell: (row) => LEDGER_ENTRY_LABELS[row.type] },
    {
      key: 'description',
      header: 'Details',
      cell: (row) => <span className="text-muted-foreground">{row.description}</span>,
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
      key: 'balance',
      header: 'Balance',
      align: 'right',
      cell: (row) => <Money paise={row.balanceAfterPaise} />,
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
          <>
            <Select
              value={type}
              onValueChange={(value) => {
                setType(value);
                setPage(1);
              }}
            >
              <SelectTrigger className="sm:w-56" aria-label="Type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All types</SelectItem>
                {Object.values(LedgerEntryType)
                  .filter((value) => social || !SOCIAL_LEDGER_TYPES.includes(value))
                  .map((value) => (
                    <SelectItem key={value} value={value}>
                      {LEDGER_ENTRY_LABELS[value]}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <DateRangePicker
              value={range}
              onChange={(next) => {
                setRange(next);
                setPage(1);
              }}
            />
          </>
        }
        toolbarActions={
          <Button
            variant="outline"
            onClick={() =>
              void apiDownload('/advertiser/wallet/transactions/export', {
                query: { type: query.type, from: range.from, to: range.to },
              }).then(({ blob, fileName }) => saveBlob(blob, fileName))
            }
          >
            <Download /> Export CSV
          </Button>
        }
        empty={{ title: 'No transactions in this period' }}
      />
      {social ? (
        <p className="mt-3 text-xs text-muted-foreground">
          Instagram, Facebook and Google spend and Adspherio’s service fee on it are separate lines,
          taken every hour as the channel reports the spend.
        </p>
      ) : null}
    </>
  );
}

function Invoices() {
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: [...WALLET_KEY, 'invoices', page],
    queryFn: () =>
      apiList<InvoiceItem>('/advertiser/wallet/invoices', { query: { page, limit: 20 } }),
    placeholderData: keepPreviousData,
  });
  const columns: Column<InvoiceItem>[] = [
    {
      key: 'number',
      header: 'Invoice',
      cell: (row) => <span className="font-medium">{row.number}</span>,
    },
    { key: 'date', header: 'Date', cell: (row) => formatDate(row.issuedAt) },
    {
      key: 'credit',
      header: 'Credit',
      align: 'right',
      cell: (row) => <Money paise={row.taxablePaise} />,
    },
    {
      key: 'gst',
      header: 'GST',
      align: 'right',
      cell: (row) => <Money paise={row.cgstPaise + row.sgstPaise + row.igstPaise} />,
    },
    {
      key: 'total',
      header: 'Total',
      align: 'right',
      cell: (row) => <Money paise={row.totalPaise} className="font-semibold" />,
    },
    {
      key: 'pdf',
      header: '',
      align: 'right',
      cell: (row) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void openInvoice(`/advertiser/wallet/invoices/${row.id}/download`)}
        >
          <Download /> PDF
        </Button>
      ),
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
      empty={{ title: 'No invoices yet', description: 'You get a GST invoice for every top-up.' }}
    />
  );
}

function LowBalanceAlert({ summary }: { summary: WalletSummary }) {
  const client = useQueryClient();
  const [value, setValue] = useState<number | null>(summary.lowBalanceAlertPaise);
  const save = useMutation({
    mutationFn: (amount: number | null) =>
      apiRequest<WalletSummary>('/advertiser/wallet/alert', {
        method: 'PUT',
        body: { lowBalanceAlertPaise: amount },
      }),
    onSuccess: (data) => {
      client.setQueryData([...WALLET_KEY, 'summary'], data);
      toast.success(
        data.lowBalanceAlertPaise === null
          ? 'Low-balance alert turned off'
          : 'Low-balance alert saved',
      );
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="size-5 text-brand-blue" /> Low-balance alert
        </CardTitle>
        <CardDescription>We email you when your balance falls below this amount.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 sm:flex-row">
        <RupeeInput
          value={value}
          onChange={setValue}
          placeholder="For example 1000"
          aria-label="Alert amount"
          className="sm:w-48"
        />
        <Button
          disabled={save.isPending || value === summary.lowBalanceAlertPaise}
          onClick={() => save.mutate(value)}
        >
          Save
        </Button>
        {summary.lowBalanceAlertPaise !== null ? (
          <Button
            variant="ghost"
            disabled={save.isPending}
            onClick={() => {
              setValue(null);
              save.mutate(null);
            }}
          >
            Turn off
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Advertiser wallet (WAL-03). */
export function WalletPage() {
  const wallet = useWallet();
  const [adding, setAdding] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const refunds = useRefunds();
  const summary = wallet.data;
  return (
    <>
      <PageHeader
        title="Wallet"
        description="Prepaid balance for your campaigns."
        actions={
          <>
            <Button
              variant="outline"
              disabled={!summary?.refundablePaise || hasOpenRefund(refunds.data?.items)}
              title={
                hasOpenRefund(refunds.data?.items) ? 'A refund is already in progress' : undefined
              }
              onClick={() => setRefunding(true)}
            >
              Request refund
            </Button>
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add funds
            </Button>
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Available balance"
          icon={Wallet}
          loading={wallet.isPending}
          value={<Money paise={summary?.availablePaise ?? 0} />}
          hint={
            summary?.heldPaise ? (
              <>
                Incl. <Money paise={summary.heldPaise} /> on hold
              </>
            ) : undefined
          }
        />
        <StatCard
          label="Paid credit (refundable)"
          loading={wallet.isPending}
          value={<Money paise={summary?.refundablePaise ?? 0} />}
        />
        <StatCard
          label="Promotional credit"
          icon={Gift}
          loading={wallet.isPending}
          value={<Money paise={summary?.promoPaise ?? 0} />}
          hint="Not refundable"
        />
        <StatCard
          label="Reserved today"
          icon={CalendarClock}
          loading={wallet.isPending}
          value={<Money paise={summary?.reservedTodayPaise ?? 0} />}
          hint="Most your running campaigns can spend today"
        />
      </div>
      <Tabs defaultValue="transactions" className="mt-6">
        <TabsList>
          <TabsTrigger value="transactions">Transactions</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="refunds">Refunds</TabsTrigger>
          <TabsTrigger value="alert">Alert</TabsTrigger>
        </TabsList>
        <TabsContent value="transactions">
          <Transactions />
        </TabsContent>
        <TabsContent value="invoices">
          <Invoices />
        </TabsContent>
        <TabsContent value="refunds">
          <RefundsList />
        </TabsContent>
        <TabsContent value="alert" className={cn(!summary && 'opacity-50')}>
          {summary ? (
            <LowBalanceAlert key={String(summary.lowBalanceAlertPaise)} summary={summary} />
          ) : null}
        </TabsContent>
      </Tabs>
      <AddFundsDialog open={adding} onOpenChange={setAdding} />
      <RefundDialog
        open={refunding}
        onOpenChange={setRefunding}
        refundablePaise={summary?.refundablePaise ?? 0}
      />
    </>
  );
}
