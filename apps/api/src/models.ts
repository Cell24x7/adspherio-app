/**
 * Every Mongoose model (DB-01). Importing this file registers them all, so migrations create
 * every index and tests can check them. Add each new model here.
 */
import type { Model } from 'mongoose';

import { AdvertiserProfileModel } from '@/modules/accounts/advertiserProfile.model';
import { PublisherProfileModel } from '@/modules/accounts/publisherProfile.model';
import { AdModel } from '@/modules/ads/ad.model';
import { AdminNoteModel } from '@/modules/admin/adminNote.model';
import { AiReviewOutcomeModel } from '@/modules/ai/aiReviewOutcome.model';
import { AiUsageModel } from '@/modules/ai/aiUsage.model';
import { AuditLogModel } from '@/modules/audit/auditLog.model';
import { AuthTokenModel } from '@/modules/auth/authToken.model';
import { SessionModel } from '@/modules/auth/session.model';
import { CounterModel } from '@/modules/billing/counter.model';
import { CreditNoteModel } from '@/modules/billing/creditNote.model';
import { InvoiceModel } from '@/modules/billing/invoice.model';
import { CampaignModel } from '@/modules/campaigns/campaign.model';
import { CategoryModel } from '@/modules/categories/category.model';
import { ConversionGoalModel } from '@/modules/conversions/conversionGoal.model';
import { ConversionHitModel } from '@/modules/conversions/conversionHit.model';
import { ContactMessageModel } from '@/modules/contact/contactMessage.model';
import { PublisherEarningModel } from '@/modules/earnings/publisherEarning.model';
import { EmailLogModel } from '@/modules/email/emailLog.model';
import { EmailSendingModel } from '@/modules/email/emailSending.model';
import { ExperimentModel } from '@/modules/experiments/experiment.model';
import { EventModel } from '@/modules/events/event.model';
import { SpendBatchModel } from '@/modules/events/spendBatch.model';
import { BlocklistModel } from '@/modules/fraud/blocklist.model';
import { FraudAlertModel } from '@/modules/fraud/fraudAlert.model';
import { GeoCityModel } from '@/modules/geo/geoCity.model';
import { GeoCountryModel } from '@/modules/geo/geoCountry.model';
import { GeoPincodeModel } from '@/modules/geo/geoPincode.model';
import { GeoStateModel } from '@/modules/geo/geoState.model';
import { KycModel } from '@/modules/kyc/kyc.model';
import { NotificationModel } from '@/modules/notifications/notification.model';
import { PaymentOrderModel } from '@/modules/payments/paymentOrder.model';
import { WebhookEventModel } from '@/modules/payments/webhookEvent.model';
import { PayoutModel } from '@/modules/payouts/payout.model';
import { PayoutBatchModel } from '@/modules/payouts/payoutBatch.model';
import { CampaignPlacementModel } from '@/modules/placements/placement.model';
import { RefundModel } from '@/modules/refunds/refund.model';
import { SettingModel } from '@/modules/settings/setting.model';
import { SettingHistoryModel } from '@/modules/settings/settingHistory.model';
import { AdUnitModel } from '@/modules/sites/adUnit.model';
import { SiteModel } from '@/modules/sites/site.model';
import { SocialFakeObjectModel } from '@/modules/social/providers/fakeChannel.model';
import { SocialAccountModel } from '@/modules/social/socialAccount.model';
import { SocialChargeHoldModel } from '@/modules/social/socialChargeHold.model';
import { SocialConnectionModel } from '@/modules/social/socialConnection.model';
import { SocialStatsDailyModel } from '@/modules/social/socialStatsDaily.model';
import { StatsDailyModel } from '@/modules/stats/statsDaily.model';
import { ReportScheduleModel } from '@/modules/reports/reportSchedule.model';
import { ReportViewModel } from '@/modules/reports/reportView.model';
import { ConversionDailyModel } from '@/modules/stats/conversionDaily.model';
import { ExperimentStatsDailyModel } from '@/modules/stats/experimentStatsDaily.model';
import { StatsInterestDailyModel } from '@/modules/stats/statsInterestDaily.model';
import { StatsPincodeDailyModel } from '@/modules/stats/statsPincodeDaily.model';
import { ReconciliationModel } from '@/modules/stats/reconciliation.model';
import { RollupStateModel } from '@/modules/stats/rollupState.model';
import { StatsHourlyModel } from '@/modules/stats/statsHourly.model';
import { UnitStatsDailyModel } from '@/modules/stats/unitStatsDaily.model';
import { UserModel } from '@/modules/users/user.model';
import { LedgerEntryModel } from '@/modules/wallet/ledgerEntry.model';
import { WalletModel } from '@/modules/wallet/wallet.model';

export const ALL_MODELS: readonly Model<never>[] = [
  UserModel,
  SessionModel,
  AuthTokenModel,
  AdvertiserProfileModel,
  PublisherProfileModel,
  KycModel,
  CategoryModel,
  SettingModel,
  SettingHistoryModel,
  WalletModel,
  LedgerEntryModel,
  PaymentOrderModel,
  WebhookEventModel,
  InvoiceModel,
  CreditNoteModel,
  CounterModel,
  RefundModel,
  SiteModel,
  AdUnitModel,
  CampaignModel,
  AdModel,
  CampaignPlacementModel,
  ExperimentModel,
  GeoCountryModel,
  GeoStateModel,
  GeoCityModel,
  GeoPincodeModel,
  EventModel,
  SpendBatchModel,
  StatsHourlyModel,
  StatsDailyModel,
  UnitStatsDailyModel,
  StatsPincodeDailyModel,
  StatsInterestDailyModel,
  ConversionDailyModel,
  ExperimentStatsDailyModel,
  ReportViewModel,
  ReportScheduleModel,
  ConversionGoalModel,
  ConversionHitModel,
  RollupStateModel,
  ReconciliationModel,
  PublisherEarningModel,
  PayoutModel,
  PayoutBatchModel,
  NotificationModel,
  EmailLogModel,
  EmailSendingModel,
  AuditLogModel,
  AdminNoteModel,
  BlocklistModel,
  FraudAlertModel,
  ContactMessageModel,
  AiUsageModel,
  AiReviewOutcomeModel,
  SocialConnectionModel,
  SocialAccountModel,
  SocialStatsDailyModel,
  SocialChargeHoldModel,
  SocialFakeObjectModel,
] as unknown as readonly Model<never>[];
