/**
 * Wallet ledger (WAL-01, plan 04 M1/M2). The ONLY code that changes wallet balances.
 *
 * Every change is one or more ledger entries written in a MongoDB transaction together with the
 * cached wallet. The rules are checked on the balances inside the transaction:
 *   paid ≥ 0, promo ≥ 0, held ≥ 0, held ≤ paid   (available = paid + promo − held)
 * so the balance can never go negative. Each entry has an idempotency key: posting the same key
 * again returns the first result and writes nothing.
 */
import { LedgerEntryType } from '@adspherio/shared';
import mongoose, { Types, trusted, type ClientSession } from 'mongoose';

import { AppError } from '@/lib/errors';
import { ErrorCode } from '@adspherio/shared';

import {
  LedgerEntryModel,
  type LEDGER_REFERENCE_TYPES,
  type LedgerEntry,
} from './ledgerEntry.model';
import { WalletModel, type Wallet } from './wallet.model';

export type Bucket = 'paid' | 'promo' | 'held';

export interface LedgerLine {
  type: LedgerEntryType;
  bucket: Bucket;
  /** Signed: credit > 0, debit < 0. */
  amountPaise: number;
  idempotencyKey: string;
  description: string;
  reference?: {
    type: (typeof LEDGER_REFERENCE_TYPES)[number];
    id: Types.ObjectId;
  };
  createdBy?: Types.ObjectId | string;
}

export interface Balances {
  paidPaise: number;
  promoPaise: number;
  heldPaise: number;
}

export interface PostResult {
  /** False when every line had already been posted (idempotent repeat). */
  posted: boolean;
  entries: LedgerEntry[];
  balances: Balances;
}

export class InsufficientBalanceError extends AppError {
  constructor(message = 'Not enough balance in the wallet') {
    super(ErrorCode.Conflict, message);
    this.name = 'InsufficientBalanceError';
  }
}

/** Available to spend: paid + promo − held. */
export const availableOf = (balances: Balances): number =>
  balances.paidPaise + balances.promoPaise - balances.heldPaise;

const BUCKET_FIELD = { paid: 'paidPaise', promo: 'promoPaise', held: 'heldPaise' } as const;

function applyLine(balances: Balances, line: LedgerLine): Balances {
  const next = { ...balances };
  next[BUCKET_FIELD[line.bucket]] += line.amountPaise;
  return next;
}

/** Throws unless the balances follow the wallet rules. */
export function assertValid(balances: Balances): void {
  if (balances.paidPaise < 0 || balances.promoPaise < 0 || balances.heldPaise < 0)
    throw new InsufficientBalanceError();
  if (balances.heldPaise > balances.paidPaise)
    throw new InsufficientBalanceError('Not enough paid credit for this hold');
}

/** Runs `work` in a transaction (retried on write conflicts), or inside the caller's session. */
export async function inTransaction<T>(
  work: (session: ClientSession) => Promise<T>,
  session?: ClientSession,
): Promise<T> {
  if (session) return work(session);
  const own = await mongoose.startSession();
  try {
    let result: T | undefined;
    await own.withTransaction(async () => {
      result = await work(own);
    });
    return result as T;
  } finally {
    await own.endSession();
  }
}

/** Marks an error as retryable by `withTransaction` (the wallet changed under us). */
function transientError(message: string): Error {
  const error = new mongoose.mongo.MongoError(message);
  error.addErrorLabel('TransientTransactionError');
  return error;
}

async function existingEntries(keys: string[], session?: ClientSession): Promise<LedgerEntry[]> {
  return LedgerEntryModel.find({ idempotencyKey: trusted({ $in: keys }) })
    .session(session ?? null)
    .lean<LedgerEntry[]>();
}

async function loadWallet(advertiserId: Types.ObjectId, session: ClientSession): Promise<Wallet> {
  const wallet = await WalletModel.findOneAndUpdate(
    { advertiserId },
    { $setOnInsert: { advertiserId, paidPaise: 0, promoPaise: 0, heldPaise: 0, version: 0 } },
    { upsert: true, new: true, session },
  ).lean<Wallet>();
  return wallet;
}

/**
 * Posts ledger lines for one advertiser, all or nothing. Lines are applied in order and each
 * entry stores the balances after it. Pass `session` to join a bigger transaction (for example
 * the payment capture, which also writes the invoice).
 */
