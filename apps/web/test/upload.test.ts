import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { tokenStore } from '@/lib/api/client';
import { UploadError, confirm, presign } from '@/lib/upload';

const file = new File(['x'], 'a.png', { type: 'image/png' });

beforeEach(() =>
  tokenStore.set({
    accessToken: 'test-token',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  }),
);
afterEach(() => {
  vi.unstubAllGlobals();
  tokenStore.clear();
});

describe('upload client', () => {
  it('sends the file metadata to presign with the access token', async () => {
    const data = {
      uploadUrl: 'u',
      key: 'k',
      headers: { 'Content-Type': 'image/png' },
      expiresAt: 'e',
    };
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ success: true, data })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(presign(file, 'dev_test')).resolves.toEqual(data);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/uploads/presign');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body as string)).toEqual({
      purpose: 'dev_test',
      fileName: 'a.png',
      contentType: 'image/png',
      size: 1,
    });
  });

  it('turns API errors into readable messages', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        Response.json(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'This file cannot be uploaded',
              details: [{ path: 'contentType', message: 'File type text/plain is not allowed.' }],
            },
          },
          { status: 400 },
        ),
      ),
    );
    await expect(confirm('k')).rejects.toThrow(
      new UploadError('This file cannot be uploaded: File type text/plain is not allowed.'),
    );
  });

  it('explains when the API cannot be reached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(confirm('k')).rejects.toThrow(/No connection/);
  });
});
