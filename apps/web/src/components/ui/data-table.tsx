import type { PageMeta } from '@adspherio/shared';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Inbox,
  MoreHorizontal,
  Search,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { Button } from './button';
import { EmptyState, Skeleton } from './feedback';
import { Input } from './input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './menu';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Server sort field; makes the header clickable. */
  sortKey?: string;
  align?: 'left' | 'right' | 'center';
  className?: string;
}

export interface RowAction<T> {
  label: string;
  onSelect: (row: T) => void;
  destructive?: boolean;
  hidden?: (row: T) => boolean;
}

export interface DataTableProps<T> {
  columns: readonly Column<T>[];
  rows: readonly T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  meta?: PageMeta | undefined;
  /** `-createdAt` style sort string (server side). */
  sort?: string | undefined;
  onSortChange?: (sort: string | undefined) => void;
  onPageChange?: (page: number) => void;
  search?: string | undefined;
  onSearchChange?: (search: string) => void;
  searchPlaceholder?: string;
  /** Filter controls shown next to the search box. */
  filters?: ReactNode;
  /** Buttons on the right of the toolbar (for example "Export CSV"). */
  toolbarActions?: ReactNode;
  rowActions?: readonly RowAction<T>[];
  onRowClick?: (row: T) => void;
  empty?: { title: string; description?: ReactNode; action?: ReactNode };
}

/** Waits until typing stops, so a search does not hit the API on every key. */
function useDebounced(value: string, delay = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const [text, setText] = useState(value);
  const debounced = useDebounced(text);
  useEffect(() => {
    if (debounced !== value) onChange(debounced);
  }, [debounced, value, onChange]);
  return (
    <div className="relative w-full sm:w-72">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="pl-9"
      />
    </div>
  );
}

/**
 * Server-side table (UI-04): the parent fetches one page with the current sort, search and
 * filters; this component renders it with loading skeletons, an empty state, row actions and
 * pagination.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading,
  meta,
  sort,
  onSortChange,
  onPageChange,
  search,
  onSearchChange,
  searchPlaceholder = 'Search…',
  filters,
  toolbarActions,
  rowActions,
  onRowClick,
  empty = { title: 'Nothing here yet' },
}: DataTableProps<T>) {
  const sortField = sort?.replace(/^-/, '');
  const descending = sort?.startsWith('-') ?? false;
  const toggleSort = (key: string) => {
    if (!onSortChange) return;
    if (sortField !== key) onSortChange(`-${key}`);
    else if (descending) onSortChange(key);
    else onSortChange(undefined);
  };
  const allColumns = rowActions?.length ? columns.length + 1 : columns.length;
  const showToolbar = Boolean(onSearchChange || filters || toolbarActions);

  return (
    <div className="space-y-3">
      {showToolbar ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
            {onSearchChange ? (
              <SearchBox
                value={search ?? ''}
                onChange={onSearchChange}
                placeholder={searchPlaceholder}
              />
            ) : null}
            {filters}
          </div>
          {toolbarActions ? <div className="flex gap-2">{toolbarActions}</div> : null}
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-card border bg-card shadow-card">
        <table className="w-full text-sm">
          <thead className="border-b bg-page text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    'px-4 py-3 whitespace-nowrap',
                    column.align === 'right' && 'text-right',
                    column.align === 'center' && 'text-center',
                    column.className,
                  )}
                >
                  {column.sortKey && onSortChange ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 uppercase hover:text-foreground"
                      onClick={() => toggleSort(column.sortKey!)}
                    >
                      {column.header}
                      {sortField === column.sortKey ? (
                        descending ? (
                          <ArrowDown className="size-3.5" />
                        ) : (
                          <ArrowUp className="size-3.5" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3.5 opacity-40" />
                      )}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              ))}
              {rowActions?.length ? (
                <th className="w-12 px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {loading && !rows?.length
              ? Array.from({ length: 5 }, (_, index) => (
                  <tr key={index} className="border-b last:border-0">
                    {Array.from({ length: allColumns }, (__, cell) => (
                      <td key={cell} className="px-4 py-3">
                        <Skeleton className="h-4 w-full max-w-40" />
                      </td>
                    ))}
                  </tr>
                ))
              : null}
            {!loading && !rows?.length ? (
              <tr>
                <td colSpan={allColumns}>
                  <EmptyState
                    icon={Inbox}
                    title={empty.title}
                    description={empty.description}
                    action={empty.action}
                  />
                </td>
              </tr>
            ) : null}
            {rows?.map((row) => (
              <tr
                key={rowKey(row)}
                className={cn(
                  'border-b transition-colors last:border-0 hover:bg-brand-light-blue/50',
                  onRowClick && 'cursor-pointer',
                  loading && 'opacity-60',
                )}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={cn(
                      'px-4 py-3 align-middle',
                      column.align === 'right' && 'text-right',
                      column.align === 'center' && 'text-center',
                      column.className,
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
                {rowActions?.length ? (
                  <td className="px-4 py-2 text-right" onClick={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label="Row actions"
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        {rowActions
                          .filter((action) => !action.hidden?.(row))
                          .map((action) => (
                            <DropdownMenuItem
                              key={action.label}
                              destructive={action.destructive}
                              onSelect={() => action.onSelect(row)}
                            >
                              {action.label}
                            </DropdownMenuItem>
                          ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {meta && meta.totalPages > 1 ? (
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {(meta.page - 1) * meta.limit + 1}–{Math.min(meta.page * meta.limit, meta.total)} of{' '}
            {meta.total.toLocaleString('en-IN')}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={meta.page <= 1 || loading}
              onClick={() => onPageChange?.(meta.page - 1)}
            >
              <ChevronLeft /> Previous
            </Button>
            <span>
              Page {meta.page} of {meta.totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={meta.page >= meta.totalPages || loading}
              onClick={() => onPageChange?.(meta.page + 1)}
            >
              Next <ChevronRight />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
