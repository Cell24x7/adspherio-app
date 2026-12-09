# Data retention (SEC-02)

This page says what Adspherio stores, how long it is kept and what removes it. A lawyer should
check it with the privacy policy before launch. The periods follow Indian law: GST records are kept
for 72 months after the annual return is due (CGST Act s.36), books of account and TDS records for 8
years (Income Tax Act s.44AA and rule 6F), and personal data no longer than needed (DPDP Act 2023
s.8(7)).

## What is removed by itself

| Data                                     | Kept for                                  | Removed by                              |
| ---------------------------------------- | ----------------------------------------- | --------------------------------------- |
| Raw impressions, clicks and video events | 90 days (setting `rawEventRetentionDays`) | MongoDB TTL index on `events.expiresAt` |
| Hourly and daily report totals           | Forever (no personal data)                | Nothing                                 |
| Spend batches                            | 90 days                                   | TTL index on `spendBatches.createdAt`   |
| Sessions (refresh tokens)                | Until they expire (30 days at most)       | TTL index on `sessions.expiresAt`       |
| Email links (verify, reset, invite)      | Until they expire (1 hour to 7 days)      | TTL index on `authTokens.expiresAt`     |
| In-app notifications                     | 180 days                                  | TTL index on `notifications.expiresAt`  |
| Razorpay webhook copies                  | 90 days                                   | TTL index on `webhookEvents.expiresAt`  |
| Report exports (CSV and Excel files)     | Links work 24 hours; files gone in 2 days | Storage lifecycle rule on `exports/`    |
| Unconfirmed uploads                      | 1 day                                     | Storage lifecycle rule on `tmp/`        |
| Logs (Better Stack)                      | 30 days (set in Better Stack)             | The log service                         |
| Error reports (Sentry)                   | 90 days (Sentry's plan limit)             | Sentry                                  |
| Database backups                         | 7 daily, 4 weekly, 12 monthly             | MongoDB Atlas backup policy             |

IP addresses are never stored in events: they keep a keyed hash of the IP and of the browser.
The R2 buckets need the same lifecycle rules as `infra/s3/lifecycle-tmp.json` (launch checklist).

## What is kept for the law

| Data                                           | Kept for                         | Why                      |
| ---------------------------------------------- | -------------------------------- | ------------------------ |
| Invoices and credit notes (with buyer details) | 8 years after the financial year | GST and income tax       |
| Wallet ledger, payments and refunds            | 8 years after the financial year | Books of account         |
| Publisher earnings, payouts and TDS            | 8 years after the financial year | TDS (Form 26Q) and books |
| PAN (encrypted) of paid publishers             | 8 years after the last payout    | TDS records              |
| Audit log of admin actions                     | 8 years                          | Proof of what was done   |

These records are not removed when an account is closed or anonymised. A yearly job to remove
records older than 8 years is planned for Phase 2; nothing is that old before 2034.

## Deleting a person's data on request

The DPDP Act lets a person ask for their personal data to be corrected or deleted. In Phase 1 an
admin handles the request:

1. Check who is asking: the email must come from the account's address (or a call from its phone).
2. Settle the money: refund an advertiser's paid balance, finish open refunds; pay out or deduct a
   publisher's unpaid earnings and finish open payouts. The tool refuses until this is done.
3. Suspend the account (Admin → Users → the account → Suspend).
4. A super admin presses **Remove personal data**, writes the reason and types `ANONYMISE`.
5. Reply to the person within 30 days of the request saying what was removed and what the law makes
   us keep.

What **Remove personal data** does (`POST /api/v1/admin/users/:id/anonymise`):

- The user's name becomes "Deleted user", the email `deleted-<id>@anonymised.invalid`; the phone,
  pending email, 2FA, signup tags and email settings are removed and the password is replaced by one
  nobody knows. The account stays suspended and can never be reactivated.
- Every session and email link is ended; every in-app notification is deleted.
- Advertiser: the contact person and phone are removed from the business profile and the website is
  cleared. The business name, address and GSTIN stay: invoices name the buyer.
- Publisher: the phone is removed; the KYC files are deleted from storage and the bank account,
  UPI ID and payout method are removed. The encrypted PAN and the last four characters stay for TDS.
- One audit log entry (`user.anonymise`) records who did it, when and why.

Ads, campaigns, websites and report totals stay; they no longer point to a named person.
