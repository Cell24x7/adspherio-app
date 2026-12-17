/**
 * Every notification type (NTF-01, decision L10). One entry gives the in-app text, the email text
 * and whether the email can be switched off. NTF-03 adds the money, campaign and payout types.
 */
import type { NotificationTypeInfo } from '@adspherio/shared';

export type NotificationCategory = NotificationTypeInfo['category'];
export type NotificationLevel = 'info' | 'success' | 'warning' | 'error';

export interface BuiltNotification {
  title: string;
  body: string;
  /** Path in the web app, for example `/settings/security`. */
  link?: string;
  level: NotificationLevel;
  email: {
    paragraphs: string[];
    details?: { label: string; value: string }[];
    notice?: { tone: 'info' | 'warning'; text: string };
    ctaLabel?: string;
  };
}

/**
 * The publisher's page of a website or an app (plan 15 P11): for apps `domain` holds the app's
 * name and platform, for example "Cricket Live (Android)".
 */
const sitePage = (data: { siteId: string; kind?: 'web' | 'app' }) =>
  data.kind === 'app' ? `/publisher/apps/${data.siteId}` : `/publisher/sites/${data.siteId}`;

interface TypeDefinition<D> {
  label: string;
  category: NotificationCategory;
  /** Security, money and account-decision emails are always sent. */
  emailRequired: boolean;
  /** Who can receive it (shown in that role's settings). */
  audience: readonly ('admin' | 'advertiser' | 'publisher')[];
  build: (data: D) => BuiltNotification;
}

const define = <D>(definition: TypeDefinition<D>) => definition;
const EVERYONE = ['admin', 'advertiser', 'publisher'] as const;
const CUSTOMERS = ['advertiser', 'publisher'] as const;
const NOT_YOU =
  'Not you? Change your password now and log out of all devices from the security settings.';

