import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useEffect } from 'react';
import { useParams } from 'react-router';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, PageSpinner } from '@/components/ui/feedback';
import { PageHeader } from '@/layouts/PanelLayout';
import { apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';

/**
 * A big report export made in the background (RPT-06). The "export ready" notification links
 * here; the API gives a fresh 5-minute link to the user's own file.
 */
export function DownloadPage() {
  const { exportId = '' } = useParams();
  const link = useQuery({
    queryKey: ['reports', 'export', exportId],
    queryFn: () => apiRequest<{ url: string }>(`/reports/exports/${encodeURIComponent(exportId)}`),
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (link.data?.url) window.location.assign(link.data.url);
  }, [link.data?.url]);

  return (
    <>
      <PageHeader title="Download your report" />
      {link.isPending ? <PageSpinner /> : null}
      {link.isError ? <Alert tone="error">{errorMessage(link.error)}</Alert> : null}
      {link.data ? (
        <Card>
          <CardContent className="space-y-3 pt-6 text-sm">
            <p>Your download should start now. If it does not, use the button.</p>
            <Button asChild>
              <a href={link.data.url}>
                <Download /> Download
              </a>
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
