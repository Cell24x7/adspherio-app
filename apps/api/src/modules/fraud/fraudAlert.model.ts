import { Schema, model, type InferSchemaType, type Types } from 'mongoose';

export const FRAUD_ALERT_TYPES = [
  'ivt_spike',
  'click_spike',
  'ctr_anomaly',
  'ip_concentration',
  'domain_mismatch',
] as const;
export const FRAUD_ALERT_STATUSES = ['open', 'acknowledged', 'resolved', 'dismissed'] as const;

/** Suspicious traffic found by the fraud jobs (FRD-05, FRD-06), for admins to act on. */
const fraudAlertSchema = new Schema(
  {
    type: { type: String, enum: FRAUD_ALERT_TYPES, required: true },
    severity: { type: String, enum: ['low', 'medium', 'high'], required: true },
    publisherId: { type: Schema.Types.ObjectId, ref: 'User' },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site' },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign' },
    ipHash: { type: String },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    /** Numbers behind the alert, for example `{ ivtPercent: 42, impressions: 10000 }`. */
    metrics: { type: Schema.Types.Mixed, required: true, default: {} },
    status: { type: String, enum: FRAUD_ALERT_STATUSES, required: true, default: 'open' },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
    note: { type: String, maxlength: 2_000 },
  },
  { collection: 'fraudAlerts', timestamps: true, minimize: false },
);

fraudAlertSchema.index({ status: 1, createdAt: -1 });
fraudAlertSchema.index({ siteId: 1, createdAt: -1 });
fraudAlertSchema.index({ publisherId: 1, createdAt: -1 });
// One open alert per type, site and period (the job is safe to re-run).
fraudAlertSchema.index({ type: 1, siteId: 1, periodStart: 1 }, { unique: true });

export type FraudAlert = InferSchemaType<typeof fraudAlertSchema> & { _id: Types.ObjectId };
export const FraudAlertModel = model('FraudAlert', fraudAlertSchema);
