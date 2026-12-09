/**
 * Publisher KYC and payout method (PAY-02, PAY-03; plan 10 P4). PAN, bank account and UPI are
 * encrypted (only the last characters are readable); documents live in the private bucket and
 * are opened with 5-minute links, each view audit logged. Approved KYC is needed for payouts.
 */
import {
  KycStatus,
  type AdminKycItem,
  type IfscInfo,
  type KycInfo,
  type kycSubmitSchema,
  UPLOAD_PURPOSES,
} from '@adspherio/shared';
import { Types, trusted } from 'mongoose';
import type { z } from 'zod';

import { badRequest, conflict, notFound, serviceUnavailable } from '@/lib/errors';
import { blindIndex, decryptField, encryptField, lastChars } from '@/lib/crypto';
import type { RequestContext } from '@/lib/requestContext';
import { reencodeImage } from '@/lib/images';
import { getObjectBuffer, putObject, signedDownloadUrl } from '@/lib/storage';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { audit } from '@/modules/audit/audit.service';
import { notify, notifyAdmins } from '@/modules/notifications/notification.service';
import { wasUploadedBy } from '@/modules/uploads/uploads.owners';
import { sniffMime } from '@/modules/uploads/uploads.rules';
import { UserModel } from '@/modules/users/user.model';

import { KycModel, type Kyc } from './kyc.model';

type SubmitInput = z.output<typeof kycSubmitSchema>;
const oid = (id: string | Types.ObjectId) => new Types.ObjectId(id.toString());
const KYC_TYPES: readonly string[] = UPLOAD_PURPOSES.kyc_document.allowedMimeTypes;

/** `ravi.k@okicici` → `ra****@okicici`. */
export function maskUpi(upi: string): string {
  const [name = '', handle = ''] = upi.split('@');
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(2, name.length - 2))}@${handle}`;
}

export function toKycInfo(kyc: Kyc | null): KycInfo {
  if (!kyc)
    return {
      status: KycStatus.NotSubmitted,
      pan: null,
      gstin: null,
      bank: null,
      upi: null,
      preferredMethod: null,
      documents: [],
      submittedAt: null,
      reviewedAt: null,
      rejectionNote: null,
    };
  return {
    status: kyc.status,
    pan: kyc.pan ? { last4: kyc.pan.last4, name: kyc.pan.name } : null,
    gstin: kyc.gstin ?? null,
    bank: kyc.bank
      ? {
          accountLast4: kyc.bank.accountLast4,
          ifsc: kyc.bank.ifsc,
          holderName: kyc.bank.holderName,
          bankName: kyc.bank.bankName ?? null,
        }
      : null,
    upi: kyc.upi ? { masked: kyc.upi.masked } : null,
    preferredMethod: kyc.preferredMethod ?? null,
    documents: kyc.documents.map((doc) => ({
      type: doc.type,
      uploadedAt: doc.uploadedAt.toISOString(),
    })),
    submittedAt: kyc.submittedAt?.toISOString() ?? null,
    reviewedAt: kyc.reviewedAt?.toISOString() ?? null,
    rejectionNote: kyc.rejectionNote ?? null,
  };
}

export async function getKyc(userId: string): Promise<KycInfo> {
  return toKycInfo(await KycModel.findOne({ userId: oid(userId) }).lean<Kyc>());
}

// --- IFSC lookup (free Razorpay API) ---

const ifscCache = new Map<string, IfscInfo>();

export async function lookupIfsc(ifsc: string, fetchImpl: typeof fetch = fetch): Promise<IfscInfo> {
  const code = ifsc.trim().toUpperCase();
  const cached = ifscCache.get(code);
  if (cached) return cached;
  let res: Response;
  try {
    res = await fetchImpl(`https://ifsc.razorpay.com/${encodeURIComponent(code)}`, {
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw serviceUnavailable('The IFSC lookup is not reachable. You can still continue');
  }
  if (res.status === 404) throw notFound('No bank branch has this IFSC');
  if (!res.ok) throw serviceUnavailable('The IFSC lookup is not reachable. You can still continue');
  const body = (await res.json()) as { BANK?: string; BRANCH?: string; CITY?: string };
  const info = {
    ifsc: code,
    bank: body.BANK ?? '',
    branch: body.BRANCH ?? '',
    city: body.CITY ?? null,
  };
  if (ifscCache.size > 5_000) ifscCache.clear();
  ifscCache.set(code, info);
  return info;
}

