import { LedgerEntryType } from '@adspherio/shared';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import {
  InsufficientBalanceError,
  availableOf,
  ledgerSums,
  postLedgerEntries,
  spendFromWallet,
} from '@/modules/wallet/ledger.service';
import { WalletModel } from '@/modules/wallet/wallet.model';

import { resetTestDb, startTestDb, stopTestDb } from './helpers/testApp';

beforeAll(startTestDb, 120_000);
afterAll(stopTestDb);
beforeEach(resetTestDb);

const advertiser = () => new mongoose.Types.ObjectId();
const topup = (amountPaise: number, key: string) => ({
  type: LedgerEntryType.TopupCredit,
  bucket: 'paid' as const,
  amountPaise,
  idempotencyKey: key,
  description: 'Top-up',
});

async function expectConsistent(id: mongoose.Types.ObjectId) {
  const wallet = await WalletModel.findOne({ advertiserId: id }).lean();
  const sums = await ledgerSums(id);
  expect({
    paidPaise: wallet!.paidPaise,
    promoPaise: wallet!.promoPaise,
    heldPaise: wallet!.heldPaise,
  }).toEqual(sums);
  return wallet!;
}

describe('wallet ledger (WAL-01)', () => {
  it('credits, stores the balance after each entry, and is idempotent', async () => {
    const id = advertiser();
    const first = await postLedgerEntries(id, [topup(1_00_000, 'payment:pay_1')]);
    expect(first.posted).toBe(true);
    expect(first.entries[0]!.balanceAfter).toEqual({
      paidPaise: 1_00_000,
      promoPaise: 0,
      heldPaise: 0,
    });
    const again = await postLedgerEntries(id, [topup(1_00_000, 'payment:pay_1')]);
    expect(again.posted).toBe(false);
    expect(await LedgerEntryModel.countDocuments({ advertiserId: id })).toBe(1);
    expect((await expectConsistent(id)).paidPaise).toBe(1_00_000);
  });

  it('never lets a balance go negative or a hold exceed paid credit', async () => {
    const id = advertiser();
    await postLedgerEntries(id, [topup(5_000, 't1')]);
    await expect(
      postLedgerEntries(id, [
        {
          type: LedgerEntryType.AdjustmentDebit,
          bucket: 'paid',
          amountPaise: -6_000,
          idempotencyKey: 'd1',
          description: 'Too much',
        },
      ]),
    ).rejects.toThrow(InsufficientBalanceError);
    await expect(
      postLedgerEntries(id, [
        {
          type: LedgerEntryType.RefundHold,
          bucket: 'held',
          amountPaise: 6_000,
          idempotencyKey: 'h1',
          description: 'Hold',
        },
      ]),
    ).rejects.toThrow(InsufficientBalanceError);
    // All or nothing: a bad second line undoes the first.
    await expect(
      postLedgerEntries(id, [
        topup(1_000, 'ok-part'),
        {
          type: LedgerEntryType.AdjustmentDebit,
          bucket: 'promo',
          amountPaise: -1,
          idempotencyKey: 'bad-part',
          description: 'x',
        },
      ]),
    ).rejects.toThrow(InsufficientBalanceError);
    expect(await LedgerEntryModel.countDocuments({ idempotencyKey: 'ok-part' })).toBe(0);
    expect((await expectConsistent(id)).paidPaise).toBe(5_000);
  });

  it('spends promo first, then paid that is not held, capped at the available balance', async () => {
    const id = advertiser();
    await postLedgerEntries(id, [
      topup(10_000, 't1'),
      {
        type: LedgerEntryType.PromoCredit,
        bucket: 'promo',
        amountPaise: 3_000,
        idempotencyKey: 'p1',
        description: 'Promo',
      },
      {
        type: LedgerEntryType.RefundHold,
        bucket: 'held',
        amountPaise: 4_000,
        idempotencyKey: 'h1',
        description: 'Hold',
      },
    ]);
    const spend = await spendFromWallet(id, {
      amountPaise: 5_000,
      idempotencyKey: 'spend:1',
      description: 'Ad spend',
    });
    expect(spend.chargedPaise).toBe(5_000);
    expect(spend.balances).toEqual({ paidPaise: 8_000, promoPaise: 0, heldPaise: 4_000 });
    const capped = await spendFromWallet(id, {
      amountPaise: 99_999,
      idempotencyKey: 'spend:2',
      description: 'Ad spend',
    });
    expect(capped.chargedPaise).toBe(4_000);
    expect(availableOf(capped.balances)).toBe(0);
    const repeat = await spendFromWallet(id, {
      amountPaise: 5_000,
      idempotencyKey: 'spend:1',
      description: 'Ad spend',
    });
    expect(repeat).toMatchObject({ posted: false, chargedPaise: 5_000 });
    expect(
      (await spendFromWallet(id, { amountPaise: 10, idempotencyKey: 'spend:3', description: 'x' }))
        .chargedPaise,
    ).toBe(0);
    await expectConsistent(id);
  });

  it('keeps balance = ledger sum under 50 parallel writes (Done when)', async () => {
    const id = advertiser();
    await postLedgerEntries(id, [topup(20_000, 'seed')]);
    const writes = Array.from({ length: 50 }, (_, index) =>
      index % 2 === 0
        ? postLedgerEntries(id, [topup(1_000, `par-credit-${index}`)])
        : spendFromWallet(id, {
            amountPaise: 1_500,
            idempotencyKey: `par-spend-${index}`,
            description: 'Ad spend',
          }),
    );
    // Some writes repeat the same keys at the same time, too.
    writes.push(
      postLedgerEntries(id, [topup(1_000, 'par-credit-0')]),
      postLedgerEntries(id, [topup(1_000, 'par-credit-2')]),
    );
    await Promise.all(writes);
    const wallet = await expectConsistent(id);
    expect(wallet.paidPaise).toBe(20_000 + 25 * 1_000 - 25 * 1_500);
    expect(wallet.version).toBe(51);
  }, 60_000);
});
