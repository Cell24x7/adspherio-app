import { useQuery } from '@tanstack/react-query';
import { Activity, CircleCheck, CircleX } from 'lucide-react';

import { VERSION } from '@adspherio/shared';
import { formatINR, paise } from '@adspherio/shared/money';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { webEnv } from '@/config/env';
import { BRAND_LOGO_URL } from '@/lib/brand';

async function fetchHealth(): Promise<unknown> {
  const res = await fetch(`${webEnv.VITE_API_URL}/health`);
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json() as Promise<unknown>;
}

/** Temporary home page until the auth layouts (UI-03). Shows that web, shared and API work. */
export function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth });

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 p-6">
      <img src={BRAND_LOGO_URL} alt="Adspherio" className="h-10 w-fit" />
      <div className="space-y-2">
        <h1 className="text-3xl">Adspherio web is running</h1>
        <p className="text-muted-foreground">
          Ad platform for advertisers and publishers. Panels arrive with the login milestone.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>System check</CardTitle>
          <CardDescription>Shared package v{VERSION} and the API health endpoint.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">Money formatting</span>
            <strong data-testid="money" className="text-lg text-brand-navy">
              {formatINR(paise(118_000))}
            </strong>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-muted-foreground">API health</span>
            {health.isPending ? (
              <Badge variant="outline">
                <Activity /> checking…
              </Badge>
            ) : health.isSuccess ? (
              <Badge variant="success">
                <CircleCheck /> up
              </Badge>
            ) : (
              <Badge variant="error">
                <CircleX /> down
              </Badge>
            )}
          </div>
          <pre
            data-testid="health"
            className="overflow-x-auto rounded-control bg-muted p-3 text-xs text-muted-foreground"
          >
            {health.isPending
              ? 'loading…'
              : health.isSuccess
                ? JSON.stringify(health.data)
                : `error: ${health.error.message}`}
          </pre>
        </CardContent>
      </Card>
    </main>
  );
}
