import {
  AUTO_AD_POSITIONS,
  AUTO_AD_POSITION_LABELS,
  autoAdsRequestSchema,
  type AutoAdPosition,
  type AutoAdsInfo,
} from '@adspherio/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { useCurrentUser } from '@/app/guards';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MultiSelect } from '@/components/ui/combobox';
import { DataTable } from '@/components/ui/data-table';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { autoAdsKeys, positionText, sizesText } from '@/lib/autoAds';
import { SIZE_OPTIONS } from '@/lib/sites';

type Slot = AutoAdsInfo['slots'][number];

/** A row of the form: an existing space (with id) or a new one. */
interface Draft {
  key: string;
  id: string | null;
  name: string;
  position: AutoAdPosition;
  paragraph: string;
  selector: string;
  sizes: string[];
  active: boolean;
}

const DEFAULT_SIZES: Record<AutoAdPosition, string[]> = {
  in_content: ['300x250', '336x280'],
  end_of_content: ['300x250', '728x90'],
  anchor_bottom: ['320x50', '728x90'],
  before_selector: ['300x250', '728x90'],
  after_selector: ['300x250', '728x90'],
};

let nextKey = 0;
const newKey = () => `new-${String((nextKey += 1))}`;

const toDraft = (slot: Slot): Draft => ({
  key: slot.id,
  id: slot.id,
  name: slot.name,
  position: slot.position,
  paragraph: String(slot.paragraph ?? 2),
  selector: slot.selector ?? '',
  sizes: slot.sizes,
  active: slot.active,
});

const needsSelector = (position: AutoAdPosition) =>
  position === 'before_selector' || position === 'after_selector';

/**
 * Auto ads of a website (plan 19): the ad spaces the site script places by itself. The super
 * admin turns them on or off and sets where they go; other admins only see them.
 */
export function AutoAdsCard({ siteId }: { siteId: string }) {
  const me = useCurrentUser();
  const info = useQuery({
    queryKey: autoAdsKeys.admin(siteId),
    queryFn: () => apiRequest<AutoAdsInfo>(`/admin/sites/${siteId}/auto-ads`),
  });
  return (
    <Card className="lg:col-span-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Auto ads
          {info.data ? (
            <Badge variant={info.data.enabled ? 'success' : 'outline'}>
              {info.data.enabled ? 'On' : 'Off'}
            </Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          The site script places these ad spaces by itself; the publisher adds nothing per space.
          Changes reach the website within about a minute.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {info.error ? (
          <Alert tone="error">{errorMessage(info.error)}</Alert>
        ) : !info.data ? (
          <Skeleton className="h-32 w-full" />
        ) : me.isSuperAdmin ? (
          <AutoAdsForm key={JSON.stringify(info.data)} siteId={siteId} info={info.data} />
        ) : (
          <AutoAdsTable slots={info.data.slots} />
        )}
      </CardContent>
    </Card>
  );
}

/** The spaces as a table (other admins, and the publisher). */
export function AutoAdsTable({ slots }: { slots: readonly Slot[] }) {
  return (
    <DataTable
      columns={[
        { key: 'name', header: 'Name', cell: (row: Slot) => row.name },
        { key: 'position', header: 'Where', cell: (row: Slot) => positionText(row) },
        { key: 'sizes', header: 'Sizes', cell: (row: Slot) => sizesText(row.sizes) },
        {
          key: 'active',
          header: 'Status',
          cell: (row: Slot) => (
            <Badge variant={row.active ? 'success' : 'outline'}>
              {row.active ? 'Active' : 'Paused'}
            </Badge>
          ),
        },
      ]}
      rows={[...slots]}
      rowKey={(row) => row.id}
      empty={{ title: 'No auto ad spaces', description: 'No ads are placed automatically.' }}
    />
  );
}

function AutoAdsForm({ siteId, info }: { siteId: string; info: AutoAdsInfo }) {
  const client = useQueryClient();
  const enabledId = useId();
  const [enabled, setEnabled] = useState(info.enabled);
  const [rows, setRows] = useState<Draft[]>(() => info.slots.map(toDraft));
  const [error, setError] = useState<string | null>(null);
  const change = (key: string, patch: Partial<Draft>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    setError(null);
  };
  const add = () =>
    setRows((current) => [
      ...current,
      {
        key: newKey(),
        id: null,
        name: 'Auto: new space',
        position: 'end_of_content',
        paragraph: '2',
        selector: '',
        sizes: DEFAULT_SIZES.end_of_content,
        active: true,
      },
    ]);
  const save = useMutation({
    mutationFn: (body: unknown) =>
      apiRequest<AutoAdsInfo>(`/admin/sites/${siteId}/auto-ads`, { method: 'PUT', body }),
    onSuccess: async () => {
      toast.success('Auto ads saved');
      await client.invalidateQueries({ queryKey: autoAdsKeys.admin(siteId) });
    },
    onError: (failure) => toast.error(errorMessage(failure)),
  });
  const submit = () => {
    const body = {
      enabled,
      slots: rows.map((row) => ({
        ...(row.id ? { id: row.id } : {}),
        name: row.name,
        position: row.position,
        ...(row.position === 'in_content' ? { paragraph: Number(row.paragraph) } : {}),
        ...(needsSelector(row.position) ? { selector: row.selector } : {}),
        sizes: row.sizes,
        active: row.active,
      })),
    };
    const parsed = autoAdsRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const index = issue?.path[0] === 'slots' ? issue.path[1] : undefined;
      const row = typeof index === 'number' ? rows[index] : undefined;
      setError(`${row ? `${row.name}: ` : ''}${issue?.message ?? 'Check the spaces'}`);
      return;
    }
    save.mutate(body);
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Switch id={enabledId} checked={enabled} onCheckedChange={setEnabled} />
        <Label htmlFor={enabledId}>Place ads automatically on this website</Label>
      </div>
      <div className="space-y-3">
        {rows.map((row, index) => (
          <SlotRow
            key={row.key}
            row={row}
            index={index}
            onChange={(patch) => change(row.key, patch)}
            onRemove={() => setRows((current) => current.filter((item) => item.key !== row.key))}
          />
        ))}
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No spaces. Add one to place ads here.</p>
        ) : null}
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={add} disabled={rows.length >= 20}>
          <Plus /> Add a space
        </Button>
        <Button type="button" onClick={submit} disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save auto ads'}
        </Button>
      </div>
    </div>
  );
}

