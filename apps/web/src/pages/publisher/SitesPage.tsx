import { createSiteRequestSchema, type SiteInfo } from '@adspherio/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Globe, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { DataTable, type Column } from '@/components/ui/data-table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/feedback';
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
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { applyFieldErrors } from '@/lib/api/errors';
import { formatDate } from '@/lib/format';
import { LANGUAGE_OPTIONS, categoryName, siteKeys, tagHealth, useCategories } from '@/lib/sites';

/** PUB-01: the publisher's websites. */
export function SitesPage() {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const sites = useQuery({
    queryKey: siteKeys.all,
    queryFn: () => apiRequest<SiteInfo[]>('/publisher/sites'),
  });
  const categories = useCategories();
  const columns: Column<SiteInfo>[] = [
    {
      key: 'domain',
      header: 'Website',
      cell: (row) => (
        <div>
          <p className="font-medium text-brand-navy">{row.domain}</p>
          <p className="text-xs text-muted-foreground">{row.name}</p>
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'category',
      header: 'Category',
      cell: (row) => categoryName(categories.data, row.primaryCategory),
    },
    { key: 'units', header: 'Ad units', align: 'right', cell: (row) => row.adUnitCount },
    {
      key: 'tag',
      header: 'Tag',
      cell: (row) =>
        row.status === 'approved' ? (
          <span className="text-xs text-muted-foreground">
            {tagHealth(row.lastImpressionAt).label}
          </span>
        ) : (
          '—'
        ),
    },
    { key: 'added', header: 'Added', cell: (row) => formatDate(row.createdAt) },
  ];
  return (
    <>
      <PageHeader
        title="Websites"
        description="Add your websites, prove you own them, and create ad units once they are approved."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/publisher/install-guide">
                <BookOpen /> Install guide
              </Link>
            </Button>
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add website
            </Button>
          </>
        }
      />
      {sites.data && sites.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={Globe}
            title="Add your first website"
            description="You prove you own it with a meta tag, a file or a DNS record. Our team then reviews it, usually within 2 working days."
            action={
              <Button onClick={() => setAdding(true)}>
                <Plus /> Add website
              </Button>
            }
          />
        </Card>
      ) : (
        <DataTable
          columns={columns}
          rows={sites.data}
          rowKey={(row) => row.id}
          loading={sites.isFetching}
          onRowClick={(row) => void navigate(`/publisher/sites/${row.id}`)}
          empty={{ title: 'No websites yet' }}
        />
      )}
      <AddSiteDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}

function AddSiteDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const categories = useCategories();
  const categoryOptions = (categories.data ?? [])
    .filter((category) => !category.sensitive)
    .map((category) => ({ value: category.slug, label: category.name }));
  const form = useZodForm(createSiteRequestSchema, {
    defaultValues: { domain: '', name: '', primaryCategory: '', language: 'en' },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) form.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a website</DialogTitle>
          <DialogDescription>
            Next you prove you own it. Subdomains (like blog.example.com) are separate websites.
          </DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            try {
              const site = await apiRequest<SiteInfo>('/publisher/sites', {
                method: 'POST',
                body: values,
              });
              await client.invalidateQueries({ queryKey: siteKeys.all });
              toast.success(`${site.domain} added`);
              form.reset();
              onOpenChange(false);
              void navigate(`/publisher/sites/${site.id}`);
            } catch (error) {
              if (
                !applyFieldErrors(error, form.setError, [
                  'domain',
                  'name',
                  'primaryCategory',
                  'secondaryCategory',
                  'language',
                  'monthlyVisitors',
                  'description',
                ])
              )
                throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="domain"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Website address</FormLabel>
                <FormControl>
                  <Input {...field} placeholder="example.com" autoComplete="url" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} placeholder="Shown in your reports" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="primaryCategory"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Main topic</FormLabel>
                  <FormControl>
                    <Combobox
                      options={categoryOptions}
                      value={field.value || undefined}
                      onChange={(value) => field.onChange(value ?? '')}
                      placeholder="Choose a topic"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="secondaryCategory"
              render={({ field }) => (
                <FormItem>
                  <FormLabel optional>Second topic</FormLabel>
                  <FormControl>
                    <Combobox
                      options={categoryOptions}
                      value={field.value ?? undefined}
                      onChange={(value) => field.onChange(value ?? undefined)}
                      placeholder="None"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="language"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Main language</FormLabel>
                  <FormControl>
                    <Combobox
                      options={LANGUAGE_OPTIONS}
                      value={field.value}
                      onChange={(value) => field.onChange(value ?? 'en')}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="monthlyVisitors"
              render={({ field }) => (
                <FormItem>
                  <FormLabel optional>Visitors a month</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={field.value ?? ''}
                      onBlur={field.onBlur}
                      onChange={(event) =>
                        field.onChange(
                          event.target.value === '' ? undefined : Number(event.target.value),
                        )
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="description"
            render={({ field }) => (
              <FormItem>
                <FormLabel optional>About the website</FormLabel>
                <FormControl>
                  <Textarea {...field} value={field.value ?? ''} maxLength={1000} />
                </FormControl>
                <FormDescription>Helps our team review it faster.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <SubmitButton pendingLabel="Adding…">Add website</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
