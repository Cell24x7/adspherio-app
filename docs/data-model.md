# Adspherio data model

**Task:** DB-01, DB-02 (see [plan 02](plans/02-database-and-web-setup-plan.md))
**Code:**

- models: `apps/api/src/modules/<module>/<name>.model.ts`
- the full list: `apps/api/src/models.ts`
- shared field types: `apps/api/src/db/fields.ts`

This is the reference for every MongoDB collection: what it holds, how collections link, and which indexes it has. When a model changes, update this file in the same commit.

## Rules for every collection

| Rule            | Detail                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Names           | Collection names are camelCase plurals and set explicitly on each schema. Reference fields are `<thing>Id`                                                   |
| Money           | Whole numbers with the unit in the name: `…Paise` (₹1 = 100), `…Micros` (₹1 = 1,000,000, per-event costs) and `…Bps` (1% = 100). Validators reject fractions |
| Days and months | IST keys: `date: 'YYYY-MM-DD'` and `month: 'YYYY-MM'` (from `istDayKey` / `istMonthKey`). Timestamps are stored as UTC `Date`                                |
| Status changes  | Records with a status keep `statusHistory: [{ status, at, by, reason, note }]`                                                                               |
| Never edited    | `ledgerEntries`, `auditLogs` and `settingsHistory` throw on any update or delete through Mongoose. A fix is a new row                                        |
| Sensitive data  | KYC numbers are encrypted (AES-256-GCM, `…Enc` fields). Only the last 4 characters are kept readable. PAN gets a keyed hash (`pan.hash`) to find duplicates  |
| IP addresses    | Never stored raw. `ipHash` is an HMAC of the IP (`lib/crypto.hashIp`)                                                                                        |
| Public ids      | Sites and ad units have a random `publicId` used in the ad tag. Database ids never appear on publisher pages                                                 |
| Query operators | `sanitizeFilter` is on: write `{ _id: trusted({ $in: ids }) }` (from `mongoose`) when a filter needs an operator                                             |
| Indexes         | Declared next to each schema. Locally Mongoose builds them; in staging and production `migrate` creates missing ones and never drops any                     |

## How the collections link

```mermaid
erDiagram
  users ||--o| advertiserProfiles : "advertiser"
  users ||--o| publisherProfiles : "publisher"
  users ||--o| kyc : "publisher"
  users ||--o{ sessions : "logins"
  users ||--o{ authTokens : "email links"
  users ||--o{ notifications : ""
  users ||--o| wallets : "advertiser"
  wallets ||--o{ ledgerEntries : ""
  users ||--o{ paymentOrders : "advertiser"
  paymentOrders ||--o| invoices : ""
  invoices ||--o{ creditNotes : ""
  refunds ||--o{ creditNotes : ""
  users ||--o{ refunds : "advertiser"
  users ||--o{ sites : "publisher"
  sites ||--o{ adUnits : ""
  users ||--o{ campaigns : "advertiser"
  campaigns ||--o{ ads : ""
  ads ||--o{ events : ""
  adUnits ||--o{ events : ""
  events }o--|| statsHourly : "rolled up"
  events }o--|| statsDaily : "rolled up"
  sites ||--o{ publisherEarnings : "per day"
  payoutBatches ||--o{ payouts : "per month"
  payouts ||--o{ publisherEarnings : "pays"
  sites ||--o{ fraudAlerts : ""
```

`categories` are linked by `slug` (from sites, ads, campaign placement and advertiser industry). Geo data is linked by code:

- country: ISO code
- state: `INDIAN_STATES` code (campaign rules store `IN-MH`: country and state)
- city: city `code`, `gn-<GeoNames id>`
- pincode: the pincode itself

## Collections

### Accounts

