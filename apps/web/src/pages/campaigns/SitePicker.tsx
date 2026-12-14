import type { AppPlatform, InventoryChannel } from '@adspherio/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { AppIcon, PlatformBadge } from '@/components/ui/app-icon';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { apiList } from '@/lib/api/client';
import { categoryName, useCategories } from '@/lib/sites';

export interface DirectorySite {
  id: string;
  /** Websites: the site name. Apps: "Name (Android)" or "Name (iOS)" (plan 15 R18). */
  name: string;
  /** Websites: the domain. Apps: the developer domain (may be empty). */
  domain: string;
  kind?: 'web' | 'app';
  /** Apps only, for the platform badge. */
  platform?: AppPlatform | null;
  iconUrl?: string | null;
  primaryCategory: string;
  secondaryCategory: string | null;
  language: string;
  approxDailyImpressions: number | null;
}

const isApp = (site: DirectorySite) => site.kind === 'app';
/** How a chosen site or app is named: the domain, or the app's name with its platform. */
const siteLabel = (site: DirectorySite) => (isApp(site) ? site.name : site.domain);
/** An app's name without "(Android)": the badge next to it says the platform. */
const appTitle = (site: DirectorySite) => site.name.replace(/ \((Android|iOS)\)$/, '');

/**
 * Site directory (CMP-07): approved websites and apps to choose for a campaign. Only the
 * campaign's channels are listed (plan 15 R18); apps have their icon and a platform badge.
 */
export function SitePicker({
  value,
  onChange,
  channels = ['web'],
}: {
  value: string[];
  onChange: (value: string[]) => void;
  /** Websites, apps or both: what the campaign shows on. */
  channels?: readonly InventoryChannel[];
}) {
  const withApps = channels.includes('app');
  const withWeb = channels.includes('web');
  const what = withApps ? (withWeb ? 'websites and apps' : 'apps') : 'websites';
  const channelQuery = [...channels].sort().join(',');
  const categories = useCategories();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [category, setCategory] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(q.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);
  const list = useQuery({
    queryKey: ['advertiser', 'directory', debounced, category, page, channelQuery],
    queryFn: () =>
      apiList<DirectorySite>('/advertiser/directory/sites', {
        query: { q: debounced || undefined, category, page, limit: 10, channels: channelQuery },
      }),
    placeholderData: keepPreviousData,
  });
  const chosen = useQuery({
    queryKey: ['advertiser', 'directory', 'chosen', value.join(',')],
    queryFn: () =>
      apiList<DirectorySite>('/advertiser/directory/sites', {
        query: { ids: value.join(','), limit: 100 },
      }),
    enabled: value.length > 0,
  });
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  const categoryOptions = (categories.data ?? []).map((item) => ({
    value: item.slug,
    label: item.name,
  }));
  const meta = list.data?.meta;
  const unused = (chosen.data?.items ?? []).filter((site) => (isApp(site) ? !withApps : !withWeb));
  return (
    <div className="space-y-3">
      {value.length ? (
        <ul className="flex flex-wrap gap-2" aria-label={`Chosen ${what}`}>
          {(chosen.data?.items ?? []).map((site) => (
            <li
              key={site.id}
              className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2.5 py-1 text-xs"
            >
              {siteLabel(site)}
              {unused.includes(site) ? ' (not used)' : ''}
              <button
                type="button"
                aria-label={`Remove ${siteLabel(site)}`}
                onClick={() => toggle(site.id)}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {unused.length ? (
        <p className="text-xs text-muted-foreground">
          Items marked “not used” are {withApps ? 'websites' : 'apps'}, which this campaign does not
          show on now. Remove them, or change where ads show above.
        </p>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-[1fr_220px]">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder={`Search ${what}`}
            className="pl-9"
            aria-label={`Search ${what}`}
          />
        </div>
        <Combobox
          options={categoryOptions}
          value={category}
          onChange={(next) => {
            setCategory(next);
            setPage(1);
          }}
          placeholder="All categories"
        />
      </div>
      <ul className="divide-y rounded-control border">
        {(list.data?.items ?? []).map((site) => (
          <li key={site.id}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-accent">
              <Checkbox checked={value.includes(site.id)} onCheckedChange={() => toggle(site.id)} />
              {isApp(site) ? <AppIcon src={site.iconUrl} size={28} /> : null}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {isApp(site) && site.platform ? (
                    <>
                      {appTitle(site)} <PlatformBadge platform={site.platform} />
                    </>
                  ) : (
                    siteLabel(site)
                  )}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {isApp(site) ? 'App' : site.name} ·{' '}
                  {categoryName(categories.data, site.primaryCategory)} ·{' '}
                  {site.approxDailyImpressions === null
                    ? 'Not enough traffic data yet'
                    : `~${site.approxDailyImpressions.toLocaleString('en-IN')} impressions a day`}
                </span>
              </span>
            </label>
          </li>
        ))}
        {list.data && list.data.items.length === 0 ? (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">No {what} found.</li>
        ) : null}
      </ul>
      {meta && meta.totalPages > 1 ? (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {meta.page} of {meta.totalPages}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page >= meta.totalPages}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
