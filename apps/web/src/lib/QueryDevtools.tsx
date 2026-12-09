import { Suspense, lazy } from 'react';

// Devtools only in development; `import.meta.env.DEV` is false in production builds, so the
// import is removed from the bundle.
const Devtools = import.meta.env.DEV
  ? lazy(async () => ({
      default: (await import('@tanstack/react-query-devtools')).ReactQueryDevtools,
    }))
  : null;

/** TanStack Query devtools button (development only). */
export function QueryDevtools() {
  if (!Devtools) return null;
  return (
    <Suspense>
      <Devtools buttonPosition="bottom-left" />
    </Suspense>
  );
}
