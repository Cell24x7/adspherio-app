import {
  CHILDREN_CATEGORY,
  createAppRequestSchema,
  parseStoreUrl,
  type AppInfo,
  type AppLookupPreview,
  type CreateAppRequest,
} from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Plus, Search, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { AppIcon, PlatformBadge } from '@/components/ui/app-icon';
import { Badge } from '@/components/ui/badge';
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
import { Alert, EmptyState } from '@/components/ui/feedback';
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
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/layouts/PanelLayout';
import { ApiError, apiRequest } from '@/lib/api/client';
import { applyFieldErrors, errorMessage } from '@/lib/api/errors';
import {
  CHILDREN_REFUSED,
  STORE_STATUS,
  appKeys,
  genreLabel,
  platformLabel,
  useOwnApps,
} from '@/lib/apps';
import { formatDate } from '@/lib/format';
import { usePublicConfig } from '@/lib/publicConfig';
import { LANGUAGE_OPTIONS, categoryName, useCategories } from '@/lib/sites';

/** APP-01 (plan 15 P1–P15): the publisher's apps. */
export function AppsPage() {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const { appsEnabled } = usePublicConfig();
  const apps = useOwnApps();
  const categories = useCategories();
  const list = Array.isArray(apps.data) ? apps.data : undefined;
  const columns: Column<AppInfo>[] = [
    {
      key: 'name',
      header: 'App',
      cell: (row) => (
        <div className="flex items-center gap-3">
          <AppIcon src={row.app.iconUrl} />
          <div>
            <p className="font-medium text-brand-navy">{row.name}</p>
            <p className="text-xs text-muted-foreground">
              {platformLabel(row.app.platform)} · {row.app.storeId}
            </p>
          </div>
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      key: 'store',
      header: 'Store',
      cell: (row) => (
        <Badge variant={STORE_STATUS[row.app.storeStatus].tone}>
          {STORE_STATUS[row.app.storeStatus].label}
        </Badge>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      cell: (row) => categoryName(categories.data, row.primaryCategory),
    },
    { key: 'units', header: 'Ad units', align: 'right', cell: (row) => row.adUnitCount },
    { key: 'added', header: 'Added', cell: (row) => formatDate(row.createdAt) },
  ];
  const addButton = (
    <Button onClick={() => setAdding(true)} disabled={!appsEnabled}>
      <Plus /> Add app
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Apps"
        description={
          appsEnabled
            ? 'Add your Android and iOS apps, prove they are yours with app-ads.txt, and show ads with our SDK once they are approved.'
            : 'Adding new apps is paused for now. Your apps stay and you can still edit them.'
        }
        actions={addButton}
      />
      {list && list.length === 0 ? (
        <Card>
          <EmptyState
            icon={Smartphone}
            title="Add your first app"
            description="Paste its Google Play or App Store link. You prove it is yours with a line in app-ads.txt on the website listed in the store. Our team then reviews it, usually within 2 working days."
            action={addButton}
          />
        </Card>
      ) : (
        <DataTable
          columns={columns}
          rows={list}
          rowKey={(row) => row.id}
          loading={apps.isFetching}
          onRowClick={(row) => void navigate(`/publisher/apps/${row.id}`)}
          empty={{ title: 'No apps yet' }}
        />
      )}
      <AddAppDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}

const STORE_EXAMPLE = 'https://play.google.com/store/apps/details?id=com.example.app';

/**
 * Add an app (plan 15 P5–P9): paste the store link, look it up, check the preview, then choose
 * the category and language and answer the children's question. The name, icon and developer
 * website come from the store and cannot be typed, except the name when the page cannot be read.
 */
export function AddAppDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const categories = useCategories();
  const [preview, setPreview] = useState<AppLookupPreview | null>(null);
  const [looking, setLooking] = useState(false);
  const categoryOptions = (categories.data ?? [])
    .filter((category) => !category.sensitive && category.slug !== CHILDREN_CATEGORY)
    .map((category) => ({ value: category.slug, label: category.name }));
  const form = useZodForm(createAppRequestSchema, {
    defaultValues: { store: '', primaryCategory: '', language: 'en' },
  });
  const forChildren = form.watch('forChildren');
  const close = (next: boolean) => {
    if (!next) {
      form.reset();
      setPreview(null);
    }
    onOpenChange(next);
  };

  const lookup = async () => {
    // Let the field's own check (run when it lost focus) finish first, so it cannot clear ours.
    await form.trigger('store');
    const store = form.getValues('store').trim();
    form.clearErrors('store');
    setPreview(null);
    if (!parseStoreUrl(store)) {
      form.setError('store', {
        type: 'manual',
        message: `Paste a Google Play or App Store link, like ${STORE_EXAMPLE}`,
      });
      return;
    }
    setLooking(true);
    try {
      const found = await apiRequest<AppLookupPreview>('/publisher/apps/lookup', {
        method: 'POST',
        body: { store },
      });
      setPreview(found);
      const suggested = found.suggestedCategory;
      if (
        suggested &&
        !form.getValues('primaryCategory') &&
        categoryOptions.some((option) => option.value === suggested)
      )
        form.setValue('primaryCategory', suggested);
    } catch (error) {
      const field =
        error instanceof ApiError
          ? error.details.find((detail) => detail.path === 'store')
          : undefined;
      form.setError('store', { type: 'server', message: field?.message ?? errorMessage(error) });
    } finally {
      setLooking(false);
    }
  };

  const blocked =
    preview !== null &&
    (preview.forChildren || preview.alreadyAdded || preview.storeStatus === 'not_found');
  const ready = preview !== null && !blocked;
  const unread = preview?.storeStatus === 'unknown';

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add an app</DialogTitle>
          <DialogDescription>
            Paste the app’s Google Play or App Store link. The Android and iOS versions of an app
            are added separately.
          </DialogDescription>
        </DialogHeader>
        <Form
          form={form}
          warnOnLeave={false}
          onSubmit={async (values) => {
            if (!ready) return;
            try {
              const app = await apiRequest<AppInfo>('/publisher/apps', {
                method: 'POST',
                body: values,
              });
              await client.invalidateQueries({ queryKey: appKeys.all });
              toast.success(`${app.name} added`);
              close(false);
              void navigate(`/publisher/apps/${app.id}`);
            } catch (error) {
              if (
                !applyFieldErrors(error, form.setError, [
                  'store',
                  'name',
                  'primaryCategory',
                  'secondaryCategory',
                  'language',
                  'monthlyVisitors',
                  'description',
                  'forChildren',
                ])
              )
                throw error;
            }
          }}
        >
          <FormField
            control={form.control}
            name="store"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Store link</FormLabel>
                <div className="flex gap-2">
                  <FormControl>
                    <Input
                      {...field}
                      inputMode="url"
                      autoComplete="off"
                      placeholder={STORE_EXAMPLE}
                      onChange={(event) => {
                        field.onChange(event);
                        if (preview) setPreview(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void lookup();
                        }
                      }}
                    />
                  </FormControl>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={looking}
                    onClick={() => void lookup()}
                  >
                    <Search /> {looking ? 'Looking…' : 'Look up'}
                  </Button>
                </div>
                <FormDescription>
                  A Google Play or App Store link, or the package name (com.example.app).
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <div aria-live="polite">{preview ? <StorePreview preview={preview} /> : null}</div>
          {ready ? (
            <>
              {unread ? (
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>App name</FormLabel>
                      <FormControl>
                        <Input {...field} value={field.value ?? ''} />
                      </FormControl>
                      <FormDescription>
                        We could not read the store page, so enter the name as it shows there.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : null}
              <ChildrenQuestion />
              {forChildren ? null : (
                <>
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
                          <FormDescription>
                            {preview.suggestedCategory && field.value === preview.suggestedCategory
                              ? 'Suggested from the store genre. Change it if it does not fit.'
                              : 'What most of the app is about.'}
                          </FormDescription>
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
                          <FormLabel optional>Monthly active users</FormLabel>
                          <FormControl>
                            <Input
                              type="number"
                              min={0}
                              inputMode="numeric"
                              value={field.value ?? ''}
                              onBlur={field.onBlur}
                              onChange={(event) =>
                                field.onChange(
                                  event.target.value === ''
                                    ? undefined
                                    : Number(event.target.value),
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
                        <FormLabel optional>About the app</FormLabel>
                        <FormControl>
                          <Textarea {...field} value={field.value ?? ''} maxLength={1000} />
                        </FormControl>
                        <FormDescription>Helps our team review it faster.</FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </>
              )}
            </>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>
              Cancel
            </Button>
            <SubmitButton pendingLabel="Adding…" disabled={!ready || forChildren === true}>
              Add app
            </SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** What the store says (P5, P6), and why the app cannot be added when it cannot (P8). */
function StorePreview({ preview }: { preview: AppLookupPreview }) {
  const status = STORE_STATUS[preview.storeStatus];
  return (
    <section aria-labelledby="app-preview-heading" className="space-y-3 rounded-control border p-4">
      <h3 id="app-preview-heading" className="sr-only">
        From the store
      </h3>
      <div className="flex items-start gap-3">
        <AppIcon src={preview.iconDataUrl} size={56} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium text-brand-navy">{preview.name ?? 'Name not read'}</p>
          <p className="text-sm text-muted-foreground">
            {preview.developerName ?? 'Developer not read'}
            {preview.storeGenre ? ` · ${genreLabel(preview.storeGenre) ?? ''}` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <PlatformBadge platform={preview.platform} />
            <Badge variant={status.tone}>{status.label}</Badge>
            <a
              href={preview.storeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-blue underline"
            >
              Open the store page <ExternalLink aria-hidden="true" className="size-3" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </div>
        </div>
      </div>
      {preview.forChildren ? (
        <Alert tone="error" title="Apps for children cannot be added">
          The store lists this app for children or families. {CHILDREN_REFUSED}
        </Alert>
      ) : preview.alreadyAdded ? (
        <Alert tone="info" title="You have already added this app">
          Find it in your list of apps.
        </Alert>
      ) : preview.storeStatus === 'not_found' ? (
        <Alert tone="error" title="We could not find this app in the store">
          Check the link. The app must be published and public.
        </Alert>
      ) : preview.developerDomain ? (
        <p className="text-sm">
          You will prove the app is yours with a line in{' '}
          <code className="break-all">https://{preview.developerDomain}/app-ads.txt</code>, on the
          developer website listed in the store.
        </p>
      ) : (
        <Alert tone="warning" title="The store lists no developer website">
          You prove the app is yours with app-ads.txt on that website. You can add the app now, but
          add the website to the store listing before you verify it.
        </Alert>
      )}
    </section>
  );
}

/** "Is this app made for children?" (P8): yes is refused at once, with the reason. */
function ChildrenQuestion() {
  const form = useFormContext<CreateAppRequest>();
  return (
    <FormField
      control={form.control}
      name="forChildren"
      render={({ field, fieldState }) => {
        const refused = field.value === true;
        const error = refused
          ? CHILDREN_REFUSED
          : fieldState.error
            ? field.value === undefined
              ? 'Answer this question'
              : (fieldState.error.message ?? 'Answer this question')
            : null;
        return (
          <div className="space-y-1.5">
            <Label id="app-children-label">Is this app made for children?</Label>
            <RadioGroup
              aria-labelledby="app-children-label"
              aria-describedby={`app-children-hint${error ? ' app-children-error' : ''}`}
              aria-invalid={error ? true : undefined}
              className="flex gap-6 pt-1"
              value={field.value === undefined ? '' : field.value ? 'yes' : 'no'}
              onValueChange={(next) => field.onChange(next === 'yes')}
            >
              {(['no', 'yes'] as const).map((value) => (
                <label key={value} className="flex cursor-pointer items-center gap-2 text-sm">
                  <RadioGroupItem value={value} onBlur={field.onBlur} />
                  {value === 'yes' ? 'Yes' : 'No'}
                </label>
              ))}
            </RadioGroup>
            <p id="app-children-hint" className="text-xs text-muted-foreground">
              Yes if children are its main audience, or it is in a Kids or Family category in the
              store.
            </p>
            {error ? (
              <p
                id="app-children-error"
                role="alert"
                className={
                  refused
                    ? 'text-sm font-medium text-destructive'
                    : 'text-xs font-medium text-destructive'
                }
              >
                {error}
              </p>
            ) : null}
          </div>
        );
      }}
    />
  );
}
