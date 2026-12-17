# Data retention (SEC-02)

This page says what Adspherio stores, how long it is kept and what removes it. A lawyer should
check it with the privacy policy before launch. The periods follow Indian law: GST records are kept
for 72 months after the annual return is due (CGST Act s.36), books of account and TDS records for 8
years (Income Tax Act s.44AA and rule 6F), and personal data no longer than needed (DPDP Act 2023
s.8(7)).

## What is removed by itself

| Data                                     | Kept for                                      | Removed by                                                        |
| ---------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------- |
| Raw impressions, clicks and video events | 90 days (setting `rawEventRetentionDays`)     | MongoDB TTL index on `events.expiresAt`                           |
| Conversion events (no personal data)     | Same as raw events                            | MongoDB TTL index on `events.expiresAt`                           |
| Conversion hit log ("Test my setup")     | 30 days                                       | TTL index on `conversionHits.expiresAt`                           |
| Hourly and daily report totals           | Forever (no personal data)                    | Nothing                                                           |
| Page interest cache (Redis)              | 24 hours                                      | Redis expiry (`SET … EX 86400`) on `int:pg:<site>:<hash>`         |
| App install limits (Redis)               | 2 minutes to about 1 hour                     | Redis expiry on `srv:instreq:*` and `ipinst:*`                    |
| App location jump checks (Redis)         | 24 hours                                      | Redis expiry on `al:*`, `alj:*` and `ali:*`                       |
| App SDK version counts (Redis)           | 8 days (no personal data)                     | Redis expiry on `sdkv:*`                                          |
| Spend batches                            | 90 days                                       | TTL index on `spendBatches.createdAt`                             |
| AI usage log and AI review outcomes      | 180 days (no prompt, answer or personal data) | TTL index on `aiUsage.expiresAt` and `aiReviewOutcomes.expiresAt` |
| Sessions (refresh tokens)                | Until they expire (30 days at most)           | TTL index on `sessions.expiresAt`                                 |
| Email links (verify, reset, invite)      | Until they expire (1 hour to 7 days)          | TTL index on `authTokens.expiresAt`                               |
| In-app notifications                     | 180 days                                      | TTL index on `notifications.expiresAt`                            |
| Razorpay webhook copies                  | 90 days                                       | TTL index on `webhookEvents.expiresAt`                            |
| Report exports (CSV, Excel and PDF)      | Links work 24 hours; files gone in 2 days     | Storage lifecycle rule on `exports/`                              |
| Files of scheduled email reports         | Links work 7 days; files gone in 8 days       | Storage lifecycle rule on `scheduled-reports/`                    |
| Scheduled reports and their recipients   | Until deleted, unsubscribed or anonymised     | The user, the unsubscribe link, or **Remove personal data**       |
| Unconfirmed uploads                      | 1 day                                         | Storage lifecycle rule on `tmp/`                                  |
| Logs (Better Stack)                      | 30 days (set in Better Stack)                 | The log service                                                   |
| Error reports (Sentry)                   | 90 days (Sentry's plan limit)                 | Sentry                                                            |
| Database backups                         | 7 daily, 4 weekly, 12 monthly                 | MongoDB Atlas backup policy                                       |

IP addresses are never stored in events: they keep a keyed hash of the IP and of the browser.
Conversions hold no email, name or order contents: the order id is stored only as a keyed hash
(plan 12 C17).

## Interests belong to pages, not people (plan 14 I13)

Interest targeting (INT-01, INT-02) never builds or keeps a profile of a person:

- An interest comes from the website's categories, the publisher's own choice for the site or ad
  unit, or the topic of the page being shown, matched from its title, meta description and meta
  keywords with a fixed keyword list. No AI and no fetching of the page.
- The tag sends those three texts with the ad request (cut to 150, 300 and 200 characters). The ad
  server uses them in memory and drops them: they are never written to the database, Redis or a log.
- The page address the tag sends is the origin and path only (no query string or hash), for ad
  requests and events alike.
- Redis keeps, for 24 hours, only the interests a page matched, under the site id and a SHA-256 hash
  of its host and path. A 5-minute in-memory copy sits in front.
- Each impression's events store one interest of the page (`events.interest`), and the daily
  `statsInterestDaily` totals count impressions per interest. Nothing is kept per first-party id,
  IP address or browser, and no visitor is ever given an interest.

## Apps (plan 15 F7, F11)

The Android and iOS SDKs collect as little as they can:

- No advertising id (GAID, IDFA), no IDFV, no device model or maker, no contacts, files or app
  list. The full list of what the SDKs send, and why, is in `docs/sdk/privacy.md`.
- The install id is a random id the SDK makes on the phone. The server never stores it: only a
  keyed hash of it travels in the ad token and in the Redis keys above, which expire.
- Location only when the publisher turned on `shareLocation` and the app already has location
  permission. The phone rounds it before sending and the server rounds it again (2 decimals,
  about 1 km). The last rounded point and the time of the fix are kept in Redis under
  `al:<site>:<person>` (the person is a keyed hash of the install id) for 24 hours, only for the
  jump check; events store just the nearest pincode (`geoSource: device`), like IP-based
  locations.
- App events are ordinary raw events: the same 90 days, with `rooted` and `ipMismatch` flags.
- App keys are stored encrypted (`encryptField`); a revoked key stops working at once. Store
  details (name, developer, genre, our icon copy) are public store data, kept with the app.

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
- Their scheduled email reports and saved report views are deleted, and their address is taken off
  other people's scheduled reports.
- Advertiser: the contact person and phone are removed from the business profile and the website is
  cleared. The business name, address and GSTIN stay: invoices name the buyer.
- Publisher: the phone is removed; the KYC files are deleted from storage and the bank account,
  UPI ID and payout method are removed. The encrypted PAN and the last four characters stay for TDS.
- One audit log entry (`user.anonymise`) records who did it, when and why.

Ads, campaigns, websites and report totals stay; they no longer point to a named person.
