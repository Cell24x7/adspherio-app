# Plan 04: Money in (milestone M3)

**Covers:**

- WAL-01 to WAL-04 and WAL-07 from [phase-1-tasks.md](../phase-1-tasks.md)
- ADM-05, the platform settings: all groups, not only the money part, because the screen is the same
- the admin invoice list from ADM-07, which WAL-04 asks for

**Result:**

1. An advertiser adds funds with Razorpay (UPI, card, net banking).
2. The wallet is credited exactly once.
3. A GST invoice (PDF with the logo) is made and emailed.
4. The advertiser sees their balance, transactions and invoices.
5. Admins can credit or debit wallets, and edit every business rule with a change history.

**Written:** 2026-12-08. Razorpay test keys are added to `apps/api/.env` by the user. Until then, a local-only **test gateway** runs the same flow without Razorpay.

---

## Part A: Decisions

| #   | Decision               | This plan uses                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Ledger writes          | One service, `postLedgerEntries()`. In one MongoDB transaction it does three things: (1) checks the bucket rules, (2) inserts the entries with `balanceAfter`, (3) updates the cached wallet with `$inc` and a version bump. `withTransaction` retries write conflicts, so parallel writes stay correct. A repeated `idempotencyKey` returns the first result and writes nothing                               |
| M2  | Buckets                | `paid`, `promo` and `held` (refund holds). Available = paid + promo − held. The paid balance can never go below what is held. Spend uses promo credit first, then paid credit. Spend is capped at the available balance (never negative)                                                                                                                                                                       |
| M3  | Gateway                | Razorpay REST API over `fetch` (no SDK, easy to mock):<br>- orders are created with `amount` = credit + GST<br>- the checkout return is checked with HMAC (`order_id\|payment_id`)<br>- the payment is then fetched from Razorpay to confirm `captured` and the amount<br>- webhooks are checked with HMAC of the raw body, and repeats are skipped by event id (`webhookEvents`)                              |
| M4  | No keys yet            | `PAYMENTS_PROVIDER=razorpay` or `test`. `test` is allowed only when `APP_ENV` is local or test. It makes `order_test_…` ids, and the web app shows a "Test payment" dialog with Pay and Fail buttons. Both call the same capture and failure code that Razorpay uses                                                                                                                                           |
| M5  | Credit once            | The page return and the webhook both call `capturePayment()`. The ledger key `payment:<paymentId>` and the order status change in the same transaction make sure the second call does nothing                                                                                                                                                                                                                  |
| M6  | Invoice                | Made in the **same transaction** as the credit:<br>- the counter `invoice:<FY>` gives a gap-free number `ADS/2026-27/000001` (prefix from settings)<br>- seller details are copied from the settings, buyer details from the advertiser profile<br>- place of supply = the buyer's state: same state → CGST+SGST, otherwise IGST<br>- the SAC code comes from the settings<br>- the amount is written in words |
| M7  | Invoice PDF            | **pdfkit**, with the PNG logo and the Inter font (so ₹ prints). Made by a `billing` queue job after the payment. The job saves the PDF in the private bucket, then emails the receipt with the PDF attached (the email job reads the attachment from storage). Downloads use a 5-minute signed link, and a missing PDF is made on demand                                                                       |
| M8  | Payments need settings | Top-ups are refused until the company invoice details are complete: legal name, address, GSTIN, state and SAC code. No invoice, no payment. The local demo seed fills in clearly fake company details                                                                                                                                                                                                          |
| M9  | Settings (ADM-05)      | Zod schemas per group in shared (`business`, `company`, `fraud`). A save sends the version it started from; a newer version answers 409. The setting and a `settingsHistory` row are written in one transaction. Services read the settings through a 30-second cache, which a save clears                                                                                                                     |
| M10 | Support contact        | `company.supportEmail` / `supportPhone` in the settings, with the env values as fallback. Email footers and the web footer (`GET /api/v1/public/config`) use them                                                                                                                                                                                                                                              |
| M11 | Admin adjustments      | Kinds:<br>- **promotional**: promo credit<br>- **goodwill**: promo credit, not refundable<br>- **correction**: credit or debit, paid or promo<br>A reason is required. Adjustments are audit logged and never get an invoice                                                                                                                                                                                   |
| M12 | Credit notes           | Number series `ADS-CN/<FY>/…` and the PDF are built now (`issueCreditNote`); WAL-06 (refunds, M8) calls them                                                                                                                                                                                                                                                                                                   |

