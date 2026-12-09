# Plan 10: Money out (milestone M8)

**Covers:** from [phase-1-tasks.md](../phase-1-tasks.md):

- WAL-06 (advertiser refunds)
- PAY-01 (earnings stages), PAY-02 (KYC), PAY-03 (payout method), PAY-04 (monthly payouts)
- PAY-05 (payout history, statements)
- ADM-07 (finance centre)

**Result:**

- Publishers do KYC and get paid every month by bank or UPI, minus TDS, with statements.
- Advertisers get unused paid balance back.
- Admins run all of it from one finance centre.

**Written:** 2026-12-08.

The models (`refunds`, `kyc`, `payouts`, `payoutBatches`, `publisherEarnings`) and the settings
(payout threshold, payout day, earnings hold days, TDS) exist since DB-01 and ADM-05.

---

## Part A: Decisions

| #   | Decision                 | This plan uses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Refund request (WAL-06)  | An advertiser asks for up to their refundable balance (paid − held), with a reason; one open refund at a time. The amount is moved to the `held` bucket at once (`refund_hold`), so it cannot be spent; the wallet checks run (campaigns may pause). Admins are notified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| P2  | Refund decision          | **Reject** (reason): the hold is released. **Approve** with a method: <br>- **Razorpay:** the amount is spread over the advertiser's captured payments, newest first, never more than each payment's credit minus what earlier refunds took. Each part refunds the credit **plus its GST** (the credit note reverses the GST). The test gateway processes refunds at once; Razorpay refunds finish on the `refund.processed` webhook (or by checking the refund).<br>- **Manual bank transfer:** the admin marks it completed with a UTR.<br>On completion: `refund_debit` (paid −) and `refund_hold_release` (held −), one credit note per invoice, emails. A failed refund releases the hold. Statuses: requested → approved → processing → completed / rejected / failed |
| P3  | Earnings stages (PAY-01) | Daily job (02:00 IST): a month's `estimated` rows become `finalised` once the month has ended and `earningsHoldDays` have passed. `finalEarningPaise` = (estimate − invalid deduction) rounded down to paise. Finalised rows become `available`, or `on_hold` when the publisher's earnings are held. Releasing a hold makes them available; setting one holds available rows not yet in a payout                                                                                                                                                                                                                                                                                                                                                                           |
| P4  | KYC (PAY-02, PAY-03)     | The publisher submits:<br>- PAN (format checked) and the name on it<br>- GSTIN (optional)<br>- bank: holder, account number twice, IFSC, with bank and branch from the free Razorpay IFSC API when reachable<br>- UPI ID<br>- the preferred method<br>- PAN card and bank proof uploads (private bucket)<br>The address is the one in the publisher profile. PAN, account and UPI are encrypted with only the last characters shown. Admins see a queue, open documents with 5-minute links (each view audit logged), and approve or reject with a reason. Changing bank or UPI details sends KYC back to review. Penny-drop checks are left for later                                                                                                                      |
| P5  | Payouts (PAY-04)         | Daily job: on `payoutDayOfMonth` it creates that month's batch. Each publisher qualifies with:<br>- available earnings ≥ threshold<br>- approved KYC<br>- no earnings hold<br>gross = sum of available rows; TDS = gross × `tdsBps` (0 while not set, with a warning on the batch); net = gross − TDS. The rows are linked to the payout. Admins approve, hold, reject (rows go back to available), export the bank CSV (full account numbers, audit logged; approved → processing), mark paid with a UTR (rows → paid) or failed (rows back to available). Below the threshold, earnings carry forward                                                                                                                                                                     |
| P6  | Statements (PAY-05)      | PDF per payout (period, gross, TDS, net, method, UTR) and a monthly earnings statement (per site per day), both with the logo, made on request and kept in the private bucket. Publishers can download a TDS summary per financial year (CSV). Emails: payout paid, failed, on hold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| P7  | Finance centre (ADM-07)  | One admin page with tabs, each with filters and CSV export: payments and top-ups, the ledger of all wallets, invoices and credit notes (the M3 list), refunds, KYC queue, payouts, reconciliation results                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Part B: Steps

**Batch 1: API**

1. Gateway refunds (Razorpay and test), refund service and routes, webhook completion.
2. Earnings stages job and hold handling.
3. KYC service and routes (publisher and admin), IFSC lookup.
4. Payout job, batch, admin actions, bank CSV, statements, TDS summary.
5. Finance centre lists and exports.
6. Tests.

**Batch 2: Web**

1. Advertiser: refund request and status on the wallet page.
2. Publisher: KYC page, payout method, payouts and statements page; balances on the home page.
3. Admin: finance centre with all tabs and actions.

## Part C: Done checks

- A refund through the test gateway completes with ledger entries and a credit note; a rejected one releases the hold.
- A month of earnings is finalised, paid out (minus TDS) and marked paid with a UTR; a failed payout returns the money.
- KYC rules (approved first, re-review on bank change) hold.
- `pnpm lint`, `typecheck`, `test`, `build` and CI pass.

## Changes found while building

| #   | Change                                                                                                                                                  | Why                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | One refund in progress per advertiser at a time                                                                                                         | Keeps holds, allocations and credit notes simple and easy to check                               |
| 2   | `paymentOrders.refundedPaise` counts the credit refunded (without GST); the Razorpay refund is that credit plus its GST, which the credit note reverses | GST was paid on the credit, so it goes back with it                                              |
| 3   | If a Razorpay refund fails after another part of it was processed, the hold is released and an error is logged for an admin to settle by hand           | Rare with one payment per refund; reversing a processed Razorpay refund is not possible          |
| 4   | KYC uses the address in the publisher profile; there is no separate KYC address                                                                         | The profile address is already checked at signup approval                                        |
| 5   | Penny-drop bank checks are not built                                                                                                                    | They need RazorpayX; admins check the uploaded bank proof                                        |
| 6   | Admins can reveal the full PAN (audit logged); account numbers appear only in the bank CSV (audit logged)                                               | Needed to check the PAN card and to make the transfer                                            |
| 7   | Earnings go from estimated straight to available or on hold; the `finalised` stage is not stored separately                                             | Finalising and releasing happen in the same daily run; a separate stage would only last a moment |
| 8   | A payout is labelled with the month it is paid in and covers all available earnings, whatever their months (listed as periods)                          | Carried-forward balances join the next payout naturally                                          |
| 9   | While the TDS rate is not set, payouts withhold nothing and the batch shows "TDS rate not set"                                                          | The rate must come from the CA; the warning keeps it visible                                     |
| 10  | Statements are made on request and not stored; `payouts.statement` stays unused                                                                         | They are cheap to make and always show the latest status                                         |
| 11  | The bank file is a generic CSV (beneficiary, account or UPI, IFSC, amount, narration)                                                                   | Each bank's bulk-upload format differs; the columns are easy to map                              |
| 12  | The finance centre's invoices tab links to the existing invoices page                                                                                   | That page already has filters, downloads and resend                                              |
| 13  | `payoutBatches.createdBy` is optional (the job makes batches) and `tdsNotSet` was added                                                                 | See P5                                                                                           |
| 14  | `moneyout.test.ts` runs as its own Vitest project on Redis db 5                                                                                         | Same isolation as the other Redis-heavy test files                                               |
