import type { PayoutInfo, PublisherBalances } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Alert } from '@/components/ui/feedback';
import { Money } from '@/components/ui/money';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiDownload, apiList, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, saveBlob } from '@/lib/format';

const METHOD = { bank_transfer: 'Bank transfer', upi: 'UPI' } as const;

/** The last `count` IST months, newest first: `2026-12`, `2026-11`… */
function recentMonths(count: number, now = new Date()): string[] {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - index, 1));
    return date.toISOString().slice(0, 7);
  });
}

/** Financial years (April–March) from 2026-27 to the current one, newest first. */
function financialYears(now = new Date()): string[] {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const current = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const years: string[] = [];
  for (let year = current; year >= 2026; year -= 1)
    years.push(`${String(year)}-${String((year + 1) % 100).padStart(2, '0')}`);
  return years;
}

const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

async function download(path: string) {
  try {
    const { blob, fileName } = await apiDownload(path);
    saveBlob(blob, fileName);
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

const KYC_TEXT: Record<string, { tone: 'info' | 'warning' | 'success' | 'error'; text: string }> = {
  not_submitted: {
    tone: 'warning',
    text: 'Add your PAN and bank or UPI details. We can only pay you once your KYC is approved.',
  },
  pending_review: {
    tone: 'info',
    text: 'Your KYC is being reviewed, usually within 2 working days.',
  },
  approved: { tone: 'success', text: 'Your KYC is approved.' },
  rejected: { tone: 'error', text: 'Your KYC needs changes before we can pay you.' },
};

/** PAY-01, PAY-05: balances, payout history, statements and the TDS summary. */
export function PayoutsPage() {
  const balances = useQuery({
    queryKey: ['publisher', 'balances'],
    queryFn: () => apiRequest<PublisherBalances>('/publisher/payouts/balances'),
  });
  const payouts = useQuery({
    queryKey: ['publisher', 'payouts'],
    queryFn: () => apiList<PayoutInfo>('/publisher/payouts'),
  });
  const months = recentMonths(12);
  const years = financialYears();
  const [month, setMonth] = useState(months[1] ?? months[0]!);
  const [year, setYear] = useState(years[0]!);
  const data = balances.data;
  const kyc = KYC_TEXT[data?.kycStatus ?? 'not_submitted']!;

  const columns: Column<PayoutInfo>[] = [
    {
      key: 'month',
      header: 'Payout',
      cell: (row) => <span className="font-medium text-brand-navy">{monthLabel(row.month)}</span>,
    },
    {
      key: 'periods',
      header: 'Earnings of',
      cell: (row) => row.periods.map(monthLabel).join(', '),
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
    { key: 'method', header: 'To', cell: (row) => `${METHOD[row.method]} · ${row.destination}` },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'utr',
      header: 'UTR',
      cell: (row) => (
        <span className="text-xs">
          {row.utr ??
            (row.failureReason ? <span className="text-error">{row.failureReason}</span> : '—')}
          {row.paidAt ? (
            <span className="block text-muted-foreground">{formatDate(row.paidAt)}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'statement',
      header: '',
      cell: (row) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void download(`/publisher/payouts/${row.id}/statement`)}
        >
          <FileText /> Statement
        </Button>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Payouts"
        description={`Paid every month on the ${String(data?.nextPayoutDay ?? 21)}th by bank transfer or UPI, once your available earnings reach the minimum.`}
        actions={
          <Button asChild variant="outline">
            <Link to="/publisher/payouts/kyc">Payout details (KYC)</Link>
          </Button>
        }
      />
      <Alert tone={kyc.tone} className="mb-4">
        {kyc.text}{' '}
        {data?.kycStatus !== 'approved' ? (
          <Link to="/publisher/payouts/kyc" className="font-medium text-brand-blue underline">
            {data?.kycStatus === 'not_submitted' ? 'Add details' : 'Open KYC'}
          </Link>
        ) : null}
        {data?.earningsHold
          ? ' Your earnings are on hold while our team reviews your traffic.'
          : ''}
      </Alert>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Pending"
          loading={balances.isPending}
          value={<Money paise={data?.pendingPaise ?? 0} />}
          hint="Estimated, final after the monthly review"
        />
        <StatCard
          label="Available"
          loading={balances.isPending}
          value={<Money paise={data?.availablePaise ?? 0} />}
          hint={
            data && data.availablePaise < data.thresholdPaise ? (
              <>
                Paid once it reaches <Money paise={data.thresholdPaise} showPaise={false} />
              </>
            ) : (
              'Goes out on the next payout day'
            )
          }
        />
        <StatCard
          label="In a payout"
          loading={balances.isPending}
          value={<Money paise={data?.inPayoutPaise ?? 0} />}
        />
        <StatCard
          label="On hold"
          loading={balances.isPending}
          value={<Money paise={data?.onHoldPaise ?? 0} />}
        />
        <StatCard
          label="Paid so far"
          loading={balances.isPending}
          value={<Money paise={data?.paidPaise ?? 0} />}
        />
      </div>

      <h2 className="mt-8 mb-3 text-lg">Payout history</h2>
      <DataTable
        columns={columns}
        rows={payouts.data?.items}
        rowKey={(row) => row.id}
        loading={payouts.isFetching}
        empty={{
          title: 'No payouts yet',
          description:
            'Your first payout appears here on the payout day after your earnings reach the minimum.',
        }}
      />

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Monthly earnings statement</CardTitle>
            <CardDescription>A PDF with your earnings per website per day.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Select value={month} onValueChange={setMonth}>
              <SelectTrigger className="w-56" aria-label="Month">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {months.map((item) => (
                  <SelectItem key={item} value={item}>
                    {monthLabel(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              onClick={() => void download(`/publisher/payouts/statements/${month}`)}
            >
              <Download /> Download PDF
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>TDS summary</CardTitle>
            <CardDescription>
              Payouts and TDS for a financial year (April–March), for your tax return.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Select value={year} onValueChange={setYear}>
              <SelectTrigger className="w-40" aria-label="Financial year">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {years.map((item) => (
                  <SelectItem key={item} value={item}>
                    FY {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              onClick={() => void download(`/publisher/payouts/tds/${year}`)}
            >
              <Download /> Download CSV
            </Button>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