/** PAY-02: the publisher sends (or changes) KYC. Any change goes back to review. */
export async function submitKyc(
  userId: string,
  input: SubmitInput,
  ctx: RequestContext,
): Promise<KycInfo> {
  const id = oid(userId);
  const existing = await KycModel.findOne({ userId: id }).lean<Kyc>();
  interface StoredDoc {
    type: 'pan_card' | 'cancelled_cheque' | 'gst_certificate' | 'other';
    file: { bucket: 'public' | 'private'; key: string; mime: string; bytes: number };
    uploadedAt: Date;
  }
  const documents: StoredDoc[] = (existing?.documents ?? []).map((doc) => ({
    type: doc.type,
    file: {
      bucket: doc.file.bucket,
      key: doc.file.key,
      mime: doc.file.mime,
      bytes: doc.file.bytes,
    },
    uploadedAt: doc.uploadedAt,
  }));
  for (const [index, doc] of input.documents.entries()) {
    const path = `documents.${String(index)}.fileKey`;
    if (
      !doc.fileKey.startsWith('kyc/') ||
      doc.fileKey.includes('..') ||
      !(await wasUploadedBy(doc.fileKey, userId))
    )
      throw badRequest('Upload the file again', [
        { path, message: 'This file was not uploaded from your account' },
      ]);
    const buffer = await getObjectBuffer('private', doc.fileKey).catch(() => null);
    if (!buffer)
      throw badRequest('Upload the file again', [
        { path, message: 'The uploaded file is missing' },
      ]);
    // SEC-07: the file must really be a PDF, JPG or PNG; photos are re-encoded without metadata.
    const mime = sniffMime(buffer.subarray(0, 16));
    if (!mime || !KYC_TYPES.includes(mime))
      throw badRequest('Use a PDF, JPG or PNG file', [
        { path, message: 'This file type is not accepted' },
      ]);
    let bytes = buffer.length;
    if (mime !== 'application/pdf') {
      const clean = await reencodeImage(buffer, mime, { orient: true }).catch(() => null);
      if (!clean)
        throw badRequest('Upload the file again', [
          { path, message: 'The image could not be read' },
        ]);
      await putObject('private', doc.fileKey, clean, mime);
      bytes = clean.length;
    }
    // One document per type: a new upload replaces the old one.
    const at = documents.findIndex((item) => item.type === doc.type);
    const stored: StoredDoc = {
      type: doc.type,
      file: {
        bucket: 'private',
        key: doc.fileKey,
        mime,
        bytes,
      },
      uploadedAt: new Date(),
    };
    if (at >= 0) documents[at] = stored;
    else documents.push(stored);
  }
  const types = new Set(documents.map((doc) => doc.type));
  if (!types.has('pan_card'))
    throw badRequest('Upload your PAN card', [
      { path: 'documents', message: 'The PAN card is needed' },
    ]);
  if (input.bank && !types.has('cancelled_cheque'))
    throw badRequest('Upload a cancelled cheque or bank statement', [
      { path: 'documents', message: 'Proof of the bank account is needed' },
    ]);

  const panHash = blindIndex('pan', input.panNumber);
  let bankName = existing?.bank?.ifsc === input.bank?.ifsc ? existing?.bank?.bankName : undefined;
  if (input.bank && !bankName)
    bankName = (await lookupIfsc(input.bank.ifsc).catch(() => null))?.bank;
  const now = new Date();
  await KycModel.updateOne(
    { userId: id },
    {
      $set: {
        status: KycStatus.PendingReview,
        pan: {
          numberEnc: encryptField(input.panNumber),
          last4: lastChars(input.panNumber),
          hash: panHash,
          name: input.panName,
        },
        preferredMethod: input.preferredMethod,
        documents,
        submittedAt: now,
        ...(input.gstin ? { gstin: input.gstin } : {}),
        ...(input.bank
          ? {
              bank: {
                accountNumberEnc: encryptField(input.bank.accountNumber),
                accountLast4: lastChars(input.bank.accountNumber),
                ifsc: input.bank.ifsc,
                holderName: input.bank.holderName,
                ...(bankName ? { bankName } : {}),
              },
            }
          : {}),
        ...(input.upiId
          ? { upi: { idEnc: encryptField(input.upiId), masked: maskUpi(input.upiId) } }
          : {}),
      },
      $unset: {
        rejectionNote: 1,
        ...(input.gstin ? {} : { gstin: 1 }),
        ...(input.bank ? {} : { bank: 1 }),
        ...(input.upiId ? {} : { upi: 1 }),
      },
      $push: { statusHistory: { status: KycStatus.PendingReview, at: now, by: id } },
    },
    { upsert: true },
  );
  await audit(ctx, {
    action: existing ? 'kyc.update' : 'kyc.submit',
    targetType: 'user',
    targetId: id,
    before: existing ? { status: existing.status } : null,
    after: { status: KycStatus.PendingReview, method: input.preferredMethod },
  });
  const user = await UserModel.findById(id).select('name').lean();
  await notifyAdmins('admin.kyc_submitted', { name: user?.name ?? 'A publisher' });
  return getKyc(userId);
}