export async function postLedgerEntries(
  advertiserId: Types.ObjectId | string,
  lines: readonly LedgerLine[],
  options: { session?: ClientSession } = {},
): Promise<PostResult> {
  if (!lines.length) throw new Error('No ledger lines');
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amountPaise) || line.amountPaise === 0)
      throw new Error(`Bad ledger amount ${line.amountPaise}`);
  }
  const id = new Types.ObjectId(advertiserId.toString());
  const keys = lines.map((line) => line.idempotencyKey);

  try {
    return await inTransaction(async (session) => {
      const done = await existingEntries(keys, session);
      if (done.length) {
        const wallet = await loadWallet(id, session);
        return { posted: false, entries: done, balances: pick(wallet) };
      }
      const wallet = await loadWallet(id, session);
      let balances = pick(wallet);
      const now = new Date();
      const docs = lines.map((line) => {
        balances = applyLine(balances, line);
        assertValid(balances);
        return {
          walletId: wallet._id,
          advertiserId: id,
          type: line.type,
          bucket: line.bucket,
          amountPaise: line.amountPaise,
          balanceAfter: { ...balances },
          idempotencyKey: line.idempotencyKey,
          description: line.description,
          ...(line.reference ? { reference: line.reference } : {}),
          ...(line.createdBy ? { createdBy: line.createdBy } : {}),
          createdAt: now,
        };
      });
      const updated = await WalletModel.updateOne(
        { _id: wallet._id, version: wallet.version },
        { $set: { ...balances }, $inc: { version: 1 } },
        { session },
      );
      if (!updated.modifiedCount) throw transientError('wallet changed during the transaction');
      const entries = await LedgerEntryModel.insertMany(docs, { session });
      return {
        posted: true,
        entries: entries.map((entry) => entry.toObject() as LedgerEntry),
        balances,
      };
    }, options.session);
  } catch (error) {
    // Another request posted the same key at the same moment: return its result.
    if ((error as { code?: number }).code === 11000 && !options.session) {
      const done = await existingEntries(keys);
      const wallet = await WalletModel.findOne({ advertiserId: id }).lean<Wallet>();
      if (done.length && wallet) return { posted: false, entries: done, balances: pick(wallet) };
    }
    throw error;
  }
}

function pick(wallet: Balances): Balances {
  return {
    paidPaise: wallet.paidPaise,
    promoPaise: wallet.promoPaise,
    heldPaise: wallet.heldPaise,
  };
}

export interface SpendResult extends PostResult {
  /** What was actually charged (may be less than asked: spend is capped at the balance). */
  chargedPaise: number;
}

/**
 * Takes ad spend from the wallet (WAL-05 / TRK-03 call this): promo credit first, then paid credit
 * that is not held. Never more than the available balance. `type` is `spend_debit` unless given
 * (Instagram, Facebook and Google spend and its service fee have their own types, plan 17 S9).
 */
export async function spendFromWallet(
  advertiserId: Types.ObjectId | string,
  input: {
    amountPaise: number;
    idempotencyKey: string;
    description: string;
    reference?: LedgerLine['reference'];
    type?: LedgerEntryType;
    /**
     * False: paid credit only (Instagram, Facebook and Google spend, plan 17 security fixes L6:
     * Adspherio pays the channels in cash, so promotional credit never covers it).
     */
    usePromo?: boolean;
  },
  options: { session?: ClientSession } = {},
): Promise<SpendResult> {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0)
    throw new Error('Spend must be a positive whole number of paise');
  const id = new Types.ObjectId(advertiserId.toString());
  return inTransaction(async (session) => {
    const done = await existingEntries(
      [`${input.idempotencyKey}:promo`, `${input.idempotencyKey}:paid`],
      session,
    );
    if (done.length) {
      const wallet = await loadWallet(id, session);
      return {
        posted: false,
        entries: done,
        balances: pick(wallet),
        chargedPaise: -done.reduce((sum, entry) => sum + entry.amountPaise, 0),
      };
    }
    const wallet = await loadWallet(id, session);
    const fromPromo = input.usePromo === false ? 0 : Math.min(wallet.promoPaise, input.amountPaise);
    const fromPaid = Math.min(wallet.paidPaise - wallet.heldPaise, input.amountPaise - fromPromo);
    const lines: LedgerLine[] = [];
    const base = {
      type: input.type ?? LedgerEntryType.SpendDebit,
      description: input.description,
      ...(input.reference ? { reference: input.reference } : {}),
    };
    if (fromPromo > 0)
      lines.push({
        ...base,
        bucket: 'promo',
        amountPaise: -fromPromo,
        idempotencyKey: `${input.idempotencyKey}:promo`,
      });
    if (fromPaid > 0)
      lines.push({
        ...base,
        bucket: 'paid',
        amountPaise: -fromPaid,
        idempotencyKey: `${input.idempotencyKey}:paid`,
      });
    if (!lines.length)
      return { posted: false, entries: [], balances: pick(wallet), chargedPaise: 0 };
    const result = await postLedgerEntries(id, lines, { session });
    return { ...result, chargedPaise: fromPromo + fromPaid };
  }, options.session);
}

/** Ledger sum per bucket, for checks (the cached wallet must always equal it). */
export async function ledgerSums(advertiserId: Types.ObjectId | string): Promise<Balances> {
  const rows = await LedgerEntryModel.aggregate<{ _id: Bucket; total: number }>([
    { $match: { advertiserId: new Types.ObjectId(advertiserId.toString()) } },
    { $group: { _id: '$bucket', total: { $sum: '$amountPaise' } } },
  ]);
  const sums = Object.fromEntries(rows.map((row) => [row._id, row.total])) as Partial<
    Record<Bucket, number>
  >;
  return { paidPaise: sums.paid ?? 0, promoPaise: sums.promo ?? 0, heldPaise: sums.held ?? 0 };
}
