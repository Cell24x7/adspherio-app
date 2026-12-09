import type { UploadPurpose } from '@adspherio/shared';
import { useState } from 'react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FileUpload, type UploadedFile } from '@/components/ui/file-upload';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const PURPOSES: UploadPurpose[] = ['dev_test', 'creative_image', 'creative_video', 'kyc_document'];

/**
 * Dev-only page at /dev/upload: presign → PUT with progress → confirm → show the file.
 * Log in first; each purpose needs the right role (creatives: advertiser, KYC: publisher).
 */
export function UploadTest() {
  const [purpose, setPurpose] = useState<UploadPurpose>('dev_test');
  const [result, setResult] = useState<UploadedFile | null>(null);
  return (
    <main className="mx-auto max-w-xl p-6">
      <Card>
        <CardHeader>
          <CardTitle>Upload test</CardTitle>
          <CardDescription>Direct-to-storage upload. You must be logged in.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="purpose">Purpose</Label>
            <Select value={purpose} onValueChange={(value) => setPurpose(value as UploadPurpose)}>
              <SelectTrigger id="purpose">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PURPOSES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <FileUpload
            key={purpose}
            purpose={purpose}
            onUploaded={setResult}
            onCleared={() => setResult(null)}
          />
          {result ? (
            <pre
              data-testid="upload-result"
              className="overflow-x-auto rounded-control bg-muted p-3 text-xs"
            >
              {JSON.stringify(result, null, 2)}
            </pre>
          ) : null}
          {result?.url && result.mime.startsWith('image/') ? (
            <img src={result.url} alt="Uploaded" className="max-w-full rounded-control border" />
          ) : null}
        </CardContent>
      </Card>
    </main>
  );
}