| Collection           | Holds                                                                                                                                                                                                                                                                                                                 | Links                             | Indexes                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `users`              | Every login: email, password hash (argon2id, not selected by default), role, status, 2FA (encrypted secret and hashed backup codes), accepted Terms and Privacy (version and time), rejection and suspension (with the status to restore), lockout counters, `emailOptOuts` (notification types whose emails are off) | `approvedBy`, `invitedBy` → users | **unique** `email`; unique sparse `pendingEmail`; unique `isSuperAdmin` (only `true` rows, so one super admin); `role+status+createdAt` |
| `sessions`           | One row per refresh token. Each refresh rotates it: the old row is revoked as `rotated` and a new row joins the same `familyId` (one family = one login on one device, started at `familyStartedAt`). Device label, IP hash, expiry, revocation                                                                       | `userId` → users                  | **unique** `refreshTokenHash`; `userId+revokedAt+lastUsedAt`; `familyId`; **TTL** `expiresAt`                                           |
| `authTokens`         | Email verify, password reset, email change and admin invite links. Hashed, single use (`usedAt`)                                                                                                                                                                                                                      | `userId` → users                  | **unique** `tokenHash`; `userId+purpose+createdAt`; **TTL** `expiresAt`                                                                 |
| `advertiserProfiles` | Business name, contact, phone, address (its state decides the GST type), website, industry, optional GSTIN                                                                                                                                                                                                            | `userId` → users (1:1)            | **unique** `userId`; `gstin`; `businessName`                                                                                            |
| `publisherProfiles`  | Individual or business, name, phone, address, commission override, earnings hold, `sellerId` (12 characters, used in the ads.txt line)                                                                                                                                                                                | `userId` → users (1:1)            | **unique** `userId`; **unique sparse** `sellerId`; `displayName`                                                                        |
| `kyc`                | PAN (encrypted, last 4, keyed hash, name), bank account (encrypted), IFSC, UPI (encrypted, masked), documents in the private bucket, review                                                                                                                                                                           | `userId` → users (1:1)            | **unique** `userId`; `status+submittedAt` (review queue); sparse `pendingChange.submittedAt`; `pan.hash` (duplicate PAN check)          |

### Settings

| Collection        | Holds                                                                                                                  | Indexes                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `categories`      | Ad and site categories: slug, name, sensitive flag, active, order. Seeded by migration 001                             | **unique** `slug`; `active+sortOrder` |
| `settings`        | One document per group (`_id`: `business`, `company` or `fraud`), with `values` and `version`. Seeded by migration 002 | `_id`                                 |
| `settingsHistory` | One row per change: key, version, before, after, who. Never edited                                                     | **unique** `key+version`              |

### Money in

| Collection      | Holds                                                                                                                                                                                             | Links                                                                                  | Indexes                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `wallets`       | Cached buckets: `paidPaise`, `promoPaise` and `heldPaise` (refund holds). Available = paid + promo − held. Also the low-balance alert amount                                                      | `advertiserId` → users (1:1)                                                           | **unique** `advertiserId`                                                                                                                 |
| `ledgerEntries` | Every wallet change. `amountPaise` is signed and changes one bucket. Stores the balance after the entry. Never edited                                                                             | `walletId`, `advertiserId`, `reference` (payment order, spend batch, refund and so on) | **unique** `idempotencyKey`; `advertiserId+createdAt`; `advertiserId+type+createdAt`; `walletId+createdAt`; `reference.type+reference.id` |
| `paymentOrders` | Razorpay (or local test gateway) order and payment: credit, GST, total, the GST split fixed at creation (`gst`: rate, type, CGST/SGST/IGST, state codes), status history, method, refunded amount | `advertiserId`; `ledgerEntryId`; `invoiceId`                                           | **unique** `receipt`, `razorpayOrderId`, `razorpayPaymentId` (sparse); `advertiserId+createdAt`; `status+createdAt`                       |
| `webhookEvents` | Razorpay webhook ids already processed (no payload)                                                                                                                                               |                                                                                        | **unique** `provider+eventId`; **TTL** `expiresAt` (90 days)                                                                              |
| `invoices`      | GST invoice per top-up: number, financial year, seller and buyer copies, place of supply, lines with SAC code, CGST/SGST/IGST, total, amount in words, PDF                                        | `advertiserId`; `paymentOrderId` (1:1)                                                 | **unique** `number`, `paymentOrderId`; `advertiserId+issuedAt`; `issuedAt`                                                                |
| `creditNotes`   | GST credit note per refund. Same tax fields as invoices                                                                                                                                           | `invoiceId`, `refundId`, `advertiserId`                                                | **unique** `number`; `advertiserId+issuedAt`; `invoiceId`; `refundId`                                                                     |
| `counters`      | Gap-free number series, for example `invoice:2026-27`. Incremented in the same transaction as the invoice                                                                                         |                                                                                        | `_id`                                                                                                                                     |
| `refunds`       | Refund request, status history, Razorpay allocations or a manual bank reference, and the hold and debit ledger entries                                                                            | `advertiserId`; payment orders; credit notes                                           | `advertiserId+createdAt`; `status+createdAt`; `allocations.razorpayRefundId`                                                              |