## Part B: Steps

**Batch 1: API**

1. Env:
   - `PAYMENTS_PROVIDER`
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` (required when the provider is `razorpay`)
   - in staging and production the provider must be `razorpay`
2. Shared:
   - `settings.ts` schemas
   - wallet, payment and invoice schemas
   - ledger type labels
3. `modules/settings`: the service with a cache, the admin routes (get, update, history) and `GET /public/config`.
4. `modules/wallet`:
   - the ledger service (post, spend, credit, debit)
   - wallet summary, transactions (filters, CSV)
   - the low-balance alert amount
   - admin adjustments
5. `modules/payments`:
   - the Razorpay client and the test gateway
   - create order, verify return, webhook, order status
6. `modules/billing`:
   - the invoice and credit note services
   - the PDF renderer
   - the `invoice.deliver` job
   - advertiser and admin invoice lists and downloads
7. Email: a `payment_receipt` template, with attachments in the email job and both providers.
8. Tests:
   - parallel ledger writes keep balance = sum
   - idempotency
   - no negative balance
   - order → verify → credit once (also with the webhook arriving twice)
   - signatures
   - gap-free invoice numbers, and CGST/SGST against IGST
   - the PDF is a real PDF
   - settings conflicts and history
   - adjustments

**Batch 2: Web**

1. Wallet page:
   - balance cards and today's reserve
   - Add funds: minimum, quick amounts, the GST breakdown, then Razorpay Checkout or the test dialog
   - the payment status page (pending, success, failed)
   - transactions with filters and CSV
   - invoices with download
   - the low-balance alert
2. Admin:
   - wallet adjustments on the user detail page
   - the settings page (business, company and support, fraud) with history
   - the invoice list
3. The footer reads the support contact from `/public/config`.

## Part C: Done checks

- Local, with the test gateway: an advertiser adds ₹1,000.
  - They pay ₹1,180.
  - The wallet shows ₹1,000.
  - An invoice with the next number, and the right CGST+SGST or IGST, is in Mailpit with the PDF.
  - The PDF opens and shows the logo, the details and the amount in words.
- Paying twice for the same order, or replaying the webhook, never credits twice (tests).
- 50 parallel ledger writes leave balance = ledger sum (test).
- CI green on `main`.

---

## Changes found while building (2026-12-08)

| Planned                               | Actual                                                                                                     | Why                                                                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Inter for PDFs from Fontsource        | **Inter 4.1 TTF** in `apps/api/assets/fonts` (from `inter-ui`, converted from WOFF2, OFL licence included) | Fontsource splits Inter into subsets (₹ and A–Z are in different files), and pdfkit cannot subset WOFF2 fonts  |
| GST from the settings at capture time | **GST split fixed on the payment order** when it is created                                                | The invoice must match what was paid, even if the GST rate or company state changes before the payment arrives |
| —                                     | `maxTopupPaise` setting (default ₹10 lakh)                                                                 | A ceiling per payment for risk and gateway limits                                                              |
| —                                     | `POST /advertiser/wallet/topups/quote`                                                                     | The add-funds dialog shows the exact GST split (CGST+SGST or IGST) from the server before paying               |
| Webhook dedupe only                   | **The dedupe row is removed when handling fails**                                                          | Razorpay retries a failed delivery; a kept row would silently drop it                                          |
| A repeated adjustment is idempotent   | **…and is not audited again**                                                                              | The audit log must show one row per real change (found by a test)                                              |
| PDF footer at the page bottom         | **Bottom margin lifted for the footer**                                                                    | pdfkit added a second page (found in the local run); a test now checks the PDF has one page                    |
| Support contact from env              | **Settings first, env as fallback**, in emails (`brandFromSettings`) and the web footer (`/public/config`) | ADM-05 support item                                                                                            |

## Verified on the local stack (2026-12-08)

- `db:reset` → demo advertiser adds ₹1,000 with the test gateway:
  - the quote shows CGST ₹90 and SGST ₹90 (₹1,180 to pay)
  - the payment is captured and the wallet goes up by exactly ₹1,000
  - invoice `ADS/2026-27/000001` is made
  - Mailpit has the receipt email with `Invoice-ADS-2026-27-000001.pdf` attached
  - the PDF downloads through a signed link and shows the logo, both parties, SAC 998365, CGST and SGST, the total and the amount in words
- Browser screenshots: wallet, add funds with the GST breakdown, test payment, payment success, platform settings, invoices.
