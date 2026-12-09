/**
 * Who uploaded which file (AUTH-05 for FND-07). Presign records the owner of the temporary key;
 * only that user can confirm it, and the final key stays linked to them for a week, so a module
 * (creatives, KYC) can refuse a key that someone else uploaded.
 */
import { getRedis } from '@/lib/redis';

const TMP_TTL_SECONDS = 60 * 60;
const FINAL_TTL_SECONDS = 7 * 24 * 60 * 60;
const redisKey = (storageKey: string) => `upload:owner:${storageKey}`;

export async function rememberUploadOwner(
  storageKey: string,
  userId: string,
  final = false,
): Promise<void> {
  await getRedis().set(
    redisKey(storageKey),
    userId,
    'EX',
    final ? FINAL_TTL_SECONDS : TMP_TTL_SECONDS,
  );
}

export async function uploadOwner(storageKey: string): Promise<string | null> {
  return getRedis().get(redisKey(storageKey));
}

export async function forgetUploadOwner(storageKey: string): Promise<void> {
  await getRedis().del(redisKey(storageKey));
}

/** For modules that save an uploaded key: true only if this user confirmed that upload. */
export async function wasUploadedBy(finalKey: string, userId: string): Promise<boolean> {
  return (await uploadOwner(finalKey)) === userId;
}
