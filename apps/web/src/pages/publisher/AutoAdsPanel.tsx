import type { AutoAdsInfo, SiteInfo } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CodeBlock } from '@/components/ui/code-block';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { autoAdsKeys } from '@/lib/autoAds';
import { AutoAdsTable } from '@/pages/admin/AutoAdsCard';

/**
 * Auto ads for the publisher (plan 19): one line in <head>, added once. The script places the ad
 * spaces itself; Adspherio decides where, so there is nothing to create or paste per space.
 */
export function AutoAdsPanel({ site }: { site: SiteInfo }) {
  const info = useQuery({
    queryKey: autoAdsKeys.publisher(site.id),
    queryFn: () => apiRequest<AutoAdsInfo>(`/publisher/sites/${site.id}/auto-ads`),
  });
  const verified = site.status === 'pending_approval' || site.status === 'approved';
  const testUrl = `https://${site.domain}/?adspherio_test=1`;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Add this one line to your website, once</CardTitle>
          <CardDescription>
            Paste it inside the &lt;head&gt; of every page (in most site builders: the header code
            or theme settings). That is all: ads are placed for you, and new ad spaces need no new
            code.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {info.error ? (
            <Alert tone="error">{errorMessage(info.error)}</Alert>
          ) : !info.data ? (
            <Skeleton className="h-20 w-full" />
          ) : info.data.siteScript ? (
            <CodeBlock
              code={info.data.siteScript}
              label="Site script"
              copyLabel="Copy site script"
            />
          ) : null}
          <p className="text-sm text-muted-foreground">
            {site.status === 'approved'
              ? 'Your website is approved: real ads show in the spaces below.'
              : verified
                ? 'Until your website is approved, only test ads show. Open your website with the test link to see them.'
                : 'Verify your website first (Verification tab). The ad spaces start after that.'}
          </p>
          <Button variant="outline" size="sm" asChild>
            <a href={testUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink /> Open with test ads
            </a>
          </Button>
        </CardContent>
      </Card>
      {verified && info.data ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Ad spaces on your website
              <Badge variant={info.data.enabled ? 'success' : 'outline'}>
                {info.data.enabled ? 'On' : 'Off'}
              </Badge>
            </CardTitle>
            <CardDescription>
              Placed automatically by the site script. Adspherio sets and improves them; to ask for
              a change, contact support. A page can turn them off with &lt;meta
              name=&quot;adspherio-auto&quot; content=&quot;off&quot;&gt;.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AutoAdsTable slots={info.data.slots} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
