import { UPLOAD_PURPOSES, type UploadPurpose } from '@adspherio/shared';

import { badRequest, notFound } from '@/lib/errors';
import {
  PRESIGN_EXPIRES_IN,
  deleteObject,
  headObject,
  moveObject,
  presignUpload,
  publicUrl,
  readObjectStart,
} from '@/lib/storage';

import {
  buildFinalKey,
  buildTmpKey,
  checkFile,
  extensionFor,
  normaliseMime,
  parseTmpKey,
  sniffMime,
  SNIFF_BYTES,
} from './uploads.rules';
import { forgetUploadOwner, rememberUploadOwner, uploadOwner } from './uploads.owners';

export interface PresignInput {
  purpose: UploadPurpose;
  fileName: string;
  contentType: string;
  size: number;
}

export interface PresignResult {
  uploadUrl: string;
  key: string;
  headers: { 'Content-Type': string };
  expiresAt: string;
}

/** Step 1: checks the declared file and returns a presigned PUT URL for `tmp/`. */
export async function presign(
  input: PresignInput,
  ownerId: string,
  now = new Date(),
): Promise<PresignResult> {
  const errors = checkFile(input.purpose, input.contentType, input.size);
  if (errors.length > 0) throw badRequest('This file cannot be uploaded', errors);

  const mime = normaliseMime(input.contentType);
  const key = buildTmpKey(input.purpose, mime);
  const uploadUrl = await presignUpload({
    bucket: UPLOAD_PURPOSES[input.purpose].bucket,
    key,
    contentType: mime,
  });
  await rememberUploadOwner(key, ownerId);
  return {
    uploadUrl,
    key,
    headers: { 'Content-Type': mime },
    expiresAt: new Date(now.getTime() + PRESIGN_EXPIRES_IN * 1000).toISOString(),
  };
}

export type ConfirmResult = { key: string; url: string } | { key: string };

/**
 * Step 3 (after the browser PUT): checks the REAL stored size and type (the browser could have
 * lied), then moves the file to its final path. A file that breaks the rules is deleted.
 */
export async function confirm(
  tmpKey: string,
  ownerId: string,
  now = new Date(),
): Promise<ConfirmResult> {
  const parsed = parseTmpKey(tmpKey);
  if (!parsed)
    throw badRequest('Invalid upload key', [{ path: 'key', message: 'Invalid upload key' }]);
  // Someone else's upload (or an expired one) is reported as not found.
  if ((await uploadOwner(tmpKey)) !== ownerId)
    throw notFound('Uploaded file not found. Upload it again.');

  const { bucket } = UPLOAD_PURPOSES[parsed.purpose];
  const info = await headObject(bucket, tmpKey);
  if (!info) throw notFound('Uploaded file not found. Upload it again.');

  const mime = normaliseMime(info.contentType);
  const errors = checkFile(parsed.purpose, mime, info.size);
  if (errors.length === 0 && extensionFor(mime) !== parsed.ext) {
    errors.push({ path: 'contentType', message: 'File type does not match the upload' });
  }
  if (
    errors.length === 0 &&
    sniffMime(await readObjectStart(bucket, tmpKey, SNIFF_BYTES)) !== mime
  ) {
    errors.push({
      path: 'contentType',
      message: `File content is not a real ${mime} file (was it renamed?)`,
    });
  }
  if (errors.length > 0) {
    await deleteObject(bucket, tmpKey);
    throw badRequest('This file cannot be used', errors);
  }

  const finalKey = buildFinalKey(parsed, now);
  await moveObject(bucket, tmpKey, finalKey);
  await rememberUploadOwner(finalKey, ownerId, true);
  await forgetUploadOwner(tmpKey);
  return bucket === 'public' ? { key: finalKey, url: publicUrl(finalKey) } : { key: finalKey };
}