export const NOTIFICATION_TYPES = {
  'security.new_login': define<{ device: string; time: string; location?: string }>({
    label: 'Login from a new device',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: (data) => ({
      title: 'New login to your account',
      body: `${data.device} · ${data.time}`,
      link: '/settings/security',
      level: 'warning',
      email: {
        paragraphs: [
          'We noticed a login to your Adspherio account from a device you have not used before.',
        ],
        details: [
          { label: 'Device', value: data.device },
          { label: 'Time', value: data.time },
          ...(data.location ? [{ label: 'Location', value: data.location }] : []),
        ],
        notice: { tone: 'warning', text: NOT_YOU },
        ctaLabel: 'Review security',
      },
    }),
  }),
  'security.password_changed': define<{ time: string }>({
    label: 'Password changed',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: (data) => ({
      title: 'Your password was changed',
      body: `Changed on ${data.time}. Other devices were logged out.`,
      link: '/settings/security',
      level: 'info',
      email: {
        paragraphs: [
          `The password of your Adspherio account was changed on ${data.time}. You were logged out on your other devices.`,
        ],
        notice: {
          tone: 'warning',
          text: 'Not you? Reset your password at once from the login page and contact support.',
        },
        ctaLabel: 'Open security settings',
      },
    }),
  }),
  'security.email_changed': define<{ newEmail: string; time: string }>({
    label: 'Email address changed',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: (data) => ({
      title: 'Your login email was changed',
      body: `Your account now uses ${data.newEmail}.`,
      link: '/settings/profile',
      level: 'info',
      email: {
        paragraphs: [
          `The login email of your Adspherio account was changed to ${data.newEmail} on ${data.time}. This address will no longer receive account emails.`,
        ],
        notice: {
          tone: 'warning',
          text: 'Not you? Contact support straight away so we can secure your account.',
        },
      },
    }),
  }),
  'security.account_locked': define<{ minutes: number }>({
    label: 'Account temporarily locked',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: (data) => ({
      title: 'Too many wrong passwords',
      body: `Login is locked for ${data.minutes} minutes.`,
      link: '/forgot-password',
      level: 'warning',
      email: {
        paragraphs: [
          `Someone entered the wrong password for your account several times, so logging in is locked for ${data.minutes} minutes.`,
        ],
        notice: {
          tone: 'warning',
          text: 'If this was not you, reset your password after the lock ends.',
        },
        ctaLabel: 'Reset password',
      },
    }),
  }),
  'security.two_factor_enabled': define<Record<string, never>>({
    label: 'Two-factor login turned on',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: () => ({
      title: 'Two-factor login is on',
      body: 'Logging in now also needs a code from your authenticator app.',
      link: '/settings/security',
      level: 'success',
      email: {
        paragraphs: [
          'Two-factor login is now on for your account. Keep your backup codes somewhere safe: each works once if you lose your phone.',
        ],
        notice: { tone: 'warning', text: NOT_YOU },
      },
    }),
  }),
  'security.two_factor_disabled': define<Record<string, never>>({
    label: 'Two-factor login turned off',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: () => ({
      title: 'Two-factor login is off',
      body: 'Your account is now protected by your password only.',
      link: '/settings/security',
      level: 'warning',
      email: {
        paragraphs: ['Two-factor login was turned off for your account.'],
        notice: { tone: 'warning', text: NOT_YOU },
        ctaLabel: 'Turn it on again',
      },
    }),
  }),
  'security.two_factor_reset': define<Record<string, never>>({
    label: 'Two-factor login reset by an admin',
    category: 'security',
    emailRequired: true,
    audience: EVERYONE,
    build: () => ({
      title: 'Your two-factor login was reset',
      body: 'An Adspherio admin reset it at your request. Set it up again.',
      link: '/settings/security',
      level: 'warning',
      email: {
        paragraphs: [
          'An Adspherio admin reset the two-factor login of your account, usually because you lost your phone. Your old codes and backup codes no longer work.',
        ],
        notice: { tone: 'warning', text: 'Did not ask for this? Contact support straight away.' },
        ctaLabel: 'Set up two-factor login',
      },
    }),
  }),
  'money.topup_success': define<{ amount: string }>({
    label: 'Wallet top-up received',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.amount} added to your wallet`,
      body: 'Your GST invoice is on its way by email.',
      link: '/advertiser/wallet',
      level: 'success',
      email: {
        paragraphs: [`${data.amount} has been added to your Adspherio wallet.`],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'money.payment_failed': define<{ amount: string; reason: string }>({
    label: 'Payment failed',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: 'Your payment did not go through',
      body: `${data.amount}: ${data.reason}`,
      link: '/advertiser/wallet',
      level: 'error',
      email: {
        paragraphs: [
          `Your payment of ${data.amount} did not go through, so your wallet was not charged or credited.`,
        ],
        details: [{ label: 'Reason', value: data.reason }],
        notice: {
          tone: 'info',
          text: 'If money was taken from your account, it is returned automatically by your bank within 5–7 working days.',
        },
        ctaLabel: 'Try again',
      },
    }),
  }),
  'money.low_balance': define<{ balance: string; threshold: string }>({
    label: 'Low wallet balance',
    category: 'money',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Your wallet is down to ${data.balance}`,
      body: `It is below your alert level of ${data.threshold}. Top up to keep your ads running.`,
      link: '/advertiser/wallet',
      level: 'warning',
      email: {
        paragraphs: [
          `Your Adspherio wallet balance is ${data.balance}, below the alert level of ${data.threshold} you chose.`,
          'When the balance reaches zero, your campaigns pause until you top up.',
        ],
        ctaLabel: 'Top up now',
      },
    }),
  }),
  'money.wallet_empty': define<{ pausedCount: number }>({
    label: 'Wallet empty, campaigns paused',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: 'Your wallet is empty',
      body: `${data.pausedCount === 1 ? '1 campaign is' : `${data.pausedCount.toString()} campaigns are`} paused. They start again after a top-up.`,
      link: '/advertiser/wallet',
      level: 'error',
      email: {
        paragraphs: [
          'Your Adspherio wallet has run out, so your running campaigns are paused.',
          'Top up and they start again on their own, within a minute.',
        ],
        details: [{ label: 'Campaigns paused', value: data.pausedCount.toString() }],
        ctaLabel: 'Top up now',
      },
    }),
  }),
  'publishing.site_approved': define<{ domain: string; siteId: string; kind?: 'web' | 'app' }>({
    label: 'Website approved',
    category: 'publishing',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.domain} is approved`,
      body: 'Create ad units and add the tag code to start earning.',
      link: sitePage(data),
      level: 'success',
      email: {
        paragraphs: [
          `Your website ${data.domain} is approved for Adspherio ads.`,
          'Next, create ad units and add the tag code to your pages. Ads start showing as soon as the tag is live.',
        ],
        ctaLabel: 'Create ad units',
      },
    }),
  }),
  'publishing.site_rejected': define<{
    domain: string;
    siteId: string;
    kind?: 'web' | 'app';
    reason: string;
    note?: string;
  }>({
    label: 'Website not approved',
    category: 'publishing',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.domain} was not approved`,
      body: data.note ? `${data.reason}: ${data.note}` : data.reason,
      link: sitePage(data),
      level: 'error',
      email: {
        paragraphs: [
          `We could not approve ${data.domain} yet. Once you have fixed it, ask for a new review from the site page.`,
        ],
        details: [
          { label: 'Reason', value: data.reason },
          ...(data.note ? [{ label: 'Note', value: data.note }] : []),
        ],
        ctaLabel: 'Open the site',
      },
    }),
  }),
  'publishing.site_blocked': define<{
    domain: string;
    siteId: string;
    kind?: 'web' | 'app';
    reason: string;
  }>({
    label: 'Website blocked',
    category: 'publishing',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.domain} is blocked`,
      body: data.reason,
      link: sitePage(data),
      level: 'error',
      email: {
        paragraphs: [`Ads have stopped on ${data.domain}.`],
        details: [{ label: 'Reason', value: data.reason }],
        notice: { tone: 'info', text: 'If you think this is a mistake, contact support.' },
      },
    }),
  }),
  'publishing.site_unblocked': define<{ domain: string; siteId: string; kind?: 'web' | 'app' }>({
    label: 'Website unblocked',
    category: 'publishing',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.domain} is unblocked`,
      body: 'Ads can show on it again.',
      link: sitePage(data),
      level: 'success',
      email: { paragraphs: [`${data.domain} is no longer blocked.`], ctaLabel: 'Open the site' },
    }),
  }),
  'publishing.verification_lost': define<{
    domain: string;
    siteId: string;
    kind?: 'web' | 'app';
    method: string;
  }>({
    label: 'Website verification lost',
    category: 'publishing',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `We could not verify ${data.domain}`,
      body: `The ${data.method} check failed. Put it back so ads keep running.`,
      link: sitePage(data),
      level: 'warning',
      email: {
        paragraphs: [
          `Our weekly check could not find the ${data.method} that proves you own ${data.domain}.`,
          'Please put it back and press "Verify now" on the site page.',
        ],
        ctaLabel: 'Open the site',
      },
    }),
  }),
  'admin.site_review_needed': define<{ domain: string; siteId: string; kind?: 'web' | 'app' }>({
    label: 'Website waiting for approval',
    category: 'publishing',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: 'Website waiting for approval',
      body: data.domain,
      link: `/admin/sites/${data.siteId}`,
      level: 'info',
      email: {
        paragraphs: [`${data.domain} is verified and waiting for approval.`],
        ctaLabel: 'Review site',
      },
    }),
  }),
  'publishing.app_store_missing': define<{ domain: string; siteId: string }>({
    label: 'App no longer in its store',
    category: 'publishing',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.domain} is no longer in its store`,
      body: 'Our weekly check could not find it. Ads keep running; check the store listing.',
      link: `/publisher/apps/${data.siteId}`,
      level: 'warning',
      email: {
        paragraphs: [
          `Our weekly check could not find ${data.domain} in its app store.`,
          'If you removed it on purpose, you can archive its ad units. If not, check the store listing and press "Refresh" on the app page.',
        ],
        ctaLabel: 'Open the app',
      },
    }),
  }),
  'admin.app_store_missing': define<{ domain: string; siteId: string }>({
    label: 'App no longer in its store',
    category: 'publishing',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: 'App no longer in its store',
      body: data.domain,
      link: `/admin/sites/${data.siteId}`,
      level: 'warning',
      email: {
        paragraphs: [
          `${data.domain} could not be found in its store. It is not blocked automatically.`,
        ],
        ctaLabel: 'Review the app',
      },
    }),
  }),
  'admin.reconciliation_mismatch': define<{ date: string; failed: string }>({
    label: 'Money check failed',
    category: 'money',
    emailRequired: true,
    audience: ['admin'],
    build: (data) => ({
      title: `Money check failed for ${data.date}`,
      body: data.failed,
      link: '/admin/reports',
      level: 'error',
      email: {
        paragraphs: [
          `The daily money check for ${data.date} found a difference: ${data.failed}.`,
          'Billing keeps running. Check the spend batches, ledger and payments for that day.',
        ],
        ctaLabel: 'Open reports',
      },
    }),
  }),
  'reports.export_ready': define<{ exportId: string; rows: number }>({
    label: 'Report export ready',
    category: 'account',
    emailRequired: false,
    audience: ['admin', 'advertiser', 'publisher'],
    build: (data) => ({
      title: 'Your report export is ready',
      body: `${data.rows.toLocaleString('en-IN')} rows. The link works for 24 hours.`,
      link: `/downloads/${data.exportId}`,
      level: 'success',
      email: {
        paragraphs: [
          `Your report export with ${data.rows.toLocaleString('en-IN')} rows is ready.`,
          'Download it within 24 hours; after that, export the report again.',
        ],
        ctaLabel: 'Download',
      },
    }),
  }),
  'reports.schedule_paused': define<{ name: string }>({
    label: 'Scheduled report paused',
    category: 'account',
    emailRequired: true,
    audience: ['admin', 'advertiser', 'publisher'],
    build: (data) => ({
      title: 'A scheduled report was paused',
      body: `"${data.name}" could not be sent 3 times in a row.`,
      link: '/reports/schedules',
      level: 'warning',
      email: {
        paragraphs: [
          `We could not send your scheduled report "${data.name}" 3 times in a row, so we paused it.`,
          'Check its settings and turn it back on. Contact support if it keeps failing.',
        ],
        ctaLabel: 'Open scheduled reports',
      },
    }),
  }),
  'reports.recipient_confirmed': define<{ name: string; email: string }>({
    label: 'Scheduled report recipient confirmed',
    category: 'account',
    emailRequired: false,
    audience: ['admin', 'advertiser', 'publisher'],
    build: (data) => ({
      title: 'A report recipient confirmed',
      body: `${data.email} will now get "${data.name}".`,
      link: '/reports/schedules',
      level: 'info',
      email: {
        paragraphs: [
          `${data.email} confirmed and will now get your scheduled report "${data.name}".`,
          'You can remove the address from the schedule at any time.',
        ],
        ctaLabel: 'Open scheduled reports',
      },
    }),
  }),
  'admin.refund_requested': define<{ advertiser: string; amount: string }>({
    label: 'Refund requested',
    category: 'money',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: `Refund requested: ${data.amount}`,
      body: data.advertiser,
      link: '/admin/finance?tab=refunds',
      level: 'info',
      email: {
        paragraphs: [
          `${data.advertiser} asked for a refund of ${data.amount}. The amount is on hold in their wallet.`,
        ],
        ctaLabel: 'Review the refund',
      },
    }),
  }),
  'money.refund_completed': define<{ amount: string }>({
    label: 'Refund completed',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Your refund of ${data.amount} is done`,
      body: 'Your credit note is on its way by email.',
      link: '/advertiser/wallet',
      level: 'success',
      email: {
        paragraphs: [
          `We have refunded ${data.amount} of unused credit, plus the GST on it.`,
          'Card and UPI refunds can take 5–7 working days to show in your account. Your GST credit note is attached to a separate email.',
        ],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'money.refund_rejected': define<{ amount: string; reason: string }>({
    label: 'Refund declined',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Your refund of ${data.amount} was declined`,
      body: data.reason,
      link: '/advertiser/wallet',
      level: 'warning',
      email: {
        paragraphs: [
          `Your refund request of ${data.amount} was declined. The amount is back in your wallet.`,
        ],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'money.refund_failed': define<{ amount: string }>({
    label: 'Refund failed',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Your refund of ${data.amount} could not be paid`,
      body: 'The amount is back in your wallet. Our team will contact you.',
      link: '/advertiser/wallet',
      level: 'error',
      email: {
        paragraphs: [
          `We could not pay your refund of ${data.amount}. The amount is back in your wallet, and our team will contact you.`,
        ],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'admin.kyc_submitted': define<{ name: string }>({
    label: 'KYC waiting for review',
    category: 'payouts',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: 'KYC waiting for review',
      body: data.name,
      link: '/admin/finance?tab=kyc',
      level: 'info',
      email: { paragraphs: [`${data.name} sent KYC details for review.`], ctaLabel: 'Review KYC' },
    }),
  }),
  'payouts.kyc_approved': define<Record<string, never>>({
    label: 'KYC approved',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: () => ({
      title: 'Your KYC is approved',
      body: 'You will be paid on the next payout day once you reach the minimum.',
      link: '/publisher/payouts',
      level: 'success',
      email: {
        paragraphs: [
          'Your PAN and payout details are approved. You will be paid on the next payout day once your available earnings reach the minimum.',
        ],
        ctaLabel: 'Open payouts',
      },
    }),
  }),
  'payouts.kyc_rejected': define<{ reason: string }>({
    label: 'KYC needs changes',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: 'Your KYC needs changes',
      body: data.reason,
      link: '/publisher/payouts/kyc',
      level: 'warning',
      email: {
        paragraphs: ['We could not approve your KYC. Please fix the details and send them again.'],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Update KYC',
      },
    }),
  }),
  'payouts.paid': define<{ amount: string; utr: string; month: string }>({
    label: 'Payout sent',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.amount} paid to you`,
      body: `Payout for ${data.month}, reference ${data.utr}`,
      link: '/publisher/payouts',
      level: 'success',
      email: {
        paragraphs: [`We have sent your ${data.month} payout of ${data.amount}.`],
        details: [{ label: 'UTR / reference', value: data.utr }],
        ctaLabel: 'Open payouts',
      },
    }),
  }),
  'payouts.failed': define<{ amount: string; reason: string }>({
    label: 'Payout failed',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `Your payout of ${data.amount} failed`,
      body: data.reason,
      link: '/publisher/payouts/kyc',
      level: 'error',
      email: {
        paragraphs: [
          `Your payout of ${data.amount} could not be sent. The amount is back in your available balance and goes out with the next payout.`,
          'Check your bank or UPI details.',
        ],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Check payout details',
      },
    }),
  }),
  'payouts.on_hold': define<{ amount: string; reason: string }>({
    label: 'Payout on hold',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: `Your payout of ${data.amount} is on hold`,
      body: data.reason,
      link: '/publisher/payouts',
      level: 'warning',
      email: {
        paragraphs: [`Your payout of ${data.amount} is on hold while our team checks it.`],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Open payouts',
      },
    }),
  }),
  'account.welcome': define<{ name: string; role: 'advertiser' | 'publisher' }>({
    label: 'Welcome',
    category: 'account',
    emailRequired: true,
    audience: CUSTOMERS,
    build: (data) => ({
      title: `Welcome to Adspherio, ${data.name}`,
      body:
        data.role === 'advertiser'
          ? 'Tell us about your business; we approve accounts within a working day.'
          : 'Tell us about yourself and your website; we approve accounts within a working day.',
      link: '/onboarding',
      level: 'success',
      email: {
        paragraphs: [
          `Hi ${data.name}, your email is confirmed. Welcome to Adspherio.`,
          data.role === 'advertiser'
            ? 'Next, add your business details. Once we approve your account you can add funds and start your first campaign.'
            : 'Next, add your details. Once we approve your account you can add your website and start earning from ads.',
        ],
        ctaLabel: 'Continue',
      },
    }),
  }),
  'publishing.site_verified': define<{ domain: string; siteId: string; kind?: 'web' | 'app' }>({
    label: 'Website verified',
    category: 'publishing',
    emailRequired: false,
    audience: ['publisher'],
    build: (data) => ({
      title: `${data.domain} is verified`,
      body: 'We are reviewing it now, usually within a working day.',
      link: sitePage(data),
      level: 'success',
      email: {
        paragraphs: [
          `We confirmed that you own ${data.domain}. Our team is reviewing the website, usually within a working day.`,
        ],
        ctaLabel: 'Open the website',
      },
    }),
  }),
  'money.refund_requested': define<{ amount: string }>({
    label: 'Refund requested',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `We received your refund request of ${data.amount}`,
      body: 'The amount is on hold while we review it, usually within 5 working days.',
      link: '/advertiser/wallet',
      level: 'info',
      email: {
        paragraphs: [
          `We received your request for a refund of ${data.amount}.`,
          'The amount is on hold in your wallet while our team reviews it, usually within 5 working days.',
        ],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'money.refund_approved': define<{ amount: string; method: 'razorpay' | 'manual_bank' }>({
    label: 'Refund approved',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Your refund of ${data.amount} is approved`,
      body:
        data.method === 'razorpay'
          ? 'It is on its way to the card or UPI you paid with.'
          : 'We are sending it by bank transfer.',
      link: '/advertiser/wallet',
      level: 'success',
      email: {
        paragraphs: [
          `Your refund of ${data.amount} is approved.`,
          data.method === 'razorpay'
            ? 'It goes back to the card or UPI you paid with; banks take 5–7 working days to show it.'
            : 'We are sending it by bank transfer and will email you the reference when it is done.',
        ],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'money.wallet_adjusted': define<{
    amount: string;
    direction: 'credit' | 'debit';
    reason: string;
  }>({
    label: 'Wallet adjusted',
    category: 'money',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title:
        data.direction === 'credit'
          ? `${data.amount} added to your wallet`
          : `${data.amount} taken from your wallet`,
      body: data.reason,
      link: '/advertiser/wallet',
      level: data.direction === 'credit' ? 'success' : 'warning',
      email: {
        paragraphs: [
          data.direction === 'credit'
            ? `Our team added ${data.amount} to your Adspherio wallet.`
            : `Our team took ${data.amount} from your Adspherio wallet to correct it.`,
        ],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Open wallet',
      },
    }),
  }),
  'payouts.earnings_hold': define<{ reason: string }>({
    label: 'Earnings on hold',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: (data) => ({
      title: 'Your earnings are on hold',
      body: data.reason,
      link: '/publisher/payouts',
      level: 'warning',
      email: {
        paragraphs: [
          'Your earnings are on hold while our team reviews the traffic on your websites. Ads keep running, and nothing is lost while the review lasts.',
        ],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Open payouts',
      },
    }),
  }),
  'payouts.earnings_released': define<Record<string, never>>({
    label: 'Earnings released',
    category: 'payouts',
    emailRequired: true,
    audience: ['publisher'],
    build: () => ({
      title: 'Your earnings are released',
      body: 'They go out with the next payout.',
      link: '/publisher/payouts',
      level: 'success',
      email: {
        paragraphs: ['The hold on your earnings is lifted. They go out with the next payout.'],
        ctaLabel: 'Open payouts',
      },
    }),
  }),
  'admin.payouts_ready': define<{ month: string; count: number; net: string }>({
    label: 'Payouts ready',
    category: 'payouts',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: `${data.count.toString()} payouts ready for ${data.month}`,
      body: `${data.net} to pay`,
      link: '/admin/finance?tab=payouts',
      level: 'info',
      email: {
        paragraphs: [
          `${data.count.toString()} publisher payouts for ${data.month} (${data.net}) are waiting for approval.`,
        ],
        ctaLabel: 'Review payouts',
      },
    }),
  }),
  'fraud.alert': define<{ domain: string; what: string }>({
    label: 'Fraud alert',
    category: 'publishing',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: `Fraud alert: ${data.domain}`,
      body: data.what,
      link: '/admin/blocklist',
      level: 'warning',
      email: {
        paragraphs: [
          `Unusual traffic on ${data.domain}: ${data.what}.`,
          'Check the site, block the traffic if needed, and reverse the charges if it was invalid.',
        ],
        ctaLabel: 'Open fraud tools',
      },
    }),
  }),
  'campaigns.ad_approved': define<{ adName: string; campaignName: string; campaignId: string }>({
    label: 'Ad approved',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.adName} is approved`,
      body: `It can now run in ${data.campaignName}.`,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'success',
      email: {
        paragraphs: [
          `Your ad "${data.adName}" in the campaign "${data.campaignName}" is approved.`,
          'It runs whenever the campaign is running and your wallet has money.',
        ],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.ad_rejected': define<{
    adName: string;
    campaignName: string;
    campaignId: string;
    reason: string;
    note?: string;
    /** True when an edit was rejected and the approved version keeps running. */
    changeOnly?: boolean;
  }>({
    label: 'Ad not approved',
    category: 'campaigns',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: data.changeOnly
        ? `Your change to ${data.adName} was not approved`
        : `${data.adName} was not approved`,
      body: data.note ? `${data.reason}: ${data.note}` : data.reason,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'error',
      email: {
        paragraphs: [
          data.changeOnly
            ? `We could not approve your change to the ad "${data.adName}" in "${data.campaignName}". The version approved earlier keeps running.`
            : `We could not approve the ad "${data.adName}" in "${data.campaignName}". Fix it and send it for review again.`,
        ],
        details: [
          { label: 'Reason', value: data.reason },
          ...(data.note ? [{ label: 'Note', value: data.note }] : []),
        ],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.ad_held': define<{
    adName: string;
    campaignName: string;
    campaignId: string;
    action: 'paused' | 'removed' | 'released';
    reason?: string;
  }>({
    label: 'Ad paused or removed by Adspherio',
    category: 'campaigns',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title:
        data.action === 'released'
          ? `${data.adName} can run again`
          : `${data.adName} was ${data.action} by Adspherio`,
      body: data.reason ?? 'An admin released the hold.',
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: data.action === 'released' ? 'success' : 'warning',
      email: {
        paragraphs: [
          data.action === 'released'
            ? `The ad "${data.adName}" in "${data.campaignName}" can run again.`
            : `The ad "${data.adName}" in "${data.campaignName}" was ${data.action} by our team.`,
        ],
        ...(data.reason ? { details: [{ label: 'Reason', value: data.reason }] } : {}),
        notice: { tone: 'info', text: 'If you have questions, contact support.' },
      },
    }),
  }),
  'campaigns.started': define<{ campaignName: string; campaignId: string }>({
    label: 'Campaign started',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.campaignName} is running`,
      body: 'Your ads can now be shown.',
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'success',
      email: {
        paragraphs: [`Your campaign "${data.campaignName}" has started.`],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.completed': define<{ campaignName: string; campaignId: string; why: string }>({
    label: 'Campaign completed',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.campaignName} has ended`,
      body: data.why,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'info',
      email: {
        paragraphs: [
          `Your campaign "${data.campaignName}" has ended: ${data.why}`,
          'To run it again, duplicate it from the campaign page.',
        ],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.daily_budget_reached': define<{ campaignName: string; campaignId: string }>({
    label: 'Daily budget reached',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.campaignName} reached its daily budget`,
      body: 'It starts again at midnight (IST).',
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'info',
      email: {
        paragraphs: [
          `"${data.campaignName}" has spent today's budget and starts again at midnight (IST).`,
          'Raise the daily budget if you want it to keep running today.',
        ],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.budget_finished': define<{ campaignName: string; campaignId: string }>({
    label: 'Total budget used',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.campaignName} used its total budget`,
      body: 'Raise the budget to keep it running.',
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'warning',
      email: {
        paragraphs: [`"${data.campaignName}" has spent its whole budget.`],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.admin_action': define<{
    campaignName: string;
    campaignId: string;
    action: 'paused' | 'stopped' | 'released';
    reason?: string;
  }>({
    label: 'Campaign paused or stopped by Adspherio',
    category: 'campaigns',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title:
        data.action === 'released'
          ? `${data.campaignName} can run again`
          : `${data.campaignName} was ${data.action} by Adspherio`,
      body: data.reason ?? 'An admin released the hold.',
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: data.action === 'released' ? 'success' : 'warning',
      email: {
        paragraphs: [
          data.action === 'released'
            ? `Your campaign "${data.campaignName}" can run again.`
            : `Your campaign "${data.campaignName}" was ${data.action} by our team.`,
        ],
        ...(data.reason ? { details: [{ label: 'Reason', value: data.reason }] } : {}),
        notice: { tone: 'info', text: 'If you have questions, contact support.' },
      },
    }),
  }),
  // Instagram, Facebook and Google ads (M15, plan 17 S7, S8, S9).
  'campaigns.social_review_rejected': define<{
    campaignName: string;
    campaignId: string;
    channel: string;
    reason: string;
  }>({
    label: 'Instagram, Facebook or Google did not approve an ad',
    category: 'campaigns',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => ({
      title: `${data.channel} did not approve ${data.campaignName}`,
      body: data.reason,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'error',
      email: {
        paragraphs: [
          `${data.channel} reviewed the ads of "${data.campaignName}" and did not approve them, so they cannot run there.`,
          `${data.channel}'s own ad policies apply on top of ours: an ad we approved can still be refused there.`,
        ],
        details: [{ label: 'Reason', value: data.reason }],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'campaigns.social_paused': define<{
    campaignName: string;
    campaignId: string;
    channel: string;
    /**
     * `wallet`: low balance; `channel`: paused on the channel itself; `removed`: removed there;
     * `switched_off`: Adspherio switched the channel off or disconnected it (security fixes H2).
     */
    why: 'wallet' | 'channel' | 'removed' | 'switched_off';
  }>({
    label: 'Instagram, Facebook or Google campaign paused',
    category: 'campaigns',
    emailRequired: true,
    audience: ['advertiser'],
    build: (data) => {
      const text = {
        wallet: `Your wallet does not cover today's budget, so ${data.campaignName} is paused on ${data.channel}. Add funds to restart it.`,
        channel: `${data.campaignName} was paused on ${data.channel} itself, so it is paused here too.`,
        removed: `${data.campaignName} was removed on ${data.channel}, so it is stopped here too.`,
        switched_off: `${data.channel} ads are paused on Adspherio for now, so ${data.campaignName} is paused. You can restart it when they are back.`,
      }[data.why];
      return {
        title:
          data.why === 'removed'
            ? `${data.campaignName} was stopped`
            : `${data.campaignName} is paused`,
        body: text,
        link:
          data.why === 'wallet' ? '/advertiser/wallet' : `/advertiser/campaigns/${data.campaignId}`,
        level: 'warning',
        email: {
          paragraphs: [text],
          ctaLabel: data.why === 'wallet' ? 'Add funds' : 'Open the campaign',
        },
      };
    },
  }),
  'admin.social_connection_problem': define<{ channel: string; problem: string }>({
    label: 'Instagram, Facebook or Google connection problem',
    category: 'account',
    emailRequired: true,
    audience: ['admin'],
    build: (data) => ({
      title: `${data.channel}: connection problem`,
      body: data.problem,
      link: '/admin/social',
      level: 'error',
      email: {
        paragraphs: [
          `Adspherio's ${data.channel} connection needs attention: ${data.problem}`,
          'Until it is fixed, social campaigns cannot be changed or charged on that channel.',
        ],
        ctaLabel: 'Open the connection page',
      },
    }),
  }),
  'admin.social_charge_held': define<{
    channel: string;
    campaignName: string;
    date: string;
    amount: string;
    reason: string;
  }>({
    label: 'Instagram, Facebook or Google charge held for review',
    category: 'account',
    emailRequired: true,
    audience: ['admin'],
    build: (data) => ({
      title: `${data.channel}: a charge is held for review`,
      body: `${data.amount} for ${data.campaignName} on ${data.date} was not charged: ${data.reason}.`,
      link: '/admin/social',
      level: 'error',
      email: {
        paragraphs: [
          `${data.amount} of ${data.channel} spend for "${data.campaignName}" on ${data.date} was not taken from the advertiser's wallet: ${data.reason}.`,
          'Check the numbers on the channel, then charge it or dismiss it on the Instagram, Facebook and Google page.',
        ],
        ctaLabel: 'Open the page',
      },
    }),
  }),
  // A/B tests (ABT-03, plan 13 D5, D11).
  'experiment.winner_found': define<{
    experimentName: string;
    campaignName: string;
    campaignId: string;
    winnerLabel: string;
    winnerAdName: string;
    /** The plain sentence, for example "Ad B gets 23% more clicks than Ad A. We are 97% sure…". */
    sentence: string;
    /** The losing ads were paused automatically. */
    applied: boolean;
  }>({
    label: 'A/B test winner found',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Ad ${data.winnerLabel} won "${data.experimentName}"`,
      body: data.sentence,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'success',
      email: {
        paragraphs: [
          `Your A/B test "${data.experimentName}" in "${data.campaignName}" has a winner: Ad ${data.winnerLabel} (${data.winnerAdName}).`,
          data.sentence,
          data.applied
            ? 'We paused the other ads of the test, so the campaign now shows the winner.'
            : 'The other ads keep running until you apply the winner on the campaign page.',
        ],
        ctaLabel: data.applied ? 'See the result' : 'Apply the winner',
      },
    }),
  }),
  'experiment.no_winner': define<{
    experimentName: string;
    campaignName: string;
    campaignId: string;
    days: number;
  }>({
    label: 'A/B test ended without a winner',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `"${data.experimentName}" ended without a winner`,
      body: `After ${data.days.toString()} days no ad was clearly better. All ads keep running.`,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'info',
      email: {
        paragraphs: [
          `Your A/B test "${data.experimentName}" in "${data.campaignName}" ran for ${data.days.toString()} days, and no ad was better with 95% confidence.`,
          'All the ads keep running as before. Ads that differ more are easier to tell apart.',
        ],
        ctaLabel: 'See the numbers',
      },
    }),
  }),
  'experiment.stopped': define<{
    experimentName: string;
    campaignName: string;
    campaignId: string;
    /** Why, in plain words, for example "Ad B was removed." */
    reason: string;
  }>({
    label: 'A/B test stopped',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `"${data.experimentName}" was stopped`,
      body: data.reason,
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'warning',
      email: {
        paragraphs: [
          `Your A/B test "${data.experimentName}" in "${data.campaignName}" was stopped: ${data.reason}`,
          'The campaign shows all its ads as before. You can start a new test from the campaign page.',
        ],
        ctaLabel: 'Open the campaign',
      },
    }),
  }),
  'experiment.traffic_reversed': define<{
    experimentName: string;
    campaignName: string;
    campaignId: string;
    /** The test had a winner (else it ended without one). */
    winnerFound: boolean;
  }>({
    label: 'A/B test traffic found invalid',
    category: 'campaigns',
    emailRequired: false,
    audience: ['advertiser'],
    build: (data) => ({
      title: `Some traffic of "${data.experimentName}" was invalid`,
      body: 'Part of the traffic behind this result was later found invalid and removed.',
      link: `/advertiser/campaigns/${data.campaignId}`,
      level: 'warning',
      email: {
        paragraphs: [
          `Part of the traffic behind the result of your A/B test "${data.experimentName}" in "${data.campaignName}" was later found to be invalid and was removed from your reports.`,
          data.winnerFound
            ? 'The winner was picked with that traffic included, so it may be less certain than it looked. You can start a new test to check it.'
            : 'The test ended without a winner; the numbers on the campaign page no longer include that traffic.',
        ],
        ctaLabel: 'See the numbers',
      },
    }),
  }),
  'admin.ad_review_needed': define<{ count: number; advertiser: string }>({
    label: 'Ads waiting for review',
    category: 'campaigns',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: `${data.count.toString()} ad${data.count === 1 ? '' : 's'} waiting for review`,
      body: `From ${data.advertiser}`,
      link: '/admin/ads',
      level: 'info',
      email: {
        paragraphs: [
          `${data.advertiser} sent ${data.count.toString()} ad${data.count === 1 ? '' : 's'} for review.`,
        ],
        ctaLabel: 'Review ads',
      },
    }),
  }),
  'account.under_review': define<{ role: string }>({
    label: 'Profile sent for review',
    category: 'account',
    emailRequired: false,
    audience: CUSTOMERS,
    build: () => ({
      title: 'Your profile is under review',
      body: 'We usually review new accounts within 1 working day.',
      link: '/pending',
      level: 'info',
      email: {
        paragraphs: [
          'Thanks for completing your profile. Our team usually reviews new accounts within 1 working day, and we will email you as soon as it is done.',
        ],
      },
    }),
  }),
  'account.approved': define<{ role: string }>({
    label: 'Account approved',
    category: 'account',
    emailRequired: true,
    audience: CUSTOMERS,
    build: (data) => ({
      title: 'Your account is approved',
      body:
        data.role === 'publisher'
          ? 'Add your first website to start earning.'
          : 'Add funds and create your first campaign.',
      link: '/',
      level: 'success',
      email: {
        paragraphs: [
          'Good news: your Adspherio account has been approved.',
          data.role === 'publisher'
            ? 'Next, add your website and verify that you own it. Each website is reviewed before ads run on it.'
            : 'Next, add funds to your wallet and create your first campaign.',
        ],
        ctaLabel: 'Open Adspherio',
      },
    }),
  }),
  'account.rejected': define<{ reason: string; note?: string }>({
    label: 'Account not approved',
    category: 'account',
    emailRequired: true,
    audience: CUSTOMERS,
    build: (data) => ({
      title: 'Your account needs changes',
      body: data.note ? `${data.reason}: ${data.note}` : data.reason,
      link: '/rejected',
      level: 'error',
      email: {
        paragraphs: [
          'We could not approve your Adspherio account yet. You can fix the details and send it again.',
        ],
        details: [
          { label: 'Reason', value: data.reason },
          ...(data.note ? [{ label: 'Note', value: data.note }] : []),
        ],
        ctaLabel: 'Edit and resubmit',
      },
    }),
  }),
  'account.suspended': define<{ reason: string }>({
    label: 'Account suspended',
    category: 'account',
    emailRequired: true,
    audience: CUSTOMERS,
    build: (data) => ({
      title: 'Your account is suspended',
      body: data.reason,
      link: '/suspended',
      level: 'error',
      email: {
        paragraphs: [
          'Your Adspherio account has been suspended. While it is suspended, campaigns do not run and ads are not shown on your sites.',
        ],
        details: [{ label: 'Reason', value: data.reason }],
        notice: {
          tone: 'info',
          text: 'If you think this is a mistake, reply to this email or contact support.',
        },
      },
    }),
  }),
  'account.reactivated': define<Record<string, never>>({
    label: 'Account reactivated',
    category: 'account',
    emailRequired: true,
    audience: CUSTOMERS,
    build: () => ({
      title: 'Your account is active again',
      body: 'Everything paused by the suspension has been restored.',
      link: '/',
      level: 'success',
      email: {
        paragraphs: [
          'Your Adspherio account is active again. Campaigns and ads paused by the suspension have been restored.',
        ],
        ctaLabel: 'Open Adspherio',
      },
    }),
  }),
  'admin.approval_needed': define<{ name: string; role: string; userId: string }>({
    label: 'New account waiting for approval',
    category: 'account',
    emailRequired: false,
    audience: ['admin'],
    build: (data) => ({
      title: `New ${data.role} waiting for approval`,
      body: data.name,
      link: `/admin/users/${data.userId}`,
      level: 'info',
      email: {
        paragraphs: [
          `${data.name} completed their ${data.role} profile and is waiting for approval.`,
        ],
        ctaLabel: 'Review account',
      },
    }),
  }),
} as const;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export type NotificationData<T extends NotificationType> = Parameters<
  (typeof NOTIFICATION_TYPES)[T]['build']
>[0];

export function isNotificationType(type: string): type is NotificationType {
  return Object.hasOwn(NOTIFICATION_TYPES, type);
}
