/** Dev-only page (/dev/components): every UI-04 component with sample data. */
import { CATEGORY_SEED, INDIAN_STATES, type PageMeta } from '@adspherio/shared';
import { Eye, Inbox, MousePointerClick } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AreaChart, BarChart, LineChart } from '@/components/ui/charts';
import { Checkbox } from '@/components/ui/checkbox';
import { CodeBlock } from '@/components/ui/code-block';
import { Combobox, MultiSelect } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type Column } from '@/components/ui/data-table';
import { DatePicker, DateTimePicker } from '@/components/ui/date-picker';
import { DateRangePicker, presetRange, type DayRange } from '@/components/ui/date-range-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Sheet,
  SheetContent,
} from '@/components/ui/dialog';
import { Alert, EmptyState, Skeleton, Spinner } from '@/components/ui/feedback';
import { FileUpload } from '@/components/ui/file-upload';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MapPicker, type RadiusPin } from '@/components/ui/map-picker';
import { Money, NumberText, formatPercent } from '@/components/ui/money';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatCard } from '@/components/ui/stat-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Stepper } from '@/components/ui/stepper';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

const STATES = INDIAN_STATES.map((state) => ({ value: state.code, label: state.name }));
const CATEGORIES = CATEGORY_SEED.map((category) => ({
  value: category.slug,
  label: category.name,
}));
const CHART = Array.from({ length: 7 }, (_, index) => ({
  day: `Dec ${index + 1}`,
  impressions: 1200 + index * 340,
  clicks: 18 + index * 5,
  spend: 900 + index * 120,
}));

