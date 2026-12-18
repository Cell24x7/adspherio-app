# Launch checklist (QA-05)

Everything between "the code is done" and "real advertisers pay real money". Work top to bottom;
each step says who does it. **Owner** means the business owner: accounts, money, legal and anything
that needs your identity or a card. **Dev** means whoever runs the code (Claude or a developer).
Never paste keys or passwords into a chat: put them straight into the service that needs them.

Details live in the other runbooks: [deploy and rollback](deploy-and-rollback.md),
[GitHub setup](github-setup.md), [backup and restore](backup-and-restore.md); retention in
[data retention](../data-retention.md); load numbers in [load/README.md](../../load/README.md).

## 1. Accounts (Owner)

- [ ] Domain `adspherio.com` on Cloudflare (DNS, Pages, R2)
- [ ] Render (API, worker, Key Value Redis), region Singapore or closest to Mumbai
- [ ] MongoDB Atlas: production cluster M10+ in AWS Mumbai, and a small staging cluster
- [ ] Razorpay: business KYC done, live mode on; test keys for staging
- [ ] Email sending: Resend (or another SMTP provider) with the `adspherio.com` domain
- [ ] Sentry (API, worker, web), Better Stack (logs and uptime)
- [ ] MaxMind GeoLite2 licence key (free) for IP locations
- [ ] A password manager for the keys, with `DATA_ENCRYPTION_KEY` kept separately

## 2. Company details (Owner)

- [ ] Registered business name, address, GSTIN and PAN on Platform settings → Company (they
      print on every invoice)
- [ ] TAN for TDS on publisher payouts; who files Form 26Q each quarter
- [ ] Grievance Officer's name, email and address (DPDP Act and IT Rules) on the website
- [ ] Support email and phone (`SUPPORT_EMAIL`, `SUPPORT_PHONE`, `VITE_SUPPORT_*`)
- [ ] A lawyer has read the Terms, Privacy, Refund, Publisher, Ad Content and Cookie policies;
      changes made; the versions in `packages/shared/src/constants/legal.ts` and the website's
      `site-facts.ts` updated together
- [ ] Refund policy: decide whether unrecoverable gateway charges are deducted (marked "to be
      confirmed" on the website)

## 3. Infrastructure (Dev, with the owner's accounts)

- [ ] DNS: `app.` (Pages), `api.` and `ads.` (Render), `cdn.` (R2), staging copies; HTTPS on all
- [ ] Render services from `apps/api/Dockerfile`: `api` (`API_ROLE=app`), `ads` (`API_ROLE=ads`,
      can scale on its own), `worker`; pre-deploy `node dist/migrate.js`; health check `/ready`
- [ ] Secrets set on each service (see deploy runbook): `DATA_ENCRYPTION_KEY`,
      `JWT_ACCESS_SECRET`, `AD_TOKEN_SECRET` (different `pnpm gen:secret` values per environment),
      `METRICS_TOKEN`, Razorpay keys and webhook secret, email key, Sentry DSNs
- [ ] `TRUST_PROXY=1` behind Render (one more if Cloudflare proxies `api.` too), then check an
      ad request's logged IP is the visitor's and not the proxy's; `AUTH_COOKIE_SECURE=true`
- [ ] R2 buckets `public` and `private` with the CORS rules of `infra/s3/cors.json` and the
      lifecycle rules of `infra/s3/lifecycle-tmp.json` (`tmp/` 1 day, `exports/` 2 days,
      `scheduled-reports/` 8 days)
- [ ] Email logo uploaded (`pnpm --filter @adspherio/api brand:upload`). The ad tag needs no upload: the ad server serves `/tag.js` and `/conv.js` from the API build; check `https://ads.adspherio.com/tag.js` opens
- [ ] Atlas backups as in the backup runbook; backup compliance policy on
- [ ] GitHub: branch protection, environments and deploy secrets (GitHub setup runbook)
- [ ] Website: Cloudflare Pages project for `adspherio-website` (`out/`), headers and
      `sellers.json` live

## 4. Email (Dev and Owner)

- [ ] SPF, DKIM and DMARC records for the sending domain; DMARC starts at `p=none`
- [ ] `pnpm --filter @adspherio/api email:test` to a Gmail and an Outlook address: lands in the
      inbox, logo shows, links open the app

## 5. Payments (Owner, then Dev)

- [ ] Razorpay webhook to `https://api.adspherio.com/api/v1/payments/webhooks/razorpay` with
      `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`
- [ ] A ₹1 live top-up and a ₹1 refund on production: invoice and credit note emailed, ledger and
      Finance centre agree with the Razorpay dashboard

## 6. Data (Dev)

- [ ] `node dist/migrate.js` (indexes and migrations), `geo:import`, `geo:download-ip`
- [ ] Super admin: `db:seed:admin`, then sign in and turn on 2FA at once; other admins invited from
      Admin team, each with 2FA
- [ ] Platform settings reviewed: commission, minimum top-up, payout threshold and day, fraud
      limits, raw event retention

## 7. Checks on staging (Dev)

- [ ] `pnpm --filter @adspherio/e2e e2e` against staging (`E2E_WEB_URL`, `E2E_AD_SERVER_URL`)
- [ ] k6 at 200 requests per second against `ads.` staging: p95 under 50 ms
- [ ] The backup drill on the staging cluster: restore to a new cluster, `serving:rebuild`
- [ ] Lighthouse on staging `/login` and a dashboard (local numbers are in plan 11)
- [ ] The tag on Safari, Firefox, Edge and mobile Chrome and Safari

## 8. Monitoring (Dev)

- [ ] Uptime checks on `app`, `api/ready` and `ads/health`, alerting the owner by email
- [ ] Sentry alerts for new errors; Better Stack log drain from Render
- [ ] `/metrics` scraped (Grafana Cloud or Better Stack) with alerts on ad server p95, queue
      backlog and 5xx rate; `HEARTBEAT_URL` set for the worker

## 9. Soft launch (Owner)

- [ ] 2–3 real publisher sites and 1–2 real advertisers on staging for a few days: approvals,
      top-up, ads showing, reports, a test payout
- [ ] Then the same accounts on production with small budgets; watch the Finance centre's daily
      reconciliation for a week before announcing

## After launch

- First month close: earnings finalised on the 2nd at 02:00, payouts created on the payout day;
  check them in Finance → Payouts before approving
- Every three months: the backup drill; `pnpm audit`; rotate `METRICS_TOKEN`
