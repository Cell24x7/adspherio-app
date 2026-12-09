import { adUnitRequestSchema, type AdUnitInfo } from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { MultiSelect } from '@/components/ui/combobox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  SubmitButton,
  useZodForm,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';
import { NO_FILL_LABELS, PLACEMENT_LABELS, SIZE_OPTIONS, siteKeys } from '@/lib/sites';

/** PUB-04: create or edit an ad unit. After creating, the code dialog opens. */
export function AdUnitFormDialog({
  siteId,
  unit,
  open,
  onOpenChange,
  onCreated,
}: {
  siteId: string;
  /** Edit this unit; create a new one when missing. */
  unit?: AdUnitInfo | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (unit: AdUnitInfo) => void;
}) {
  const client = useQueryClient();
  const form = useZodForm(adUnitRequestSchema, {
    values: unit
      ? {
          name: unit.name,
          format: unit.format,
          sizes: unit.sizes,
          placement: unit.placement,
          noFill: {
            behavior: unit.noFill.behavior,
            ...(unit.noFill.fallbackHtml ? { fallbackHtml: unit.noFill.fallbackHtml } : {}),
          },
        }
      : {
          name: '',
          format: 'banner',
          sizes: ['300x250'],
          placement: 'sidebar',
          noFill: { behavior: 'collapse' },
        },
  });
  const format = form.watch('format');
  const noFill = form.watch('noFill.behavior');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{unit ? 'Edit ad unit' : 'New ad unit'}</DialogTitle>
          <DialogDescription>
            One unit is one place on your pages where an ad shows. Changes apply to the code you
            already added; you do not need to copy it again.
          </DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              const saved = await apiRequest<AdUnitInfo>(
                unit ? `/publisher/units/${unit.id}` : `/publisher/sites/${siteId}/units`,
                { method: unit ? 'PUT' : 'POST', body: values },
              );
              await client.invalidateQueries({ queryKey: siteKeys.one(siteId) });
              await client.invalidateQueries({ queryKey: siteKeys.all });
              toast.success(unit ? 'Ad unit saved' : 'Ad unit created');
              onOpenChange(false);
              if (!unit) onCreated?.(saved);
            } catch (error) {
              if (
                !applyFieldErrors(error, form.setError, [
                  'name',
                  'format',
                  'sizes',
                  'placement',
                  'noFill.fallbackHtml',
                ])
              )
                throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} placeholder="For example: Sidebar top" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="format"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Format</FormLabel>
                <FormControl>
                  <RadioGroup
                    className="grid grid-cols-2 gap-2"
                    value={field.value}
                    disabled={Boolean(unit)}
                    onValueChange={(value) => {
                      field.onChange(value);
                      form.setValue('sizes', value === 'video' ? [] : ['300x250']);
                    }}
                  >
                    {(['banner', 'video'] as const).map((value) => (
                      <label
                        key={value}
                        className="flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm"
                      >
                        <RadioGroupItem value={value} />
                        {value === 'banner' ? 'Banner (image)' : 'Video'}
                      </label>
                    ))}
                  </RadioGroup>
                </FormControl>
                {unit ? <FormDescription>The format cannot change later.</FormDescription> : null}
                <FormMessage />
              </FormItem>
            )}
          />
          {format === 'banner' ? (
            <FormField
              control={form.control}
              name="sizes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Sizes</FormLabel>
                  <FormControl>
                    <MultiSelect
                      options={SIZE_OPTIONS}
                      value={field.value ?? []}
                      onChange={field.onChange}
                      max={10}
                      placeholder="Choose sizes"
                    />
                  </FormControl>
                  <FormDescription>
                    Choose more than one to let the unit pick the size that fits the space.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}
          <FormField
            control={form.control}
            name="placement"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Where on the page</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {Object.entries(PLACEMENT_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormDescription>Only used to group your reports.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="noFill.behavior"
            render={({ field }) => (
              <FormItem>
                <FormLabel>When there is no ad</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {Object.entries(NO_FILL_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          {noFill === 'fallback_html' ? (
            <FormField
              control={form.control}
              name="noFill.fallbackHtml"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Your HTML</FormLabel>
                  <FormControl>
                    <Textarea
                      {...field}
                      value={field.value ?? ''}
                      className="font-mono text-xs"
                      rows={4}
                      maxLength={10_000}
                    />
                  </FormControl>
                  <FormDescription>
                    Shown in a sandboxed frame, so scripts cannot run.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <SubmitButton>{unit ? 'Save' : 'Create unit'}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** The two snippets to paste, and the test link (PUB-04, TAG-08). */
export function UnitCode({ unit }: { unit: AdUnitInfo }) {
  return (
    <div className="min-w-0 space-y-4">
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-brand-navy">1. Once per page, inside &lt;head&gt;</p>
        <CodeBlock label="Site script" code={unit.code.siteScript} />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-brand-navy">2. Where the ad should show</p>
        <CodeBlock label={`Ad unit: ${unit.name}`} code={unit.code.unitDiv} />
      </div>
      <Alert tone="info" title="Test it">
        Open{' '}
        <a
          className="font-medium text-brand-blue underline"
          href={unit.code.testUrl}
          target="_blank"
          rel="noreferrer"
        >
          {unit.code.testUrl} <ExternalLink className="inline size-3" />
        </a>{' '}
        to see a test ad. Test views are not counted or paid. Problems?{' '}
        <Link className="font-medium text-brand-blue underline" to="/publisher/install-guide">
          Read the install guide
        </Link>
        .
      </Alert>
    </div>
  );
}

export function UnitCodeDialog({
  unit,
  onOpenChange,
}: {
  unit: AdUnitInfo | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={Boolean(unit)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add the code to your website</DialogTitle>
          <DialogDescription>
            Copy both parts. Ads start showing once the website is approved.
          </DialogDescription>
        </DialogHeader>
        {unit ? <UnitCode unit={unit} /> : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