interface Row {
  id: string;
  name: string;
  status: string;
  spendPaise: number;
}
const ROWS: Row[] = [
  { id: '1', name: 'Diwali Sale – Banners', status: 'active', spendPaise: 1_23_456 },
  { id: '2', name: 'New Collection – Video', status: 'pending_review', spendPaise: 45_600 },
  { id: '3', name: 'Wedding Season', status: 'draft', spendPaise: 0 },
];
const COLUMNS: Column<Row>[] = [
  { key: 'name', header: 'Campaign', sortKey: 'name', cell: (row) => row.name },
  { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  {
    key: 'spend',
    header: 'Spend',
    align: 'right',
    sortKey: 'spend',
    cell: (row) => <Money paise={row.spendPaise} />,
  },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

export function ComponentsGallery() {
  const [state, setState] = useState<string | undefined>('MH');
  const [categories, setCategories] = useState<string[]>(['news', 'sports']);
  const [date, setDate] = useState<Date | undefined>(new Date());
  const [dateTime, setDateTime] = useState<Date | undefined>(new Date());
  const [range, setRange] = useState<DayRange>(presetRange('last7'));
  const [sort, setSort] = useState<string | undefined>('-spend');
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [step, setStep] = useState(1);
  const [pins, setPins] = useState<RadiusPin[]>([
    { lat: 19.076, lng: 72.8777, radiusKm: 15, label: 'Mumbai' },
  ]);
  const [loadingTable, setLoadingTable] = useState(false);
  const meta: PageMeta = { page: 1, limit: 3, total: 3, totalPages: 1 };

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <h1 className="text-3xl">Component library (UI-04)</h1>

      <Section title="Form controls">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="g-input">Input</Label>
            <Input id="g-input" placeholder="Type here" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="g-select">Select</Label>
            <Select defaultValue="cpm">
              <SelectTrigger id="g-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="cpm">CPM</SelectItem>
                <SelectItem value="cpc">CPC</SelectItem>
                <SelectItem value="cpv">CPV</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Combobox</Label>
            <Combobox
              options={STATES}
              value={state}
              onChange={setState}
              placeholder="Choose a state"
            />
          </div>
          <div className="space-y-1.5 md:col-span-2">
            <Label>Searchable multi-select</Label>
            <MultiSelect
              options={CATEGORIES}
              value={categories}
              onChange={setCategories}
              placeholder="Choose categories"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="g-text">Textarea</Label>
            <Textarea id="g-text" placeholder="Notes" />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox defaultChecked /> Checkbox
          </label>
          <RadioGroup defaultValue="a" className="flex gap-4">
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="a" /> Radio A
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="b" /> Radio B
            </label>
          </RadioGroup>
          <label className="flex items-center gap-2 text-sm">
            <Switch defaultChecked /> Switch
          </label>
          <div className="space-y-1.5">
            <Label>Date picker</Label>
            <DatePicker value={date} onChange={setDate} />
          </div>
          <div className="space-y-1.5">
            <Label>Date and time</Label>
            <DateTimePicker value={dateTime} onChange={setDateTime} />
          </div>
          <div className="space-y-1.5">
            <Label>Date range with presets</Label>
            <DateRangePicker value={range} onChange={setRange} />
          </div>
        </div>
      </Section>

      <Section title="Data display">
        <div className="grid gap-4 md:grid-cols-3">
          <StatCard
            label="Impressions"
            icon={Eye}
            value={<NumberText value={12_34_567} />}
            changePercent={12.4}
            hint="vs last 7 days"
          />
          <StatCard
            label="Clicks"
            icon={MousePointerClick}
            value={<NumberText value={4_210} />}
            changePercent={-3.1}
            hint="vs last 7 days"
          />
          <StatCard
            label="Spend"
            value={<Money paise={9_86_372} />}
            changePercent={8}
            higherIsBetter={false}
            hint={`CTR ${formatPercent(0.34)}`}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {[
            'active',
            'pending_review',
            'rejected',
            'paused',
            'draft',
            'scheduled',
            'paused_insufficient_funds',
            'completed',
          ].map((status) => (
            <StatusBadge key={status} status={status} />
          ))}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setLoadingTable(true);
            setTimeout(() => setLoadingTable(false), 1500);
          }}
        >
          Show loading state
        </Button>
        <DataTable
          columns={COLUMNS}
          rows={
            loadingTable
              ? undefined
              : ROWS.filter((row) => row.name.toLowerCase().includes(search.toLowerCase()))
          }
          loading={loadingTable}
          rowKey={(row) => row.id}
          meta={meta}
          sort={sort}
          onSortChange={setSort}
          search={search}
          onSearchChange={setSearch}
          rowActions={[
            { label: 'Pause', onSelect: () => toast('Paused') },
            { label: 'Delete', destructive: true, onSelect: () => toast.error('Deleted') },
          ]}
        />
        <div className="grid gap-4 lg:grid-cols-3">
          <LineChart
            data={CHART}
            xKey="day"
            series={[
              { key: 'impressions', label: 'Impressions' },
              { key: 'clicks', label: 'Clicks' },
            ]}
            height={220}
          />
          <BarChart
            data={CHART}
            xKey="day"
            series={[{ key: 'clicks', label: 'Clicks' }]}
            height={220}
          />
          <AreaChart
            data={CHART}
            xKey="day"
            series={[{ key: 'spend', label: 'Spend (₹)' }]}
            height={220}
            formatValue={(value) => `₹${value.toLocaleString('en-IN')}`}
          />
        </div>
      </Section>

      <Section title="Overlays and flows">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setModal(true)}>Modal</Button>
          <Button variant="outline" onClick={() => setSheet(true)}>
            Side sheet
          </Button>
          <Button variant="destructive" onClick={() => setConfirm(true)}>
            Confirm dialog
          </Button>
          <Button variant="secondary" onClick={() => toast.success('Saved')}>
            Success toast
          </Button>
          <Button variant="secondary" onClick={() => toast.error('Payment failed')}>
            Error toast
          </Button>
        </div>
        <Dialog open={modal} onOpenChange={setModal}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Modal</DialogTitle>
              <DialogDescription>Centred dialog with a close button.</DialogDescription>
            </DialogHeader>
          </DialogContent>
        </Dialog>
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent>
            <h2 className="text-lg">Side sheet</h2>
            <p className="text-sm text-muted-foreground">Details and filters open here.</p>
          </SheetContent>
        </Sheet>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title="Stop this campaign?"
          description="It cannot be started again."
          destructive
          confirmLabel="Stop"
          onConfirm={() => new Promise((resolve) => setTimeout(resolve, 800))}
        />
        <Tabs defaultValue="one">
          <TabsList>
            <TabsTrigger value="one">Overview</TabsTrigger>
            <TabsTrigger value="two">Ads</TabsTrigger>
          </TabsList>
          <TabsContent value="one">Overview tab</TabsContent>
          <TabsContent value="two">Ads tab</TabsContent>
        </Tabs>
        <Stepper
          steps={[
            { key: 'a', label: 'Basics' },
            { key: 'b', label: 'Budget' },
            { key: 'c', label: 'Targeting' },
            { key: 'd', label: 'Review' },
          ]}
          current={step}
          onStepClick={setStep}
        />
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setStep((value) => Math.max(0, value - 1))}
          >
            Back
          </Button>
          <Button size="sm" onClick={() => setStep((value) => Math.min(3, value + 1))}>
            Next
          </Button>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <EmptyState
            icon={Inbox}
            title="No campaigns yet"
            description="Create your first campaign."
            action={<Button size="sm">Create campaign</Button>}
          />
          <div className="space-y-2">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-4" />
            <Skeleton className="h-4 w-3/4" />
            <Spinner />
          </div>
          <div className="space-y-2">
            <Alert tone="info">Info message</Alert>
            <Alert tone="warning">Low wallet balance</Alert>
            <Alert tone="error">Payment failed</Alert>
          </div>
        </div>
      </Section>

      <Section title="Special">
        <div className="grid gap-4 md:grid-cols-2">
          <FileUpload
            purpose="dev_test"
            onUploaded={(file) => toast.success(`Uploaded ${file.name}`)}
            hint="Images up to 2 MB (log in first)"
          />
          <CodeBlock
            label="Ad tag"
            code={
              '<script async src="https://cdn.adspherio.com/tag.js"></script>\n<div data-adspherio-unit="AbC123xyZ"></div>'
            }
          />
        </div>
        <p className="text-sm">
          Money: <Money paise={1_23_45_678} /> · compact <Money paise={1_23_45_678} compact /> ·
          count <NumberText value={98_76_543} /> · compact <NumberText value={98_76_543} compact />
        </p>
        <MapPicker value={pins} onChange={setPins} />
      </Section>
    </main>
  );
}
