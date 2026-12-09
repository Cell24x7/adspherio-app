/**
 * Reusable schema parts for every model (DB-01). Money and rate fields are whole numbers with the
 * unit in the field name (decision E2): `…Paise`, `…Micros`, `…Bps`.
 */
import { Schema, type MongooseDefaultQueryMiddleware } from 'mongoose';

const safeInteger = {
  validator: (value: unknown) =>
    value === null || value === undefined || Number.isSafeInteger(value),
  message: (props: { path: string; value: unknown }) =>
    `${props.path} must be a whole number, got ${String(props.value)}`,
};

interface IntFieldOptions {
  default?: number;
  /** Allow values below 0 (ledger amounts are signed). Default false. */
  signed?: boolean;
  min?: number;
  max?: number;
}

/**
 * Literal return types, so InferSchemaType sees `required: true` or `false`. Overloads (not a
 * generic) are used because TypeScript would infer a generic from the schema's contextual type
 * and make every field required. `default` is left out of the types for the same reason; pass
 * `required: true` together with a default.
 */
interface IntField<R extends boolean> {
  type: NumberConstructor;
  required: R;
  min: number;
  max: number;
  validate: typeof safeInteger;
}

function intField(options: IntFieldOptions & { required?: boolean }): IntField<boolean> {
  return {
    type: Number,
    required: options.required ?? false,
    ...(options.default === undefined ? {} : { default: options.default }),
    min: options.min ?? (options.signed ? Number.MIN_SAFE_INTEGER : 0),
    max: options.max ?? Number.MAX_SAFE_INTEGER,
    validate: safeInteger,
  };
}

/** Whole paise (₹1 = 100). */
export function paiseField(options: IntFieldOptions & { required: true }): IntField<true>;
export function paiseField(options?: IntFieldOptions & { required?: false }): IntField<false>;
export function paiseField(options: IntFieldOptions & { required?: boolean } = {}) {
  return intField(options);
}

/** Micro-rupees (₹1 = 1,000,000) for per-event costs. */
export function microsField(options: IntFieldOptions & { required: true }): IntField<true>;
export function microsField(options?: IntFieldOptions & { required?: false }): IntField<false>;
export function microsField(options: IntFieldOptions & { required?: boolean } = {}) {
  return intField(options);
}

type BpsOptions = Omit<IntFieldOptions, 'signed' | 'max'>;
/** Basis points (1% = 100), 0–10,000. */
export function bpsField(options: BpsOptions & { required: true }): IntField<true>;
export function bpsField(options?: BpsOptions & { required?: false }): IntField<false>;
export function bpsField(options: BpsOptions & { required?: boolean } = {}) {
  return intField({ ...options, max: 10_000 });
}

/** Non-negative whole counter (impressions, clicks, attempts). Required, default 0. */
export function countField(options: Omit<IntFieldOptions, 'signed'> = {}): IntField<true> {
  return intField({ default: 0, ...options, required: true }) as IntField<true>;
}

/** One status change: who moved the record to which status, when and why. */
export const statusChangeSchema = new Schema(
  {
    status: { type: String, required: true },
    at: { type: Date, required: true, default: () => new Date() },
    /** User who made the change; empty for system changes (jobs, the ad server). */
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    /** Reason code (for example a rejection reason from @adspherio/shared). */
    reason: { type: String },
    note: { type: String, maxlength: 2_000 },
  },
  { _id: false },
);

/** Indian postal address. `stateCode` is the internal code from INDIAN_STATES (place of supply). */
export const addressSchema = new Schema(
  {
    line1: { type: String, required: true, trim: true, maxlength: 200 },
    line2: { type: String, trim: true, maxlength: 200 },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    stateCode: { type: String, required: true, uppercase: true, maxlength: 4 },
    pincode: { type: String, required: true, match: /^[1-9]\d{5}$/ },
    countryCode: { type: String, required: true, default: 'IN', uppercase: true, maxlength: 2 },
  },
  { _id: false },
);

/** GeoJSON point. Coordinates are [longitude, latitude] (MongoDB order). */
export const geoPointSchema = new Schema(
  {
    type: { type: String, enum: ['Point'], required: true, default: 'Point' },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (value: number[]) =>
          value.length === 2 &&
          value[0]! >= -180 &&
          value[0]! <= 180 &&
          value[1]! >= -90 &&
          value[1]! <= 90,
        message: 'coordinates must be [longitude, latitude]',
      },
    },
  },
  { _id: false },
);

/** Width × height in CSS pixels. */
export const sizeSchema = new Schema(
  {
    width: { type: Number, required: true, min: 1, max: 4_000 },
    height: { type: Number, required: true, min: 1, max: 4_000 },
  },
  { _id: false },
);

/** A file in storage (FND-07). `key` is the object key; public files also get a CDN `url`. */
export const storedFileSchema = new Schema(
  {
    bucket: { type: String, enum: ['public', 'private'], required: true },
    key: { type: String, required: true },
    url: { type: String },
    mime: { type: String, required: true },
    bytes: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

export class ImmutableRecordError extends Error {
  constructor(collection: string) {
    super(`${collection} records cannot be changed or deleted`);
    this.name = 'ImmutableRecordError';
  }
}

const UPDATE_OR_DELETE_QUERIES: MongooseDefaultQueryMiddleware[] = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

/**
 * Makes a collection append-only (decision E4): every update and delete through Mongoose throws.
 * Fixes are new rows (for example a reversal entry). Raw driver calls bypass this, so they are
 * not allowed on these collections outside migrations.
 */
export function makeImmutable(schema: Schema, collection: string): void {
  schema.pre(UPDATE_OR_DELETE_QUERIES, { document: false, query: true }, () => {
    throw new ImmutableRecordError(collection);
  });
  schema.pre(['updateOne', 'deleteOne'], { document: true, query: false }, () => {
    throw new ImmutableRecordError(collection);
  });
  schema.pre('save', function (this: { isNew: boolean }) {
    if (!this.isNew) throw new ImmutableRecordError(collection);
  });
  schema.pre('bulkWrite', (ops: Record<string, unknown>[]) => {
    if (ops.some((op) => !('insertOne' in op))) throw new ImmutableRecordError(collection);
  });
}
