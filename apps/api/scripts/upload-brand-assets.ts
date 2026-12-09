/**
 * Uploads the email logo to the public bucket of the environment in .env (staging/production use
 * this once; locally `pnpm infra:up` already uploads it):
 *   pnpm --filter @adspherio/api brand:upload
 */
import { readFile } from 'node:fs/promises';

import { PutObjectCommand } from '@aws-sdk/client-s3';

import { EMAIL_LOGO_KEY } from '@/emails/brand';
import { logger } from '@/lib/logger';
import { bucketName, getS3, publicUrl } from '@/lib/storage';

const file = new URL('../../../assets/brand/adspherio-logo-email@2x.png', import.meta.url);

await getS3().send(
  new PutObjectCommand({
    Bucket: bucketName('public'),
    Key: EMAIL_LOGO_KEY,
    Body: await readFile(file),
    ContentType: 'image/png',
    CacheControl: 'public, max-age=31536000',
  }),
);
logger.info({ url: publicUrl(EMAIL_LOGO_KEY) }, 'email logo uploaded');
