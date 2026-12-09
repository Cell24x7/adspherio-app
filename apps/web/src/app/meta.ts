import { useEffect } from 'react';
import { useMatches } from 'react-router';

/** Route `handle`: the page title (also the breadcrumb label). */
export interface RouteHandle {
  title?: string;
  /** Breadcrumb label when it differs from the title. */
  crumb?: string;
}

/** Sets `document.title` from the deepest route with a title (UI-06): "Users · Adspherio". */
export function useDocumentTitle(): void {
  const matches = useMatches();
  const title = [...matches]
    .reverse()
    .map((match) => (match.handle as RouteHandle | undefined)?.title)
    .find(Boolean);
  useEffect(() => {
    document.title = title ? `${title} · Adspherio` : 'Adspherio';
  }, [title]);
}

/** Breadcrumbs from the route matches that have a title. */
export function useBreadcrumbs(): { label: string; path: string }[] {
  return useMatches()
    .filter((match) => (match.handle as RouteHandle | undefined)?.title)
    .map((match) => {
      const handle = match.handle as RouteHandle;
      return { label: handle.crumb ?? handle.title ?? '', path: match.pathname };
    });
}
