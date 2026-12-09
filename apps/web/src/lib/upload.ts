/**
 * Direct-to-storage uploads (FND-07): presign → PUT with progress → confirm. Presign and confirm go
 * through the API client (logged in); the PUT goes straight to storage with XHR for progress.
 */
import type { UploadPurpose } from '@adspherio/shared';

import { ApiError, apiRequest } from '@/lib/api/client';

export interface PresignResponse {
  uploadUrl: string;
  key: string;
  headers: { 'Content-Type': string };
  expiresAt: string;
}

export interface ConfirmResponse {
  key: string;
  url?: string;
}

/** An API or storage error with a message a person can read (field details included). */
export class UploadError extends Error {}

function readable(error: unknown): UploadError {
  if (error instanceof ApiError) {
    const details = error.details.map((detail) => detail.message).join(' ');
    return new UploadError(details ? `${error.message}: ${details}` : error.message);
  }
  return new UploadError(error instanceof Error ? error.message : 'Upload failed');
}

export async function presign(file: File, purpose: UploadPurpose): Promise<PresignResponse> {
  try {
    return await apiRequest<PresignResponse>('/uploads/presign', {
      method: 'POST',
      body: { purpose, fileName: file.name, contentType: file.type, size: file.size },
    });
  } catch (error) {
    throw readable(error);
  }
}

export async function confirm(key: string): Promise<ConfirmResponse> {
  try {
    return await apiRequest<ConfirmResponse>('/uploads/confirm', { method: 'POST', body: { key } });
  } catch (error) {
    throw readable(error);
  }
}

/** PUTs the file straight to storage. XHR (not fetch) because it reports upload progress. */
export function putWithProgress(
  { uploadUrl, headers }: PresignResponse,
  file: File,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', headers['Content-Type']);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new UploadError(`Storage rejected the upload (HTTP ${xhr.status})`));
    };
    xhr.onerror = () =>
      reject(new UploadError('Upload failed. Check your connection and try again'));
    xhr.onabort = () => reject(new UploadError('Upload cancelled'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/** The whole flow for one file. */
export async function uploadFile(
  file: File,
  purpose: UploadPurpose,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
): Promise<ConfirmResponse> {
  const presigned = await presign(file, purpose);
  await putWithProgress(presigned, file, onProgress, signal);
  return confirm(presigned.key);
}