function SlotRow({
  row,
  index,
  onChange,
  onRemove,
}: {
  row: Draft;
  index: number;
  onChange: (patch: Partial<Draft>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const n = String(index + 1);
  return (
    <fieldset className="grid gap-3 rounded-card border p-3 sm:grid-cols-2 lg:grid-cols-6">
      <legend className="sr-only">Space {n}</legend>
      <div className="space-y-1 lg:col-span-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={row.name}
          maxLength={100}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </div>
      <div className="space-y-1 lg:col-span-2">
        <Label htmlFor={`${id}-position`}>Where</Label>
        <Select
          value={row.position}
          onValueChange={(value) =>
            onChange({
              position: value as AutoAdPosition,
              sizes: DEFAULT_SIZES[value as AutoAdPosition],
            })
          }
        >
          <SelectTrigger id={`${id}-position`} aria-label={`Where space ${n} goes`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AUTO_AD_POSITIONS.map((position) => (
              <SelectItem key={position} value={position}>
                {AUTO_AD_POSITION_LABELS[position]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1 lg:col-span-2">
        {row.position === 'in_content' ? (
          <>
            <Label htmlFor={`${id}-paragraph`}>After paragraph</Label>
            <Input
              id={`${id}-paragraph`}
              type="number"
              min={1}
              max={50}
              value={row.paragraph}
              onChange={(event) => onChange({ paragraph: event.target.value })}
            />
          </>
        ) : needsSelector(row.position) ? (
          <>
            <Label htmlFor={`${id}-selector`}>CSS selector</Label>
            <Input
              id={`${id}-selector`}
              value={row.selector}
              placeholder="#tours or .hero"
              maxLength={200}
              onChange={(event) => onChange({ selector: event.target.value })}
            />
          </>
        ) : null}
      </div>
      <div className="space-y-1 sm:col-span-2 lg:col-span-4">
        <Label htmlFor={`${id}-sizes`}>Sizes</Label>
        <MultiSelect
          id={`${id}-sizes`}
          options={SIZE_OPTIONS}
          value={row.sizes}
          onChange={(sizes) => onChange({ sizes })}
          placeholder="Choose sizes"
          max={10}
        />
      </div>
      <div className="flex items-end justify-between gap-3 sm:col-span-2 lg:col-span-2">
        <div className="flex items-center gap-2 pb-2">
          <Switch
            id={`${id}-active`}
            checked={row.active}
            onCheckedChange={(active) => onChange({ active })}
          />
          <Label htmlFor={`${id}-active`}>Active</Label>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRemove}
          aria-label={`Remove space ${n}`}
        >
          <Trash2 /> Remove
        </Button>
      </div>
    </fieldset>
  );
}
