import type { InvoiceItem } from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/button';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DateRangePicker, presetRange, type DayRange } from '@/components/ui/date-range-picker';
import { Money } from '@/components/ui/money';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiList } from '@/lib/api/client';
import { formatDate } from '@/lib/format';
import { openInvoice } from '@/lib/wallet';

/** Every GST invoice (WAL-04 / ADM-07), with search and download. */
export function AdminInvoicesPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [range, setRange] = useState<DayRange>(presetRange('thisMonth'));
  const query = { page, limit: 25, q: q || undefined, from: range.from, to: range.to };
  const list = useQuery({
    queryKey: ['admin', 'invoices', query],
    queryFn: () => apiList<InvoiceItem>('/admin/invoices', { query }),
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
      key: 'buyer',
      header: 'Advertiser',
      cell: (row) => (
        <Link className="text-brand-blue hover:underline" to={`/admin/users/${row.advertiserId}`}>
          {row.buyerName}
        </Link>
      ),
    },
    {
      key: 'taxable',
      header: 'Taxable',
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
          onClick={() => void openInvoice(`/admin/invoices/${row.id}/download`)}
        >
          <Download /> PDF
        </Button>
      ),
    },
  ];
  return (
    <>
      <PageHeader title="Invoices" description="GST invoices for every wallet top-up." />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(row) => row.id}
        loading={list.isFetching}
        meta={list.data?.meta}
        onPageChange={setPage}
        search={q}
        onSearchChange={(value) => {
          setQ(value);
          setPage(1);
        }}
        searchPlaceholder="Invoice number, advertiser or GSTIN"
        filters={
          <DateRangePicker
            value={range}
            onChange={(next) => {
              setRange(next);
              setPage(1);
            }}
          />
        }
        empty={{ title: 'No invoices in this period' }}
      />
    </>
  );
}