### Publisher side

| Collection | Holds                                                                                                                                                                                                                  | Links                   | Indexes                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `sites`    | Domain (normalised), name, categories, language, status history, verification (method, token, checks), ads.txt state, category rules, blocked advertiser domains, rejection, block (reason, when, by), last impression | `publisherId` → users   | **unique** `publisherId+domain`, `publicId`; `publisherId+createdAt`; `status+createdAt` (approval queue); `domain`; `status+primaryCategory` |
| `adUnits`  | Format, sizes, placement label, no-fill behaviour, status, last impression                                                                                                                                             | `siteId`, `publisherId` | **unique** `publicId`; `siteId+status+createdAt`; `publisherId+createdAt`                                                                     |

### Advertiser side

| Collection  | Holds                                                                                                                                                                                                                                                                                                                                  | Links                                       | Indexes                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `campaigns` | Format, pricing model, bid (paise per pricing unit), total and daily budget (bid, budgets and start may be empty in drafts), cached spend, pacing, schedule, placement (with excluded site categories), targeting (geo include and exclude, devices, OS, languages, day parts, frequency cap), wizard step, admin hold, status history | `advertiserId`; `placement.siteIds` → sites | `advertiserId+status+createdAt`; `advertiserId+createdAt`; `status+schedule.startAt`; `status+schedule.endAt`          |
| `ads`       | Banner images per size (with the size key), or video (file, poster, 720p copy, processing state, skip rule, CTA, companion banner); landing URL and domain; category; policy version; review; `pendingChange` (edits to an approved ad waiting for review); admin hold; status history                                                 | `campaignId`, `advertiserId`                | `campaignId+status`; `advertiserId+createdAt`; `status+submittedAt` (review queue); sparse `pendingChange.submittedAt` |

### Geo master data

| Collection     | Holds                                                                                                                                               | Indexes                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `geoCountries` | 249 countries (ISO code, English name). Migration 003                                                                                               | **unique** `code`; `nameLower` (typeahead)                                                             |
| `geoStates`    | The 36 Indian states and UTs with GST codes (migration 003); other countries from GeoNames (`geo:import`)                                           | **unique** `countryCode+code`; `countryCode+nameLower`                                                 |
| `geoCities`    | Cities with a centre point and population: world cities over 15,000 people and Indian places over 1,000 (`geo:import`); the demo seed adds 8 metros | **unique** `code`; `countryCode+stateCode+nameLower`; `countryCode+nameLower`; **2dsphere** `location` |
| `geoPincodes`  | Indian pincodes with district, nearest city (within 25 km) and centre point (`geo:import`)                                                          | **unique** `pincode`; `stateCode+district`; `cityCode`; **2dsphere** `location`                        |

### Traffic and reports

