import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

import { paiseField } from '@/db/fields';

import { publishOnWrite } from '@/modules/serving/changes';

/**
 * Cached advertiser balance (WAL-01). The ledger is the truth: these numbers are updated in the
 * same MongoDB transaction as each ledger entry, and a check job compares them with the ledger sum.
 * Available to spend = paidPaise + promoPaise − heldPaise. Only paid credit is refundable.
 */
const walletSchema = new Schema(
  {
    advertiserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    paidPaise: paiseField({ required: true, default: 0 }),
    promoPaise: paiseField({ required: true, default: 0 }),
    /** Paid credit held for a pending refund (WAL-06); cannot be spent. */
    heldPaise: paiseField({ required: true, default: 0 }),
    /** Low-balance alert amount chosen by the advertiser (WAL-03). Empty = no alert. */
    lowBalanceAlertPaise: paiseField(),
    /** Set when the alert is sent; cleared when the balance goes back above the amount. */
    lowBalanceNotifiedAt: { type: Date },
    /** Bumped on every change (optimistic checks in jobs). */
    version: { type: Number, required: true, default: 0, min: 0 },
  },
  { collection: 'wallets', timestamps: true },
);

walletSchema.index({ advertiserId: 1 }, { unique: true });

export type Wallet = InferSchemaType<typeof walletSchema> & { _id: Types.ObjectId };
// Serving snapshot rebuilds on every write (SRV-03).
publishOnWrite(walletSchema);

export const WalletModel = model('Wallet', walletSchema);
