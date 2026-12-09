/**
 * S3-compatible file storage: RustFS locally, Cloudflare R2 in staging and production.
 * Only the S3 protocol is used, so switching providers needs env changes only.
 */
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { env } from '@/config/env';

export type BucketKind = 'public' | 'private';

/** Presigned URLs live 5 minutes. */
export const PRESIGN_EXPIRES_IN = 300;

let client: S3Client | undefined;

/** The shared S3 client (created on first use). */
export function getS3(): S3Client {
  client ??= new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE, // on for RustFS / MinIO
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    // Newer SDKs add CRC32 checksums to every PUT by default. A browser uploading to a presigned
    // URL cannot send them, and R2 does not need them, so only send checksums when required.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return client;
}

/** Real bucket name for a bucket kind. */
export function bucketName(bucket: BucketKind): string {
  return bucket === 'public' ? env.S3_BUCKET_PUBLIC : env.S3_BUCKET_PRIVATE;
}

/**
 * Presigned **PUT** URL (Cloudflare R2 does not support presigned POST).
 * Content-Type is part of the signature, so the browser must send exactly that type.
 */
export async function presignUpload({
  bucket,
  key,
  contentType,
  expiresIn = PRESIGN_EXPIRES_IN,
}: {
  bucket: BucketKind;
  key: string;
  contentType: string;
  expiresIn?: number;
}): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: bucketName(bucket),
    Key: key,
    ContentType: contentType,
  });
  return getSignedUrl(getS3(), command, {
    expiresIn,
    signableHeaders: new Set(['content-type']),
  });
}

export interface ObjectInfo {
  size: number;
  contentType: string | undefined;
  lastModified?: Date | undefined;
}

const isNotFound = (error: unknown) =>
  error instanceof S3ServiceException &&
  (error.name === 'NotFound' ||
    error.name === 'NoSuchKey' ||
    error.$metadata.httpStatusCode === 404);

/** Real size and content type of a stored file, or `null` when it does not exist. */
export async function headObject(bucket: BucketKind, key: string): Promise<ObjectInfo | null> {
  try {
    const result = await getS3().send(
      new HeadObjectCommand({ Bucket: bucketName(bucket), Key: key }),
    );
    return {
      size: result.ContentLength ?? 0,
      contentType: result.ContentType,
      lastModified: result.LastModified,
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** First `length` bytes of a stored file (an HTTP range read), e.g. to check its magic bytes. */
export async function readObjectStart(
  bucket: BucketKind,
  key: string,
  length = 16,
): Promise<Uint8Array> {
  const result = await getS3().send(
    new GetObjectCommand({
      Bucket: bucketName(bucket),
      Key: key,
      Range: `bytes=0-${(length - 1).toString()}`,
    }),
  );
  return result.Body ? await result.Body.transformToByteArray() : new Uint8Array();
}

/** Moves a file inside a bucket: copy, then delete the original. */
export async function moveObject(
  bucket: BucketKind,
  fromKey: string,
  toKey: string,
): Promise<void> {
  const name = bucketName(bucket);
  await getS3().send(
    new CopyObjectCommand({ Bucket: name, Key: toKey, CopySource: `${name}/${fromKey}` }),
  );
  await deleteObject(bucket, fromKey);
}

/** Deletes a file. Deleting a missing file is not an error. */
export async function deleteObject(bucket: BucketKind, key: string): Promise<void> {
  await getS3().send(new DeleteObjectCommand({ Bucket: bucketName(bucket), Key: key }));
}

/** Public (CDN) URL of a file in the public bucket. */
export function publicUrl(key: string): string {
  return `${env.PUBLIC_ASSETS_URL}/${key}`;
}

/**
 * Short-lived download link, for private files such as KYC documents and invoices.
 * `downloadName` makes the browser save the file under that name.
 */
export async function signedDownloadUrl(
  bucket: BucketKind,
  key: string,
  expiresIn = PRESIGN_EXPIRES_IN,
  downloadName?: string,
): Promise<string> {
  return getSignedUrl(
    getS3(),
    new GetObjectCommand({
      Bucket: bucketName(bucket),
      Key: key,
      ...(downloadName
        ? {
            ResponseContentDisposition: `attachment; filename="${downloadName.replace(/[^\w.-]/g, '_')}"`,
          }
        : {}),
    }),
    { expiresIn },
  );
}

/** Writes a file made by the server (for example an invoice PDF). */
export async function putObject(
  bucket: BucketKind,
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await getS3().send(
    new PutObjectCommand({
      Bucket: bucketName(bucket),
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

/** Reads a whole file (small files only: email attachments). */
export async function getObjectBuffer(bucket: BucketKind, key: string): Promise<Buffer> {
  const result = await getS3().send(new GetObjectCommand({ Bucket: bucketName(bucket), Key: key }));
  if (!result.Body) throw new Error(`empty object ${key}`);
  return Buffer.from(await result.Body.transformToByteArray());
}

/** Closes the S3 client's sockets. */
export function closeStorage(): void {
  client?.destroy();
  client = undefined;
}