/** PAY-03: change the default payout method (details must already be in KYC). */
export async function setPayoutMethod(
  userId: string,
  method: 'bank_transfer' | 'upi',
  ctx: RequestContext,
): Promise<KycInfo> {
  const kyc = await KycModel.findOne({ userId: oid(userId) });
  if (!kyc) throw conflict('Add your KYC details first');
  if (method === 'bank_transfer' && !kyc.bank) throw badRequest('Add a bank account first');
  if (method === 'upi' && !kyc.upi) throw badRequest('Add a UPI ID first');
  const before = kyc.preferredMethod;
  kyc.preferredMethod = method;
  await kyc.save();
  await audit(ctx, {
    action: 'kyc.payout_method',
    targetType: 'user',
    targetId: kyc.userId,
    before: { method: before },
    after: { method },
  });
  return toKycInfo(kyc.toObject());
}

// --- Admin queue ---

export async function listKyc(filter: {
  page: number;
  limit: number;
  status?: string | undefined;
}) {
  const query: Record<string, unknown> = filter.status
    ? { status: filter.status }
    : { status: KycStatus.PendingReview };
  const [rows, total] = await Promise.all([
    KycModel.find(query)
      .sort({ submittedAt: 1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .lean<Kyc[]>(),
    KycModel.countDocuments(query),
  ]);
  return { items: await Promise.all(rows.map(toAdminItem)), total };
}

async function toAdminItem(kyc: Kyc): Promise<AdminKycItem> {
  const [user, profile, same] = await Promise.all([
    UserModel.findById(kyc.userId).select('name email').lean(),
    PublisherProfileModel.findOne({ userId: kyc.userId }).select('displayName').lean(),
    kyc.pan
      ? KycModel.exists({ 'pan.hash': kyc.pan.hash, userId: trusted({ $ne: kyc.userId }) })
      : null,
  ]);
  return {
    ...toKycInfo(kyc),
    userId: kyc.userId.toString(),
    publisher: {
      name: user?.name ?? '',
      email: user?.email ?? '',
      displayName: profile?.displayName ?? null,
    },
    samePanElsewhere: Boolean(same),
  };
}

export async function adminKyc(userId: string): Promise<AdminKycItem> {
  const kyc = await KycModel.findOne({ userId: oid(userId) }).lean<Kyc>();
  if (!kyc) throw notFound('No KYC for this publisher');
  return toAdminItem(kyc);
}

/** A 5-minute link to one document; every view is audit logged. */
export async function kycDocumentUrl(
  userId: string,
  type: string,
  ctx: RequestContext,
): Promise<string> {
  const kyc = await KycModel.findOne({ userId: oid(userId) }).lean<Kyc>();
  const doc = kyc?.documents.find((item) => item.type === type);
  if (!kyc || !doc) throw notFound('Document not found');
  await audit(ctx, {
    action: 'kyc.view_document',
    targetType: 'user',
    targetId: kyc.userId,
    note: type,
  });
  return signedDownloadUrl('private', doc.file.key, 300);
}

/** Full PAN, for the admin reviewing it (audit logged). */
export async function revealPan(userId: string, ctx: RequestContext): Promise<string> {
  const kyc = await KycModel.findOne({ userId: oid(userId) }).lean<Kyc>();
  if (!kyc?.pan) throw notFound('No PAN on file');
  await audit(ctx, { action: 'kyc.view_pan', targetType: 'user', targetId: kyc.userId });
  return decryptField(kyc.pan.numberEnc);
}

export async function decideKyc(
  userId: string,
  decision: { approve: true } | { approve: false; reason: string },
  ctx: RequestContext,
): Promise<AdminKycItem> {
  const kyc = await KycModel.findOne({ userId: oid(userId) });
  if (!kyc) throw notFound('No KYC for this publisher');
  if (kyc.status !== KycStatus.PendingReview) throw conflict('This KYC is not waiting for review');
  const now = new Date();
  const status = decision.approve ? KycStatus.Approved : KycStatus.Rejected;
  kyc.set({
    status,
    reviewedAt: now,
    ...(ctx.actorId ? { reviewedBy: oid(ctx.actorId) } : {}),
    ...(decision.approve ? {} : { rejectionNote: decision.reason }),
  });
  kyc.statusHistory.push({
    status,
    at: now,
    ...(ctx.actorId ? { by: oid(ctx.actorId) } : {}),
    ...(decision.approve ? {} : { reason: decision.reason }),
  });
  await kyc.save();
  await audit(ctx, {
    action: decision.approve ? 'kyc.approve' : 'kyc.reject',
    targetType: 'user',
    targetId: kyc.userId,
    before: { status: KycStatus.PendingReview },
    after: { status },
    ...(decision.approve ? {} : { note: decision.reason }),
  });
  if (decision.approve) await notify(kyc.userId, 'payouts.kyc_approved', {});
  else await notify(kyc.userId, 'payouts.kyc_rejected', { reason: decision.reason });
  return adminKyc(userId);
}
