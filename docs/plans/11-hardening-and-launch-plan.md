# Plan 11: Hardening and launch (milestone M9)

**Covers:** from [phase-1-tasks.md](../phase-1-tasks.md):

- NTF-03 (all Phase 1 notifications)
- SEC-01 to SEC-04 (security, data protection, legal pages, backups)
- FND-09 to FND-11 (CI, deployment, monitoring)
- SRV-08 and QA-04 (load test, performance)
- QA-01 to QA-03 (unit, integration and end-to-end tests)
- QA-05 (launch checklist)

**Result:** everything that can be built and checked without the cloud accounts is done. The
cloud setup (batch 5B) and the launch day itself are written as step-by-step runbooks for the
owner, because they need the owner's accounts, domain and keys.

**Written:** 2026-12-08.

---

## Part A: Decisions

| #   | Decision                       | This plan uses                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Missing notifications (NTF-03) | Every event in NTF-03 maps to a notification type or an email template. The ones still missing are added:<br>- `account.welcome` (after email verification)<br>- `publishing.site_verified`<br>- `money.refund_requested` and `money.refund_approved` (advertiser)<br>- `money.wallet_adjusted`<br>- `payouts.earnings_hold` and `payouts.earnings_released`<br>- `admin.payouts_ready`<br>A test keeps the NTF-03 list and the types in step |
| H2  | Web security headers (SEC-01)  | The web app's Cloudflare `_headers` get:<br>- a Content Security Policy: scripts only from the app and Razorpay Checkout; frames from Razorpay; connections to the API and Sentry; images and media from the app, `data:`/`blob:` and the storage/CDN origins<br>- HSTS<br>- Permissions-Policy<br>The API already uses helmet                                                                                                                |
| H3  | Image re-encoding (SEC-01)     | Banner images and KYC images are decoded and written again with `sharp` (prebuilt binaries, no install script). This removes metadata and anything hidden after the image data. Animated GIFs stay animated; PDFs are only type-checked                                                                                                                                                                                                       |
| H4  | Dependency checks              | CI runs `pnpm audit --prod --audit-level high` (fails on high or critical); Dependabot already runs weekly                                                                                                                                                                                                                                                                                                                                    |
| H5  | Data protection (SEC-02)       | `docs/data-retention.md` lists every collection with its retention and how it is enforced (TTL indexes, jobs). An admin can **anonymise** a closed account: personal fields are replaced, sessions revoked, and money records are kept, as tax law asks. Refused while money is still owed either way. Audit logged                                                                                                                           |
| H6  | Legal pages (SEC-03)           | The drafts live on adspherio.com (website project). The app records the accepted versions. Missing pieces are added there: advertiser terms (part of the terms), publisher terms (publisher policy), refund policy, cookie / ad-tag notice. Marked "to be checked by a lawyer"                                                                                                                                                                |
| H7  | Backups (SEC-04)               | Atlas continuous backups (5B), plus `docs/runbooks/backup-and-restore.md` with a tested local `mongodump` / `mongorestore` drill. `serving:rebuild` rebuilds every Redis counter from MongoDB (spend, wallet, performance, unit requests), so Redis is never the only copy                                                                                                                                                                    |
| H8  | Split ad server (FND-10)       | `API_ROLE=all\|app\|ads`: `ads` mounts only `/ad/v1`, `/health` and `/tag.js`, so `ads.` can run and scale as its own service from the same image                                                                                                                                                                                                                                                                                             |
| H9  | Load test (SRV-08, QA-04)      | k6 scripts in `load/` for the ad request and the events endpoint. Target: 95% of ad requests under 50 ms at 200 requests per second per API instance. Run locally now; on staging after 5B                                                                                                                                                                                                                                                    |
| H10 | End-to-end test (QA-03)        | A Playwright project in `e2e/` (system Chrome, no browser download) runs the full happy path against the local stack: signup and approvals, a top-up, a campaign and ad review, a site and unit, the tag on the demo page, events and billing, reports, month close and a payout marked paid                                                                                                                                                  |
| H11 | Lighthouse (QA-04)             | Run on the built web app (`vite preview`) for the login page and a logged-in dashboard; scores written in the plan                                                                                                                                                                                                                                                                                                                            |
| H12 | Launch (QA-05, FND-10, FND-11) | `docs/runbooks/launch-checklist.md`: every step with who does it. The owner does the accounts, domains, keys, email DNS, Razorpay live mode and the first real sites and advertisers                                                                                                                                                                                                                                                          |

## Part B: Steps

**Batch 1: code**

1. Notifications (H1).
2. Headers, image re-encoding, audit in CI (H2–H4).
3. Anonymise account; retention doc (H5).
4. `serving:rebuild`; `API_ROLE` (H7, H8).
5. Tests.

**Batch 2: checks and runbooks**

1. k6 scripts and a local run (H9).
2. Playwright end-to-end (H10).
3. Lighthouse (H11).
4. Legal page additions on the website (H6).
5. Backup drill, launch checklist (H7, H12).

## Part C: Done checks

- Every NTF-03 event is covered (test).
- The CSP does not break checkout, uploads or the panels (browser check).
- k6 numbers, the Playwright run and the Lighthouse scores are written in this plan.
- `pnpm lint`, `typecheck`, `test`, `build` and CI pass.