| Collection    | Holds                                                                                                                                                                                                   | Indexes                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events`      | Raw events (rendered, viewable, click, video quartiles, view…) with ids, pricing model, billable flag, cost in micros, invalid reason, geo, device, OS, language, IP and user agent hashes, page domain | **TTL** `expiresAt` (each event carries its own expiry, default 90 days); **unique sparse** `dedupeKey` (one bill per event); `impressionId+type`; `campaignId+at`; `siteId+at`; `adUnitId+at`; `invalidReason+at`; `ipHash+at` |
| `statsHourly` | Totals per UTC hour × ad × ad unit × country × state × device: requests, impressions, viewable, clicks, video counts, invalid counts, spend and publisher revenue in micros. Kept forever               | **unique** `hour+adId+adUnitId+countryCode+stateCode+device`; `advertiserId+hour`; `campaignId+hour`; `publisherId+hour`; `siteId+hour`                                                                                         |
| `statsDaily`  | The same per IST day, plus city and OS. Kept forever. (Pincode reports read raw events, or a rollup added in TRK-04)                                                                                    | **unique** `date+adId+adUnitId+countryCode+stateCode+cityCode+device+os`; `advertiserId+date`; `campaignId+date`; `publisherId+date`; `siteId+date`; `date`                                                                     |

### Money out

| Collection          | Holds                                                                                                          | Links                               | Indexes                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `publisherEarnings` | Per site per IST day: gross revenue, commission used, estimated earning, invalid deduction, final paise, stage | `publisherId`, `siteId`, `payoutId` | **unique** `siteId+date`; `publisherId+month`; `publisherId+stage+date`; `month+stage`; `payoutId` |
| `payouts`           | Monthly payout: gross, TDS, net, method, masked destination, status history, UTR, statement PDF                | `publisherId`, `payoutBatchId`      | **unique** `publisherId+month`; `publisherId+createdAt`; `status+createdAt`; `payoutBatchId`       |
| `payoutBatches`     | All payouts of a month: status, totals, approver, export file                                                  |                                     | **unique** `month`; `status+createdAt`                                                             |

### Operations and safety

| Collection       | Holds                                                                                               | Indexes                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `notifications`  | In-app notifications: type, level, title, body, link, read time                                     | `userId+createdAt`; `userId+readAt+createdAt`; **TTL** `expiresAt` (180 days)                         |
| `emailLogs`      | Every email: template, recipient, subject, status, attempts, provider id, error (no body)           | `to+createdAt`                                                                                        |
| `auditLogs`      | Who did what: actor, action, target, changed fields (no secrets), IP hash, request id. Never edited | `targetType+targetId+createdAt`; `actorId+createdAt`; `action+createdAt`; `createdAt`                 |
| `blocklists`     | IPs, IP ranges (CIDR with hex start and end), user agents, domains; reason; active; optional expiry | **unique** `type+value`; `active+type`; `rangeStart+rangeEnd`                                         |
| `fraudAlerts`    | Spikes and anomalies per site, publisher or campaign: period, metrics, status                       | **unique** `type+siteId+periodStart`; `status+createdAt`; `siteId+createdAt`; `publisherId+createdAt` |
| `migrations`     | Applied migrations (`_id` = name, `appliedAt`, `durationMs`)                                        | `_id`                                                                                                 |
| `migrationLocks` | Lock for one migration run at a time                                                                | **TTL** `lockedAt` (10 minutes)                                                                       |

## Data retention

| Data                                       | Kept                                                                |
| ------------------------------------------ | ------------------------------------------------------------------- |
| Raw events                                 | `rawEventRetentionDays` from settings (default 90), via `expiresAt` |
| Hourly and daily stats                     | Forever                                                             |
| Sessions, auth tokens                      | Until they expire                                                   |
| Webhook ids                                | 90 days                                                             |
| Notifications                              | 180 days                                                            |
| Ledger, invoices, credit notes, audit logs | Forever (never deleted)                                             |