## Results

**Load (H9, k6, local, one `API_ROLE=ads` process):** at 200 requests per second, ad requests
p95 4.8 ms, events p95 0.7 ms, 0 errors, every request filled. At 1,000 per second the ad request
p95 is 52 ms: one instance carries about five times the target. Details in `load/README.md`.

**End to end (H10, Playwright, local, about 4 minutes, 18 tests):**

- Main flow (`happy-path`): signup → email link → profile → admin approval (with 2FA) → top-up and
  GST invoice → the demo page shows a paid banner → the impression is billed by the minute job →
  reports and payouts open for both roles.
- Campaign (`campaign-review`): the wizard (bid, banner upload, budget, placement, targeting) →
  submit → the admin approves the ad → the campaign runs.
- Publisher (`publisher-journey`): signup and approval → add a website → meta-tag check (answered by
  a server in the test) → the admin approves the site → a banner unit and its code → month close: the
  admin makes the payouts, approves, marks paid with a UTR → the publisher sees it paid. The finished
  month's earnings and the KYC are written to the database (a month cannot pass in a test; both are
  covered by the API tests).
- Ad tag (`ad-tag-browsers`, QA-02): banner and video, with their events, in Chrome, Firefox, Safari
  (WebKit), Android Chrome and iPhone Safari sizes. Edge runs where it is installed.

**Lighthouse (H11, built app with the production headers, Lighthouse 12):**

| Page                 | Device  | Performance | Accessibility | Best practices | SEO  |
| -------------------- | ------- | ----------- | ------------- | -------------- | ---- |
| `/login`             | Mobile  | 85          | 100           | 96             | 100  |
| `/login`             | Desktop | 98          | 100           | 96             | 100  |
| `/advertiser` (home) | Mobile  | 80          | 100           | 96             | 66\* |
| `/advertiser` (home) | Desktop | 99          | 100           | 96             | 66\* |

\* The panel is kept out of search engines on purpose (`robots.txt`). Best practices loses 4 on
`/login` for the expected 401 of the session check when nobody is logged in. Home measured after
the follow-ups below (layout shift 0, was 0.25; main script 221 kB gzipped, was 278 kB).

**Backup drill (H7):** 2.6 MB dump, restored in 3 s, 44 of 44 collections equal, then
`serving:rebuild` on an empty Redis.

## Changes found while building

| #   | Change                                                                                                                                                                          | Why                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `serving:rebuild` rebuilds the money counters (wallet, total spend, today's spend) and leaves the performance and unit-request counters alone                                   | Those two are statistics: a lost value only resets the expected-rate estimate and one day's fill-rate count. Money counters are what could let a budget be spent twice     |
| 2   | `API_ROLE=ads` also drops the payment webhooks and the job dashboard; `/tag.js` stays local-only                                                                                | Webhooks and the dashboard belong to the app service; the CDN serves the tag everywhere else                                                                               |
| 3   | `pnpm-workspace.yaml` overrides `unzipper` to `^0.12.4`                                                                                                                         | `exceljs` pinned a version with a high Zip Slip advisory (GHSA-2756-j7rr-9464); the two moderate ones left (`uuid`, `glob` inside exceljs) are not reachable from our code |
| 4   | Anonymising needs a super admin, a reason and the word `ANONYMISE`, and the account must be suspended or rejected first; an anonymised account cannot be reactivated or changed | It cannot be undone, so it takes a deliberate step                                                                                                                         |
| 5   | Report exports now also get a storage lifecycle rule (`exports/`, 2 days)                                                                                                       | The download link stopped after 24 hours but the file itself was never deleted                                                                                             |
| 6   | KYC files are sniffed for their real type before they are accepted; phone photos are turned the right way up when re-encoded                                                    | Before, the stored content type was trusted; the EXIF orientation is lost with the rest of the metadata                                                                    |
| 7   | `migrations.test.ts` gets a 120 s start-up hook like the other files                                                                                                            | With one more test file the in-memory replica set sometimes took over 10 s to start in a full run                                                                          |
| 8   | The dashboard mounts its content afresh when the numbers arrive                                                                                                                 | The alerts arrive with the numbers and go above them; new elements in place of the skeletons do not count as a layout shift (CLS 0.25 → 0)                                 |
| 9   | The Sentry SDK loads on its own after start-up, only when a DSN is set; errors before that are kept and sent once it loads                                                      | It was a quarter of the main script (278 → 221 kB gzipped). Our own error boundary replaces Sentry's                                                                       |
| 10  | The site directory shows approximate daily impressions: valid ad requests a day over the last 30 full days, rounded to two figures, after 3 days of data                        | It was always empty (CMP-07)                                                                                                                                               |
| 11  | The demo seed uploads real files for the demo ads (banners drawn with sharp, a 15-second video)                                                                                 | The demo ads pointed at files that did not exist, so the video ad never played on the demo page                                                                            |
| 12  | Dropdown labels in the ad editor, campaign placement and the admin site and ad pages are linked to their fields                                                                 | Screen readers did not name those fields (found by the end-to-end test)                                                                                                    |
