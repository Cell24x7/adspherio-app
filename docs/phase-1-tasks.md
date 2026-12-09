# Adspherio: Phase 1 (Core) Task Breakdown

**Source:** `Adspherio Product Overview.pdf` (pages 1–8)
**Phase 1 in the PDF:** 3 roles, wallet, banner & video ads, website ad code, location targeting, live reports, fraud filters.

This file also covers everything those features need to work end to end: accounts, approvals, payments, invoices, KYC, payouts, notifications, security, testing and deployment.

## How to use this file

1. Pick one task by its ID (for example `WAL-02`).
2. Make a detailed step-by-step plan for that task.
3. Write the prompt and build it.
4. Tick the checkboxes. A task is finished only when its **Done when** line is true.

**Size** is a rough estimate for one developer: **S** = up to 1 day, **M** = 2–3 days, **L** = 4+ days.
**Needs** lists the tasks that must be finished first.

## Contents

0. [Scope and decisions to confirm](#0-scope-and-decisions-to-confirm)
1. [FND: Foundation and DevOps](#1-fnd-foundation-and-devops)
2. [SHR: Shared package](#2-shr-shared-package)
3. [DB: Data model](#3-db-data-model)
4. [AUTH: Authentication and accounts](#4-auth-authentication-and-accounts)
5. [UI: Frontend foundation and design system](#5-ui-frontend-foundation-and-design-system)
6. [ACC: Advertiser and publisher onboarding](#6-acc-advertiser-and-publisher-onboarding)
7. [WAL: Wallet, payments, invoices, refunds](#7-wal-wallet-payments-invoices-refunds)
8. [PUB: Publisher websites and ad units](#8-pub-publisher-websites-and-ad-units)
9. [CRE: Ad creatives (banner and video)](#9-cre-ad-creatives-banner-and-video)
10. [CMP: Campaigns](#10-cmp-campaigns)
11. [GEO: Location data and location targeting](#11-geo-location-data-and-location-targeting)
12. [TGT: Other targeting](#12-tgt-other-targeting)
13. [REV: Ad review and brand safety](#13-rev-ad-review-and-brand-safety)
14. [TAG: Publisher ad tag (website code)](#14-tag-publisher-ad-tag-website-code)
15. [SRV: Ad server](#15-srv-ad-server)
16. [TRK: Event tracking and billing pipeline](#16-trk-event-tracking-and-billing-pipeline)
17. [FRD: Fraud filters](#17-frd-fraud-filters)
18. [RPT: Reports and dashboards](#18-rpt-reports-and-dashboards)
19. [PAY: Publisher earnings, KYC and payouts](#19-pay-publisher-earnings-kyc-and-payouts)
20. [ADM: Admin panel](#20-adm-admin-panel)
21. [NTF: Notifications](#21-ntf-notifications)
22. [SEC: Security, privacy and legal](#22-sec-security-privacy-and-legal)
23. [QA: Testing and launch](#23-qa-testing-and-launch)
24. [Build order (milestones)](#24-build-order-milestones)
25. [PDF coverage check](#25-pdf-coverage-check)

---

## 0. Scope and decisions to confirm

### 0.1 Features the PDF does not assign to a phase: recommended placement

These are mentioned in the PDF but not listed in any roadmap row. This table shows where each one is placed in this file. If you want any of them moved, change it here before starting.

| Feature                                                 | Recommendation                                                                                                         | Reason                                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Device and OS targeting                                 | **Phase 1** (TGT-01)                                                                                                   | Cheap: comes from the browser's user agent                                  |
| Language targeting                                      | **Phase 1** (TGT-02)                                                                                                   | Cheap: comes from browser language                                          |
| Time and day targeting                                  | **Phase 1** (TGT-03)                                                                                                   | Cheap: a simple schedule check                                              |
| Frequency cap                                           | **Phase 1** (TGT-04)                                                                                                   | Stops one person seeing the same ad again and again                         |
| Viewability (count only seen ads)                       | **Phase 1** (TAG-05)                                                                                                   | CPM billing should be on ads that were actually seen                        |
| Video 25/50/75/100% reports                             | **Phase 1** (TAG-04, RPT-02)                                                                                           | The player sends these events anyway, and CPV billing needs them            |
| Notifications (email + in-app)                          | **Phase 1** (NTF)                                                                                                      | Low balance, approvals and payouts cannot work without them                 |
| Two-factor login (2FA)                                  | **Phase 1** (AUTH-04)                                                                                                  | Money is involved; mandatory for admins                                     |
| Refunds                                                 | **Phase 1** (WAL-06)                                                                                                   | Wallet money must be refundable                                             |
| Admin team members                                      | **Phase 1: basic** (AUTH-06): extra admin accounts with full access. **Later:** Finance, Support and Ad Reviewer roles | The PDF says these roles "can be added later"                               |
| Report download                                         | **Phase 1:** CSV/Excel (RPT-06). **Phase 2:** PDF reports and daily/weekly email reports                               | "Advanced reports" is in Phase 2                                            |
| Interest targeting                                      | **Phase 2**                                                                                                            | Needs audience data we do not have yet                                      |
| Conversion tracking                                     | **Phase 2**                                                                                                            | Part of "advanced reports"                                                  |
| Native ads                                              | **Phase 2**                                                                                                            | Phase 1 lists only banner and video                                         |
| Interstitial ads                                        | **Phase 2**                                                                                                            | These are app ads, so they need the mobile SDK                              |
| Publisher mobile apps                                   | **Phase 2**                                                                                                            | The mobile SDK is Phase 2. Phase 1 supports websites only                   |
| Video before/during content (pre-roll, mid-roll)        | **Phase 2** (needs VAST support in publisher video players)                                                            | Phase 1 video plays inside the ad slot on the page (in-content / outstream) |
| Support tickets, referral program, multi-language panel | **Later**                                                                                                              | Not core. Phase 1 shows a support email and phone number                    |

### 0.2 Technical decisions to confirm (adds to PDF page 6)

| Topic                                 | Recommendation                                                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo tool                         | pnpm workspaces + Turborepo                                                                                                              |
| Cache, counters, queues               | **Redis + BullMQ**. Needed for budget counters, frequency cap, rate limits and background jobs                                           |
| Payment gateway                       | **Razorpay** (UPI, cards, net banking, webhooks, refunds)                                                                                |
| Publisher payouts                     | Phase 1: admin pays by bank or UPI manually and records the UTR. Later: automate with RazorpayX Payouts                                  |
| File storage                          | S3-compatible storage (Cloudflare R2 or AWS S3) + CDN. MinIO for local development                                                       |
| Email                                 | AWS SES or Resend. Mailpit for local development                                                                                         |
| Geo-IP database                       | MaxMind GeoLite2 City (free, needs an account, updated weekly)                                                                           |
| Maps (radius targeting)               | Leaflet + OpenStreetMap (free)                                                                                                           |
| Hosting                               | MongoDB Atlas (replica set, backups), managed Redis, API on a container host (Render, Railway, AWS ECS or similar), web and tag on a CDN |
| Error tracking                        | Sentry                                                                                                                                   |
| Testing                               | Vitest (unit), Supertest + mongodb-memory-server (API), Playwright (end to end), k6 (load)                                               |
| PDF generation (invoices, statements) | Server-side (pdfkit or Puppeteer)                                                                                                        |
| Excel export                          | exceljs                                                                                                                                  |

### 0.3 Business rules to fill in

All of these can be changed later from admin settings (ADM-05). The values below are suggested starting values to confirm.

| Rule                                     | Suggested default                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------- |
| Platform commission                      | 30% (publisher gets 70%). Can be overridden per publisher                             |
| GST on wallet top-up                     | 18%, charged on top of the credit amount (₹1,000 credit = ₹1,180 paid)                |
| Minimum wallet top-up                    | ₹500                                                                                  |
| Minimum campaign total budget            | ₹1,000                                                                                |
| Minimum daily budget                     | ₹200                                                                                  |
| Floor prices                             | Banner CPM ₹15, Banner CPC ₹2, Video CPM ₹40, CPV ₹0.50                               |
| What counts as a video view (CPV)        | 10 seconds watched, or the full video if shorter                                      |
| Viewable impression                      | 50% of the ad on screen for 1 second (banner) or 2 seconds of continuous play (video) |
| Daily budget reset                       | 00:00 IST                                                                             |
| Timezone and currency                    | Asia/Kolkata, INR                                                                     |
| Payout threshold                         | ₹1,000                                                                                |
| Payout cycle                             | Monthly. Last month's earnings are paid by the 21st                                   |
| Earnings hold for invalid-traffic review | Until month close + 15 days                                                           |
| TDS on publisher payouts                 | As per law: **confirm with your CA**                                                  |
| Invoice SAC code and GST details         | **Confirm with your CA**                                                              |
| Banner file limit                        | 150 KB. JPG, PNG, GIF, WebP                                                           |
| Video file limit                         | 30 MB, maximum 60 seconds, MP4 (H.264) or WebM                                        |
| Raw event retention                      | 90 days. Hourly and daily totals are kept forever                                     |

---

## 1. FND: Foundation and DevOps

### FND-01 · Monorepo setup · S

- [x] pnpm workspaces + Turborepo
- [x] Folders: `apps/api`, `apps/web`, `packages/shared`, `packages/ad-tag`
- [x] Root scripts: `dev`, `build`, `lint`, `typecheck`, `test`, `format`
- [x] Node LTS version pinned (`.nvmrc` and `engines`)
- [x] `.gitignore` covers `node_modules`, builds, `.env*` (but not `.env.example`) and OS files
- [x] Move `adspherio-logo.svg` to a brand assets folder
- [x] README with how to run locally

**Done when:** one command starts the API and web app together.

### FND-02 · TypeScript, lint and format · S · Needs: FND-01

- [x] Shared strict `tsconfig` base and path aliases
- [x] ESLint and Prettier for all packages
- [x] Husky + lint-staged pre-commit hook

**Done when:** lint and typecheck pass on all packages, and the commit hook runs.

### FND-03 · Environment config · S · Needs: FND-01

- [x] `.env.example` for each app, listing every variable
- [x] API config loader validated with Zod; the app refuses to start if a variable is missing
- [x] Web uses `VITE_` variables only for public values
- [x] Separate dev, staging and production settings
- [x] No secrets in git

**Done when:** a missing variable gives a clear error at startup.

### FND-04 · Local infrastructure · S · Needs: FND-01

- [x] Docker Compose with:
  - [x] MongoDB **as a replica set** (needed for transactions)
  - [x] Redis
  - [x] S3-compatible local storage (RustFS; MinIO images are no longer public)
  - [x] Mailpit (catches emails locally)
- [x] One command to start and one to reset

**Done when:** a new developer can run everything locally in under 10 minutes.

### FND-05 · API skeleton · M · Needs: FND-02, FND-03, FND-04

- [x] Express + TypeScript, grouped by module (routes → controller → service → model)
- [x] Middleware: helmet, CORS allowlist, compression, body size limits, cookie-parser, request ID, pino logging
- [x] Zod validation middleware using schemas from `packages/shared`
- [x] One standard error format and a central error handler; 404 handler
- [x] Standard success and pagination response format
- [x] `/api/v1` versioning
- [x] `/health` and `/ready` endpoints
- [x] Mongoose connection with retry
- [x] Graceful shutdown
- [x] Correct client IP behind proxy or CDN (trust proxy settings)

**Done when:** a sample endpoint works with validation, logging and the standard error format.

### FND-06 · Background jobs and scheduler · M · Needs: FND-05

- [x] BullMQ queues on Redis
- [x] Separate worker process (its own entry point)
- [x] Repeatable cron jobs, run in IST
- [x] Retries with backoff; failed jobs are kept for checking
- [x] Admin-only job dashboard (Bull Board). For now: basic auth, never on in production; AUTH-05 switches it to the admin role

**Done when:** a test job and a test cron job run and retry correctly.

### FND-07 · File storage · S · Needs: FND-05

- [x] S3-compatible client (R2, S3 or MinIO)
- [x] Presigned upload URLs, so the browser uploads directly to storage
- [x] **Public** bucket behind the CDN for approved creatives (bucket and `PUBLIC_ASSETS_URL` done; the R2 CDN domain is set up in FND-10)
- [x] **Private** bucket for KYC documents (short-lived signed URLs only)
- [x] File type and size checks before and after upload (plus a magic-bytes check; full content checks in SEC-01)

**Done when:** an image uploads directly from the browser and opens from the CDN URL.

### FND-08 · Email service · S · Needs: FND-06

- [x] Provider adapter (SES or Resend; Mailpit in dev)
- [x] Branded HTML email layout: logo, brand colours, footer with support contact
- [x] Emails are sent through a queue with retries
- [x] Every sent email is logged (type, recipient, status)

**Done when:** a test email arrives with the branded layout.

### FND-09 · CI pipeline · S · Needs: FND-02

- [x] GitHub Actions on every pull request: install, lint, typecheck, test, build (plus format check, gitleaks secret scan, Dependabot)
- [x] Ad tag size check (fails if over budget, see TAG-01)

**Done when:** a pull request shows green or red checks.

### FND-10 · Deployment (staging and production) · M · Needs: FND-05

- [ ] Domains:
  - [ ] `app.` (web)
  - [ ] `api.` (API)
  - [ ] `ads.` (ad server and tracking)
  - [ ] `cdn.` (tag and creatives)
- [ ] HTTPS everywhere
- [ ] MongoDB Atlas (replica set, automatic backups) and managed Redis
- [x] Deploy pipeline for staging and production (code: `deploy.yml`, `apps/api/Dockerfile`, Pages `_headers`; Render hooks and Pages are connected in 5B)
- [ ] Secrets set on the host
- [x] Ad server can be scaled separately from the main API (M9: `API_ROLE=ads` runs the ad server as its own service from the same image)

**Done when:** staging is live and auto-deploys from the main branch.

### FND-11 · Monitoring and alerts · S · Needs: FND-10

- [x] Sentry for the API, worker and web (code; the DSNs are set in 5B)
- [ ] Uptime checks on `app`, `api` and `ads`
- [ ] Central logs
- [ ] Metrics: ad server response time, queue backlog, error rate (code done: `/metrics` with HTTP and queue metrics; Grafana scrape in 5B; ad server latency in SRV-01)
- [ ] Alerts by email or Slack

**Done when:** a test error and a test downtime both send an alert.

---

## 2. SHR: Shared package

### SHR-01 · Shared types and enums · S · Needs: FND-01

- [x] Roles: admin, advertiser, publisher
- [x] Statuses:
  - [x] Account
  - [x] Site
  - [x] Ad unit
  - [x] Campaign
  - [x] Ad
  - [x] KYC
  - [x] Payment
  - [x] Refund
  - [x] Payout
- [x] Ad formats, pricing models (CPM, CPC, CPV), event types, ledger entry types, invalid traffic reasons, rejection reason codes

### SHR-02 · Zod schemas · M · Needs: SHR-01

Foundation and common schemas here; module schemas are created inside each module's task (decision D14 in plan 01).

- [x] Common field schemas: email, password, phone, pincode, GSTIN (with checksum), PAN, IFSC, UPI, https URL, domain, paise, basis points, dates, date range
- [x] API success and error envelopes; pagination query and list response
- [x] TypeScript types generated from the schemas
- [x] Used by both the API (validation) and the web app (forms)
- [x] Rules for module schemas written down (`packages/shared/src/schemas/README.md`)

### SHR-03 · Constants and seed lists · S · Needs: SHR-01

- [x] Standard banner sizes:
  - [x] 300×250, 336×280
  - [x] 728×90, 970×90, 970×250, 468×60
  - [x] 320×50, 320×100
  - [x] 160×600, 300×600
- [x] Video rules: formats, maximum size and length, aspect ratios 16:9, 9:16 and 1:1
- [x] Category list: news, games, education, tech, sports, fashion, food, finance, health, entertainment, travel, automobile, real estate, jobs, shopping, and others
- [x] Sensitive categories: alcohol, gambling, dating, political, crypto, health and medicine
- [x] Indian states and UTs with GST state codes
- [x] Timezone constant `Asia/Kolkata`

### SHR-04 · Money and date utilities · S · Needs: SHR-01

- [x] Wallet amounts stored as **whole paise** (integers, never floats)
- [x] Per-event costs stored in **micro-rupees** (₹1 = 1,000,000), because a ₹15 CPM is 1.5 paise per impression
- [x] Clear rounding rules
- [x] ₹ formatting in Indian style (lakh, crore)
- [x] GST calculation helpers: CGST+SGST or IGST
- [x] IST date helpers: start and end of day or month, financial year (April–March)
- [x] Unit tests for all money maths

---

## 3. DB: Data model

### DB-01 · Schema design and models · M · Needs: FND-05, SHR-01

Write one schema document, then create a Mongoose model for each collection:

- [x] `users`: email, password hash, role, status, 2FA, terms accepted (version and time)
- [x] `sessions`: refresh tokens (hashed), device, IP, expiry
- [x] `advertiserProfiles`
- [x] `publisherProfiles`
- [x] `kyc`: PAN, bank details, UPI, documents (sensitive fields encrypted)
- [x] `categories`: name, slug, sensitive flag, active
- [x] `settings`: business rules, with change history
- [x] `wallets`: advertiser balance (cached)
- [x] `ledgerEntries`: never edited or deleted. Records credits, debits, reversals, adjustments and refunds
- [x] `paymentOrders`: Razorpay orders and payments
- [x] `invoices`, `creditNotes`
- [x] `refunds`
- [x] `sites`, `adUnits`
- [x] `campaigns`: budget, schedule, placement, targeting, bid, status history
- [x] `ads`: creatives, landing URL, category, review status and history
- [x] Geo master: `geoCountries`, `geoStates`, `geoCities`, `geoPincodes`
- [x] `events`: raw impressions, clicks and video events (deleted automatically after the retention period)
- [x] `statsHourly`, `statsDaily`: rollups
- [x] `publisherEarnings`: per site per day, with estimated and final amounts
- [x] `payouts`, `payoutBatches`
- [x] `notifications`, `emailLogs`
- [x] `auditLogs`
- [x] `blocklists`: IPs, IP ranges, user agents, domains
- [x] `fraudAlerts`

**Done when:** all models exist with types and their relations are documented ([data-model.md](data-model.md)).

### DB-02 · Indexes and data retention · S · Needs: DB-01

- [x] Indexes for every list, filter and report query
- [x] Automatic deletion (TTL index) on raw events
- [x] Unique indexes: email, invoice number, site domain per publisher, idempotency keys

### DB-03 · Migrations and seed data · S · Needs: DB-01

- [x] Migration tool (a small migrate-mongo-style runner, see plan 02 E7)
- [x] Seed data:
  - [x] First super admin (from env or CLI, never public signup)
  - [x] Categories
  - [x] Default settings
  - [x] Geo master data: countries and Indian states now; cities and pincodes in GEO-01
- [x] Demo seed for development: sample advertisers, publishers, sites, campaigns and events

---

## 4. AUTH: Authentication and accounts

### AUTH-01 · Signup · M · Needs: DB-01, FND-08

- [x] User chooses a role: Advertiser or Publisher
- [x] Fields: name, email, phone, password (strength rules), accept Terms and Privacy Policy (version and time saved)
- [x] Password hashed with argon2 or bcrypt
- [x] Email verification link: expires, single use, can be resent
- [x] Status after signup: `pending_email` → `pending_profile` → `pending_approval`

**Done when:** a new user can sign up, verify their email and reach the profile step.

### AUTH-02 · Login and sessions · M · Needs: AUTH-01

- [x] Email and password login
- [x] Short-lived access token (15 minutes) and a rotating refresh token in an httpOnly, Secure, SameSite cookie, stored hashed and revocable
- [x] Logout, and "log out of all devices"
- [x] Each account status gets the right screen:
  - [x] Not verified
  - [x] Pending approval
  - [x] Rejected (with reason)
  - [x] Suspended
- [x] Login rate limit, and temporary lockout after repeated wrong passwords
- [x] New-device login alert email

**Done when:** login, refresh, logout and lockout all work and are tested.

### AUTH-03 · Password reset and change · S · Needs: AUTH-02

- [x] "Forgot password" email with a link that expires and works once
- [x] Resetting the password logs out all sessions
- [x] Change password from settings (current password required)

### AUTH-04 · Two-factor login (2FA, TOTP) · M · Needs: AUTH-02

- [x] Turn on with a QR code (Google Authenticator and similar apps), confirm with a code
- [x] 10 one-time backup codes
- [x] Extra code step at login
- [x] Turning it off needs password and code
- [x] **Mandatory for admin accounts**
- [x] An admin can reset a user's 2FA (audit logged)

### AUTH-05 · Roles and access control · S · Needs: AUTH-02

- [x] Middleware: logged in, has role, account active
- [x] Ownership checks: users only see and change their own data (campaigns, sites, wallet, KYC)
- [x] Every endpoint lists which roles can use it
- [x] Tests: an advertiser cannot reach publisher or admin endpoints, and the other way round

### AUTH-06 · Admin accounts (basic team) · S · Needs: AUTH-04, AUTH-05

- [x] Super admin can invite more admins by email, and disable them
- [x] All admins have full access in Phase 1. Finance, Support and Ad Reviewer roles come later
- [x] 2FA forced on first login

### AUTH-07 · Account settings · S · Needs: AUTH-02

- [x] Edit name and phone
- [x] Change email (new email must be verified)
- [x] Change password
- [x] Manage 2FA
- [x] Active sessions list with "log out this device"
- [x] Notification preferences (NTF-01)

---

## 5. UI: Frontend foundation and design system

### UI-01 · Web app setup and theme · S · Needs: FND-01

- [x] React + Vite + TypeScript
- [x] React Router, TanStack Query
- [x] Tailwind theme tokens from the brand page:
  - [x] Colours: `brand-blue` #2563EB, `brand-navy` #0B1F3A, `brand-orange` #FF7A1A, light blue, background, border, muted text, success, warning, error, info
  - [x] Corner radius: 8px controls, 12px cards
  - [x] Fonts: Plus Jakarta Sans (headings), Inter (body), tabular numbers for figures
- [x] shadcn/ui set up with these tokens

### UI-02 · API client and login state · M · Needs: UI-01, AUTH-02

- [x] API client with base URL, cookies, and automatic token refresh on 401
- [x] Errors converted to one format and shown as toasts
- [x] Current-user query; route guards by role and account status
- [x] After login, each role goes to its own home page

### UI-03 · Layouts and system pages · M · Needs: UI-02

- [x] Auth layout: logo and centred card
- [x] Panel layout:
  - [x] Navy sidebar with the white logo, menu based on role, active item in blue
  - [x] Top bar: wallet balance (advertiser), earnings (publisher), notification bell, profile menu
  - [x] Breadcrumbs
  - [x] Mobile drawer menu
- [x] Pages:
  - [x] Pending approval
  - [x] Rejected
  - [x] Suspended
  - [x] 403, 404, 500
- [x] Footer with support email and phone (no support tickets in Phase 1)

### UI-04 · Component library · L · Needs: UI-01

**Form controls**

- [x] Button variants, Input, Textarea
- [x] Select, searchable multi-select, Combobox
- [x] Checkbox, Radio, Switch
- [x] Date picker, date-time picker
- [x] Date range picker with presets: today, yesterday, last 7 days, last 30 days, this month, last month, custom

**Data display**

- [x] DataTable: server-side pagination, sort, filters, search, row actions, loading skeleton, empty state
- [x] Stat card (KPI) with change versus the previous period
- [x] Status badge in the status colours
- [x] Chart wrappers (line, bar, area) in the brand chart order: blue, orange, navy

**Overlays and flows**

- [x] Modal, side sheet, confirm dialog
- [x] Tabs, step wizard
- [x] Toasts, empty states, skeletons

**Special**

- [x] File upload: drag and drop, progress, preview, errors
- [x] Code block with copy button (for the ad tag)
- [x] Money and number formatters (₹, lakh and crore)
- [x] Map picker with Leaflet (pin, radius circle, place search)

### UI-05 · Form standards · S · Needs: UI-04, SHR-02

- [x] React Hook Form + Zod resolver using the shared schemas
- [x] Field errors, and server errors shown against the right field
- [x] Warning before leaving a form with unsaved changes
- [x] Submit buttons are disabled while saving

### UI-06 · Logos, favicon and meta · S · Needs: UI-01

- [x] Logo files:
  - [x] Full colour SVG
  - [x] White version SVG
  - [x] Icon-only SVG
  - [x] PNG at 16, 32, 192 and 512 px
- [x] Favicon set and web app manifest
- [x] Page title for every route

---

## 6. ACC: Advertiser and publisher onboarding

### ACC-01 · Advertiser profile · S · Needs: AUTH-01, UI-05

- [x] Fields:
  - [x] Business or brand name, contact person, phone
  - [x] Full address, city, **state** (needed for GST), pincode
  - [x] Website, industry
  - [x] GSTIN (optional, format checked)
- [x] Submit for admin approval → `pending_approval`
- [x] If rejected, the advertiser can edit and resubmit

### ACC-02 · Publisher profile · S · Needs: AUTH-01, UI-05

- [x] Fields:
  - [x] Individual or business
  - [x] Name or business name, phone
  - [x] Address, state
- [x] Submit for admin approval
- [x] Each website is approved separately (PUB-03; the profile approval does not approve sites)
- [x] KYC is required before the first payout, not at signup (PAY-02; not asked at signup)

### ACC-03 · Approval status screens · S · Needs: ACC-01, ACC-02

- [x] Pending screen shows what is under review and roughly how long it takes
- [x] Rejected screen shows the reason and an "edit and resubmit" button
- [x] Email and in-app notification on approval or rejection (NTF)

---

## 7. WAL: Wallet, payments, invoices, refunds

### WAL-01 · Wallet ledger · M · Needs: DB-01, SHR-04

- [x] One wallet per advertiser
- [x] Ledger entries are never edited or deleted. Types:
  - [x] Top-up credit
  - [x] Ad spend debit
  - [x] Invalid-traffic reversal credit
  - [x] Refund debit
  - [x] Admin adjustment (credit or debit)
  - [x] Promotional credit
- [x] Balance equals the sum of entries. A cached balance is updated in the same MongoDB transaction as each entry
- [x] Idempotency keys, so the same entry is never written twice
- [x] Balance never goes negative (spend is capped in `spendFromWallet`; SRV-04 stops serving at zero)
- [x] Promotional and paid credit are tracked separately (only paid credit is refundable)

**Done when:** tests prove the balance always equals the ledger sum, even with parallel writes.

### WAL-02 · Razorpay integration · M · Needs: WAL-01

- [x] Create a Razorpay order for the top-up amount plus GST
- [x] Checkout with UPI, cards and net banking
- [x] Verify the payment signature on return
- [x] **Webhooks** (`payment.captured`, `payment.failed`, `refund.processed`): signature checked, safe to receive twice
- [x] The wallet is credited only once per payment, even if the page return and the webhook both arrive
- [x] Pending, failed and success screens
- [x] Razorpay test mode for development (plus a local `test` gateway that needs no keys)

### WAL-03 · Wallet page (advertiser) · S · Needs: WAL-02, UI-04

- [x] Current balance; amount reserved by running campaigns today (shown only: sum of their daily budgets, capped at the balance)
- [x] "Add funds":
  - [x] Minimum amount from settings
  - [x] Quick amount buttons
  - [x] GST breakdown shown before payment
- [x] Transaction history: filter by type and date, CSV export
- [x] Advertiser sets their own low-balance alert amount (the alert itself is sent by WAL-05)

### WAL-04 · GST invoices · M · Needs: WAL-02

- [x] One invoice for every successful top-up
- [x] Invoice number series per financial year, for example `ADS/2026-27/000123`, with no gaps
- [x] Company details from settings: name, address, GSTIN, state
- [x] Advertiser details: name, address, GSTIN if given
- [x] Place of supply:
  - [x] Same state: CGST 9% + SGST 9%
  - [x] Other state: IGST 18%
- [x] SAC code from settings (confirm with your CA)
- [x] Amount in words
- [x] PDF with the logo; download from the wallet page; attached to the payment email
- [x] **Credit note** when a refund is made (series, GST reversal and PDF built; WAL-06 refunds call `issueCreditNote`)
- [x] Admin can see and download all invoices (ADM-07: `/admin/invoices`)

### WAL-05 · Spend deduction and low balance · M · Needs: WAL-01, TRK-03

- [x] Ad spend is taken from the wallet in batches (TRK-03)
- [x] When the balance reaches zero:
  - [x] All the advertiser's campaigns → `paused_insufficient_funds`
  - [x] Ad server stops serving their ads at once (SRV-04)
- [x] After a top-up, those campaigns resume automatically
- [x] Low-balance alert email and in-app notification (once per threshold crossing, no spam)

### WAL-06 · Refunds · M · Needs: WAL-02, WAL-04

- [x] Advertiser requests a refund of unused **paid** balance, with a reason
- [x] Amount is held while waiting, so it cannot be spent
- [x] Admin approves or rejects with a reason
- [x] Refund to the original payment through Razorpay (split across payments if needed), or a manual bank refund with a reference
- [x] Ledger entry, credit note, emails
- [x] Statuses: requested → approved → processing → completed / rejected / failed

### WAL-07 · Admin wallet adjustments · S · Needs: WAL-01, ADM-08

- [x] Admin credits or debits a wallet; a reason is required
- [x] Types:
  - [x] Promotional credit (not refundable, no GST invoice)
  - [x] Goodwill
  - [x] Correction
- [x] Audit logged

---

## 8. PUB: Publisher websites and ad units

### PUB-01 · Add website · S · Needs: ACC-02

- [x] Fields:
  - [x] Domain (cleaned up: no `http`, no path, `www` handled)
  - [x] Site name
  - [x] Main category, optional second category
  - [x] Language
  - [x] Estimated monthly visitors
  - [x] Short description
- [x] Publishers can add many sites
- [x] Statuses: `pending_verification` → `verified` → `pending_approval` → `approved` / `rejected` / `blocked`

### PUB-02 · Prove site ownership · M · Needs: PUB-01

- [x] Three ways to verify:
  - [x] Meta tag in `<head>`
  - [x] HTML file at a given path
  - [x] DNS TXT record
- [x] "Verify now" button; the server checks the site with a time limit
- [x] Server-side request protection (SSRF): block private IPs, limit redirects
- [x] Re-check every week; warn the publisher if verification is lost
- [x] **ads.txt:**
  - [x] Show the line the publisher should add
  - [x] Checker shows a warning if it is missing

### PUB-03 · Website approval (admin) · S · Needs: PUB-02, ADM-02

- [x] Admin queue of verified sites waiting for approval
- [x] Admin sees site details and opens the site
- [x] Approve or reject with a reason code and note; can block a site later
- [x] Emails to the publisher

### PUB-04 · Ad units and tag code · M · Needs: PUB-03, TAG-01

- [x] Create an ad unit for a site:
  - [x] Name
  - [x] Format: banner or video
  - [x] Size: one fixed size or several sizes (responsive)
  - [x] Placement label: header, sidebar, in-content, footer
  - [x] When there is no ad: collapse the space, show the publisher's own fallback HTML, or leave blank
- [x] Active / paused
- [x] Code snippet: site script (once per page) + unit `div`, with copy buttons
- [x] Install guide: plain HTML and WordPress (TAG-08)
- [x] "Preview / test" link that shows a test ad, not billed (TAG-07; works before approval too)
- [x] Tag health: last impression time, and a "tag not detected yet" warning

### PUB-05 · Ad category controls · S · Needs: PUB-04, ADM-06

- [x] Per site: allow or block each ad category
- [x] **Sensitive categories are blocked by default**
- [x] Block specific advertiser domains (landing URL domains)
- [x] Applied in ad selection (SRV-01)

### PUB-06 · Publisher home dashboard · M · Needs: RPT-01

- [x] Estimated earnings for today, yesterday, last 7 days and this month
- [x] Impressions, clicks, CTR, eCPM, fill rate
- [x] Earnings chart; top sites and ad units
- [x] Balance: pending, available, on hold, paid (PAY-01)
- [x] Alerts: tag not detected, site verification lost, KYC needed before payout

---

## 9. CRE: Ad creatives (banner and video)

### CRE-01 · Banner ads · M · Needs: FND-07, SHR-03

- [x] Upload one image for each size the advertiser wants to run (from the standard sizes list)
- [x] JPG, PNG, GIF or WebP; file size limit; **exact size check**
- [x] Preview at real size
- [x] Landing URL: https and valid. Option to add UTM tags automatically
- [x] Alt text
- [x] Ad category (from the master list)
- [x] Ad policy checkbox (REV-02)

### CRE-02 · Video ads · L · Needs: FND-07, FND-06

- [x] MP4 (H.264) or WebM; size and length limits; 16:9, 9:16 or 1:1
- [x] Direct upload to storage with a progress bar
- [x] Background job:
  - [x] Check the file with ffprobe (codec, length, size)
  - [x] Make a **poster image**
  - [x] Optional: convert to 720p H.264
- [x] Skippable or non-skippable; for skippable, the skip button appears after N seconds (from settings)
- [x] Call-to-action button text, landing URL
- [x] Optional companion banner, shown if the video cannot play
- [x] Ad category, ad policy checkbox

### CRE-03 · Ads inside a campaign · S · Needs: CRE-01, CRE-02, CMP-01

- [x] A campaign can have several ads; they rotate evenly (SRV-02)
- [x] Each ad has its own status: draft → pending review → approved / rejected (reason shown)
- [x] Add, pause or remove an ad in a running campaign
- [x] **Editing an approved ad's image, video or landing URL sends it for review again.** The old approved version keeps running until the new one is approved

---

## 10. CMP: Campaigns

### CMP-01 · Campaign statuses · S · Needs: DB-01

- [x] Statuses:
  - [x] `draft`, `pending_review`, `rejected`, `scheduled`, `active`
  - [x] `paused` (by advertiser), `paused_by_admin`, `paused_insufficient_funds`
  - [x] `daily_budget_reached` (resumes the next day)
  - [x] `completed` (end date reached or total budget used), `stopped` (ended by advertiser)
- [x] One place in the code decides which status changes are allowed
- [x] Every change is recorded in history: who, when, why

### CMP-02 · Create campaign wizard · L · Needs: CMP-01, CRE-01, CRE-02, GEO-03, TGT-01–04, UI-04

- [x] **Step 1, Basics:**
  - [x] Campaign name
  - [x] Format: banner or video
  - [x] Pricing:
    - [x] Banner: CPM or CPC
    - [x] Video: CPM or CPV
  - [x] Bid (at least the floor price; suggested bid shown)
- [x] **Step 2, Ads:** upload or add ads (CRE)
- [x] **Step 3, Budget and schedule:**
  - [x] Total budget and daily budget (within settings limits; daily budget not above total)
  - [x] Start and end date and time in IST; end date optional
  - [x] Delivery: even through the day (default) or as fast as possible
- [x] **Step 4, Placement:**
  - [x] All sites, chosen categories, or specific sites (from the site directory, CMP-07)
  - [x] Exclude site categories (brand safety, REV-03)
- [x] **Step 5, Targeting:**
  - [x] Location (GEO-03)
  - [x] Device and OS (TGT-01)
  - [x] Language (TGT-02)
  - [x] Days and hours (TGT-03)
  - [x] Frequency cap (TGT-04)
- [x] **Step 6, Review:**
  - [x] Full summary
  - [x] **Estimated reach** (CMP-05) (M7: from the last 30 days of rollups, a range with notes; `reach.service.ts`)
  - [x] Wallet check: warning if balance is below the daily budget, with an "Add funds" link
  - [x] Submit
- [x] Saved as a draft at every step; can be resumed later
- [x] Each step is checked before moving on

### CMP-03 · Campaign list and detail · M · Needs: CMP-02, RPT-01

- [x] **List:**
  - [x] Columns: status, impressions, clicks, CTR, spend, budget-used bar, dates
  - [x] Filters, search, sort
- [x] **Detail:**
  - [x] KPIs and chart
  - [x] Ads with their review status
  - [x] Budget, placement and targeting summary
  - [x] Status history

### CMP-04 · Pause, resume, stop, edit, duplicate · M · Needs: CMP-02

- [x] Pause and resume at any time
- [x] Stop (final) → `stopped`
- [x] Edit budget: up or down, but never below what is already spent
- [x] Edit dates: extend or change the end date
- [x] Placement and targeting changes apply at once, without re-review
- [x] Ad image, video or landing URL changes → re-review (CRE-03)
- [x] Duplicate a campaign as a new draft

### CMP-05 · Estimated reach · M · Needs: TRK-04, GEO-04

- [x] API uses the last 30 days of traffic totals that match the chosen placement and targeting
- [x] Shows a range of people and of impressions per day
- [x] Combines with budget and bid to show expected impressions and clicks per day
- [x] Shows "not enough data yet" while the platform is new
- [x] Note that this is an estimate only

### CMP-06 · Campaign scheduled jobs · S · Needs: FND-06, CMP-01

- [x] Start campaigns automatically at their start time (`scheduled` → `active`)
- [x] End them at the end time (`completed`)
- [x] Reset daily budgets at 00:00 IST
- [x] Notifications: campaign started, daily budget reached, total budget finished, completed

### CMP-07 · Site directory for advertisers · S · Needs: PUB-03, RPT-01

- [x] List of approved, active sites: name, domain, category, approximate daily impressions (valid ad requests a day over the last 30 full days, after 3 days of data)
- [x] Search and filter by category
- [x] Used in CMP-02 step 4

---

## 11. GEO: Location data and location targeting

### GEO-01 · Location master data · M · Needs: DB-01

- [x] Data:
  - [x] Countries (ISO codes)
  - [x] States and regions (India in full; other countries from GeoNames)
  - [x] Cities
  - [x] **Indian pincodes with latitude and longitude** (India Post / data.gov.in)
- [x] Import scripts that can be run again, plus update steps
- [x] Search APIs (typeahead) for country, state, city and pincode

### GEO-02 · IP to location lookup · M · Needs: FND-05

- [x] MaxMind GeoLite2 City database (licence key; automatic weekly update)
- [x] IP → country, state, city, postal code, latitude and longitude, accuracy radius → our master data IDs
- [x] IPv4 and IPv6
- [x] Real client IP behind the CDN
- [x] Cache the lookups

### GEO-03 · Location targeting screen · M · Needs: GEO-01, UI-04

- [x] **Include:**
  - [x] Country, state and city: searchable multi-select
  - [x] Pincode: paste many at once, checked against master data, invalid ones listed
  - [x] Radius: map with place search, drop one or more pins, 1–50 km slider
- [x] **Exclude** list with the same levels (for example "All of India except Delhi")
- [x] Selections shown as chips with a summary
- [x] Contradictions blocked (for example excluding the only included area)
- [x] **Accuracy note** in the screen: pincode and radius targeting from an IP address is approximate (usually city level). Exact location comes with the mobile SDK in Phase 2

### GEO-04 · Location matching logic · M · Needs: GEO-02

- [x] Function: visitor's location + campaign rules → match or no match
- [x] Exclude rules win over include rules
- [x] Radius check by distance on the map (haversine), using the visitor's latitude and longitude
- [x] Rules prepared in advance so the check is fast inside the ad server
- [x] Full unit tests, including edge cases (unknown location, missing fields)

---

## 12. TGT: Other targeting

### TGT-01 · Device and OS · S · Needs: FND-05

- [x] Read the user agent and client hints (ua-parser-js)
- [x] Device: mobile, tablet, desktop
- [x] OS: Android, iOS, Windows, Mac, other
- [x] Choices in the campaign targeting step, and checked in the ad server

### TGT-02 · Language · S · Needs: FND-05

- [x] From the browser language (sent by the tag) or the Accept-Language header
- [x] Choices: English, Hindi and other Indian languages

### TGT-03 · Days and hours · S · Needs: FND-05

- [x] 7-day × 24-hour grid in IST, with presets (for example "6 PM to 10 PM", "weekdays only")
- [x] Checked in the ad server

### TGT-04 · Frequency cap · M · Needs: FND-05

- [x] Maximum N impressions per person per day or per week, for each campaign
- [x] Person identified by a first-party ID stored by the tag; if not available, a hash of IP and user agent
- [x] Counters in Redis that expire automatically
- [x] Note: the ID is approximate because browsers limit cross-site storage

---

## 13. REV: Ad review and brand safety

### REV-01 · Ad review queue (admin) · M · Needs: CRE-03, ADM-02

- [x] Queue of pending ads, oldest first, showing how long each has waited
- [x] **Real preview:**
  - [x] Each banner size
  - [x] Video in the actual player
- [x] Landing URL check: opens, uses https. Optional Google Safe Browsing check (link check done; Safe Browsing not used: its free API is for non-commercial use only, plan 06 A8)
- [x] Advertiser details and the ad category they chose; admin can correct the category
- [x] **Approve** or **Reject** with reason codes:
  - [x] Misleading
  - [x] Prohibited content
  - [x] Broken link
  - [x] Low quality
  - [x] Wrong category
  - [x] Other
- [x] Optional note on any decision
- [x] Bulk approve
- [x] Re-review flow for edited ads (CRE-03)
- [x] Emails to the advertiser; audit log

### REV-02 · Ad content policy · S

- [x] Written policy:
  - [x] **Prohibited:** illegal products, adult content, weapons, drugs, hate, scams, fake claims
  - [x] **Restricted:** alcohol, gambling, dating, crypto, political, health
- [x] Shown as a checkbox at ad upload and as a public page (SEC-03)

### REV-03 · Brand safety rules · S · Needs: PUB-05, CMP-02

- [x] Publisher side: blocked categories and blocked advertiser domains (PUB-05)
- [x] Advertiser side: excluded site categories (CMP-02 step 4)
- [x] Sensitive-category ads run only on sites that allow them
- [x] Applied in SRV-01, with unit tests

---

## 14. TAG: Publisher ad tag (website code)

Plain TypeScript, no React. Lives in `packages/ad-tag`.

### TAG-01 · Loader script · M · Needs: FND-01

- [x] Code the publisher adds:
  ```html
  <script async src="https://cdn.adspherio.com/tag.js" data-site="SITE_ID"></script>
  <div class="adspherio-unit" data-unit="UNIT_ID"></div>
  ```
- [x] Finds all units on the page
- [x] Works on single-page sites: watches for new units, plus a manual `adspherio.push()` API
- [x] Lazy loading: requests an ad only when the unit comes near the screen
- [x] **Size under 15 KB gzipped** (checked in CI)
- [x] No dependencies
- [x] Errors are caught inside the tag so it never breaks the publisher's page
- [ ] Versioned builds; CDN cache rules; old versions stay available (versioned `tag.js` and `tag.<version>.js` done in M6; CDN cache rules come with 5B)

### TAG-02 · Ad request · S · Needs: TAG-01, SRV-01

- [x] Sends: site ID, unit ID, page URL, unit width, browser languages, frequency ID and bot signals; device hints come from the request headers (referrer, screen size and timezone are left out until a rule needs them, plan 07 change 16)
- [x] No ad → follows the unit's no-ad setting (collapse, fallback HTML or blank)
- [x] Timeout and one retry

### TAG-03 · Banner display · M · Needs: TAG-02

- [x] Ad shown inside a **sandboxed iframe** of the unit's size (protects the publisher's page)
- [x] For responsive units, picks the best size that fits
- [x] Small "Ad" label and an info icon linking to an "About this ad" page
- [x] Click opens the landing page in a new tab through the click-tracking link (SRV-06)

### TAG-04 · Video player · L · Needs: TAG-02, CRE-02

- [x] Plays inside the ad unit on the page (in-content / outstream)
- [x] Starts muted when at least 50% is on screen; pauses when scrolled away
- [x] Controls:
  - [x] Play and pause
  - [x] Mute and unmute
  - [x] Skip after N seconds (skippable ads only)
  - [x] Close
  - [x] Call-to-action button
- [x] Poster image while loading; companion banner if the video fails
- [x] Events sent:
  - [x] Start
  - [x] **25%, 50%, 75%, 100%**
  - [x] **View (CPV rule)**
  - [x] Skip, mute, unmute, click

### TAG-05 · Impression and viewability tracking · M · Needs: TAG-03, TAG-04

- [x] "Rendered" event when the ad is shown
- [x] "Viewable" event when 50% is on screen for 1 second (banner) or 2 seconds of continuous play (video), using IntersectionObserver
- [x] Events sent with `sendBeacon`, with a fallback
- [x] Each event sent once per ad view

### TAG-06 · Bot signals · S · Needs: TAG-02

- [x] Collects light signals: `navigator.webdriver`, signs of a headless browser, page visibility, whether there was any user interaction
- [x] Sent with events for fraud checks (FRD)

### TAG-07 · Test mode, debug and demo page · S · Needs: TAG-03, TAG-04

- [x] `?adspherio_test=1` shows a test ad that is never billed
- [x] Debug logs in the browser console when debug is on
- [x] Demo page in the repo with every unit type and size
- [x] Tested on Chrome, Safari, Firefox and Edge, and mobile Chrome and Safari (Playwright `ad-tag-browsers`: Chrome, Firefox, WebKit, Android Chrome and iPhone sizes; Edge where installed, it is Chromium; real phones on staging in the launch checklist)

### TAG-08 · Publisher install guide · S · Needs: PUB-04

- [x] In-panel help page:
  - [x] Steps for plain HTML
  - [x] Steps for WordPress (header code plugin)
  - [x] Single-page app notes
  - [x] Content Security Policy notes
  - [x] Common problems

---

## 15. SRV: Ad server

### SRV-01 · Ad decision endpoint · L · Needs: GEO-04, TGT-01–04, REV-03, SRV-03

- [x] Endpoint on the `ads.` domain
- [x] Checks that the site and unit are approved and active, and that **the page's domain matches the approved site**
- [x] The publisher's account is active (a suspended publisher gets no ads, ADM-02), and so is the advertiser's
- [x] Builds the request context: location, device, OS, language, IST time, frequency ID
- [x] **An ad is eligible only if all of these are true:**
  - [x] Ad is approved
  - [x] Campaign is active, today is within its dates, and the current hour is in its schedule
  - [x] Daily and total budget remain, and the advertiser's wallet balance is above zero
  - [x] Format and size match the unit
  - [x] Placement matches (all sites, category or specific site)
  - [x] Publisher's blocked categories and domains, and the advertiser's excluded categories, allow it
  - [x] Location include and exclude rules match
  - [x] Device, OS and language match
  - [x] Frequency cap not reached
- [x] Picks the winner (SRV-02) and returns the creative plus signed tokens (SRV-05)
- [x] No ad → no-fill response
- [x] **Speed target:** 95% of requests answered in under 50 ms (no database work while choosing an ad; measured by the SRV-08 load test in M9) (local k6 run: p95 4.8 ms at 200/s, `load/README.md`; repeat on staging in 5B)
- [x] Every request is counted, so fill rate can be reported

### SRV-02 · Ranking and pricing · M · Needs: SRV-01

- [x] All bids converted to one value per 1,000 impressions (eCPM):
  - [x] CPM: the bid itself
  - [x] CPC: bid × expected CTR × 1,000
  - [x] CPV: bid × expected view rate × 1,000
- [x] New campaigns use a starting CTR and view rate; these are updated from real results
- [x] Floor price per format and pricing model
- [x] Advertiser pays their own bid (first price)
- [x] Equal bids broken at random; ads inside a campaign rotate evenly

### SRV-03 · Ad server caching · M · Needs: FND-06

- [x] Eligible campaigns, sites and units kept in memory, refreshed on any change (Redis pub/sub) and every N seconds
- [x] No database queries while choosing an ad

### SRV-04 · Budget pacing and overspend guard · M · Needs: SRV-01

- [x] Redis counters: today's spend and total spend per campaign, and remaining wallet per advertiser
- [x] Even delivery: daily budget spread over the remaining hours of the day
- [x] Serving stops when a budget or the wallet is used up
- [x] **Advertisers are never charged more than their budget or balance.** Small over-delivery is shown but not billed
- [x] Counters can be rebuilt from MongoDB if Redis is lost

### SRV-05 · Signed event tokens · S · Needs: SRV-01

- [x] Each served ad gets a signed token (HMAC) containing: request ID, campaign, ad, unit, site, price, time, IP hash
- [x] Impression, click and video events are accepted only with a valid, unexpired token
- [x] Expiry: about 30 minutes for impressions, about 1 hour for clicks

### SRV-06 · Click redirect · S · Needs: SRV-05

- [x] Click link: checks the token → records the click → sends the browser to the landing URL (with UTM tags)
- [x] Redirects only to the landing URL stored for that ad (cannot be used as an open redirect)

### SRV-07 · House ads · S · Needs: SRV-01

- [x] When there is no paid ad and the publisher has no fallback: an Adspherio promo ad, for example "Advertise with Adspherio"
- [x] Never billed; counted separately

### SRV-08 · Load test · S · Needs: SRV-01, TRK-01

- [x] k6 scripts for the ad decision and tracking endpoints
- [ ] Target requests per second written down and met on staging (target written down and met locally; staging run after 5B)

---

## 16. TRK: Event tracking and billing pipeline

### TRK-01 · Event endpoints · M · Needs: SRV-05

- [x] Endpoints:
  - [x] Impression (rendered and viewable)
  - [x] Video events
  - [x] Click (SRV-06)
- [x] Accepts `sendBeacon`; responds at once (204) and puts the event on a queue
- [x] Rate limited; correct CORS settings

### TRK-02 · Event processor · L · Needs: TRK-01, FRD-01–04

- [x] Checks the token signature and expiry
- [x] **Duplicate check:** per token, at most one viewable impression, one click and one video view
- [x] Runs fraud checks (FRD) → marks the event valid, or invalid with a reason
- [x] Works out the charge for valid events:
  - [x] **CPM:** bid ÷ 1,000 per viewable impression
  - [x] **CPC:** bid per valid click
  - [x] **CPV:** bid per video view
  - [x] Capped at the remaining budget and wallet balance
- [x] Publisher earning = charge × (1 − commission). A per-publisher commission override is supported
- [x] Saves the raw event (IP hashed) and updates the live counters

### TRK-03 · Billing batches · M · Needs: TRK-02, WAL-01

- [x] Every minute: total charges per campaign → **one wallet debit entry per campaign per batch** (not one per event)
- [x] Publisher earnings added up per site per day
- [x] Each batch has an ID, so running it twice changes nothing
- [x] Exact money maths in micro-rupees, converted to paise for the ledger with a recorded rounding rule

### TRK-04 · Rollups for reports · M · Needs: TRK-02

- [x] Hourly and daily totals, by:
  - [x] Campaign, ad, advertiser
  - [x] Site, unit, publisher
  - [ ] Country, state, city, pincode (country, state and city are rolled up; pincode is not: IP lookups rarely know it, and the rows would grow a lot. Plan 09)
  - [x] Device, OS
  - [x] Hour of day, date
- [x] Measures:
  - [x] Requests, served, rendered, viewable
  - [x] Clicks, video starts, 25/50/75/100%, views
  - [x] Spend, publisher earnings, platform commission
  - [x] Invalid impressions and clicks
- [x] Delay of no more than 1–2 minutes (this is what makes reports "live")
- [x] Raw events deleted after the retention period; rollups kept forever

### TRK-05 · Daily reconciliation · S · Needs: TRK-03

- [x] Daily check:
  - [x] Billed events = wallet debits
  - [x] Wallet debits = publisher earnings + platform commission
  - [x] Razorpay payments = wallet top-up credits
- [x] Admin alert if anything does not match

---

## 17. FRD: Fraud filters

### FRD-01 · Bot filter · S · Needs: TAG-06

- [x] Known bot and crawler user-agent list (for example `isbot`); empty user agents
- [x] Headless-browser signals from the tag
- [x] Bots are not served ads, or their events are marked invalid

### FRD-02 · IP rules · M · Needs: GEO-02

- [x] Data-centre and hosting IP ranges (cloud providers) marked invalid
- [x] Admin blocklist for single IPs and IP ranges
- [x] Per-IP limits on ad requests and clicks (for example more than N clicks per hour → invalid)

### FRD-03 · Click checks · S · Needs: SRV-05

- [x] A click must have a valid impression token
- [x] Only one counted click per impression
- [x] A click less than 1 second after the ad appeared is invalid
- [x] Repeated clicks from the same IP on the same campaign within a time window are invalid
- [x] Alert when a site's CTR is unusually high

### FRD-04 · Domain and self-click checks · S · Needs: SRV-01

- [x] Page domain must match the approved site; otherwise no ad is served and events are invalid
- [x] Traffic from the publisher's own login IPs is not billed

### FRD-05 · Invalid traffic handling · S · Needs: TRK-02

- [x] Invalid events: not charged, not earned, shown separately in reports ("invalid clicks filtered") (M6 stores them with a reason; M7 reports show the "Invalid filtered" column and rate)
- [x] Fraud found after billing → reversal entries: credit back to the advertiser, deducted from the publisher's pending earnings
- [x] All fraud thresholds editable in settings (ADM-05)

### FRD-06 · Fraud dashboard (admin) · M · Needs: FRD-05, RPT-01

- [x] Invalid traffic % per site and per publisher, and a trend chart
- [x] Top suspicious IPs and sites
- [x] Alerts on sudden spikes
- [x] Actions:
  - [x] Block IP or range
  - [x] Pause site
  - [x] Hold publisher earnings
  - [x] Suspend publisher
  - [x] Every action is audit logged

---

## 18. RPT: Reports and dashboards

### RPT-01 · Reports API · M · Needs: TRK-04

- [x] Query the rollups by:
  - [x] Date range
  - [x] Hourly or daily detail
  - [x] Group-by fields and filters
  - [x] Sort, page
- [x] Role scoping:
  - [x] Advertisers see only their own campaigns
  - [x] Publishers see only their own sites
  - [x] Admins see everything
- [x] All dates in IST; short caching

### RPT-02 · Advertiser reports · L · Needs: RPT-01, UI-04

- [x] KPIs:
  - [x] Impressions (viewable), clicks, CTR, spend
  - [x] Average CPM and CPC
  - [x] Video views, view rate
- [x] Chart over time
- [x] Breakdown tabs:
  - [x] Campaign, ad
  - [ ] Country, state, city, pincode (country, state and city done; pincode is not in the rollups, plan 09)
  - [x] Device, OS
  - [x] Website
  - [x] Hour of day, date
- [x] **Video report:** funnel of 25%, 50%, 75% and 100% watched
- [x] Invalid clicks and impressions filtered (shown so advertisers see the protection working)
- [x] Filters: campaign, ad, date range
- [x] Export (RPT-06)

### RPT-03 · Publisher reports · M · Needs: RPT-01

- [x] Measures: earnings, impressions, viewable impressions, clicks, CTR, eCPM, fill rate
- [x] Group by site, ad unit, country, device, date, hour
- [x] Export
- [x] Monthly earnings statement (PDF, from PAY-05)

### RPT-04 · Admin platform reports · M · Needs: RPT-01

- [x] Money:
  - [x] Total ad spend (revenue)
  - [x] Publisher earnings
  - [x] **Platform profit (commission)**
  - [x] Wallet top-ups, refunds, payouts (dashboard and Admin → Finance)
- [x] Top lists: advertisers, publishers, sites
- [x] Split by ad format and pricing model
- [x] Invalid traffic summary
- [x] Export

### RPT-05 · Live refresh · S · Needs: RPT-02

- [x] Dashboards refresh every 60 seconds
- [x] "Last updated" time shown, with a note that data can be 1–2 minutes behind

### RPT-06 · CSV and Excel export · S · Needs: RPT-01

- [x] CSV and XLSX (exceljs)
- [x] Large exports run as a background job and give a download link when ready

### RPT-07 · Advertiser home dashboard · S · Needs: RPT-01, WAL-03

- [x] Wallet balance with an "Add funds" button
- [x] Today's spend, impressions and clicks
- [x] Active campaigns with budget used
- [x] Ads waiting for review
- [x] Alerts: low balance, ad rejected, campaign paused for funds

---

## 19. PAY: Publisher earnings, KYC and payouts

### PAY-01 · Earnings balances · M · Needs: TRK-03

- [x] Each earning goes through these stages:
  - [x] **Estimated** (live)
  - [x] **Finalised** after month close and the invalid-traffic hold period
  - [x] **Available**
  - [x] **Paid**
- [x] Earnings can be put **on hold** (fraud review, KYC missing)
- [x] Balance cards on the publisher dashboard (PUB-06)
- [x] Monthly job to finalise last month's earnings after the hold period

### PAY-02 · KYC · M · Needs: FND-07, ACC-02

- [x] Publisher submits:
  - [x] PAN number (format checked) and name as on PAN
  - [x] Address
  - [x] GSTIN (optional)
  - [x] Bank account: holder name, account number entered twice, IFSC with bank and branch lookup
  - [x] UPI ID
  - [x] Uploads: PAN card, cancelled cheque or bank proof
- [x] Files kept in the private bucket; PAN and account numbers encrypted; numbers masked on screen
- [x] Admin KYC queue: view documents, approve or reject with reason (every view and decision audit logged)
- [x] **KYC must be approved before the first payout**
- [x] Changing bank details sends KYC for review again
- [ ] Optional: bank account check through Razorpay (penny drop) (left for later: needs RazorpayX; admins check the bank proof by hand, plan 10)

### PAY-03 · Payout method · S · Needs: PAY-02

- [x] Publisher chooses bank transfer or UPI as the default

### PAY-04 · Monthly payouts · M · Needs: PAY-01, PAY-02, ADM-07

- [x] Monthly job creates a payout for every publisher with:
  - [x] Available balance at or above the threshold
  - [x] Approved KYC
  - [x] Account not on hold
- [x] Amount: gross, minus **TDS** (rate from settings, confirm with your CA), equals net
- [x] Admin payout queue:
  - [x] Review, approve, hold or reject with reason
  - [x] **Mark as paid with UTR or reference** (Phase 1 is a manual bank or UPI transfer)
  - [x] Bulk export CSV for bank upload
- [x] Statuses: `pending` → `approved` → `processing` → `paid` / `failed` / `on_hold`
- [x] A failed payout goes back to the available balance
- [x] Balance below the threshold carries forward to next month

### PAY-05 · Payout history and statements · S · Needs: PAY-04

- [x] Publisher sees each payout: period, gross, TDS, net, method, UTR, status
- [x] PDF statement per payout and a monthly earnings statement, with the logo
- [x] Email when a payout is paid, failed or on hold
- [x] Yearly TDS summary download, to help the publisher with tax filing

---

## 20. ADM: Admin panel

### ADM-01 · Admin home dashboard · M · Needs: RPT-04

- [x] Today and this month:
  - [x] Ad spend
  - [x] Platform profit
  - [x] Publisher earnings
  - [x] Top-ups
- [x] Active campaigns, active sites
- [x] **Waiting for action** counts with links:
  - [x] Advertisers to approve
  - [x] Publishers to approve
  - [x] Sites to approve
  - [x] Ads to review
  - [x] KYC to review
  - [x] Refunds
  - [x] Payouts
  - [x] Fraud alerts
- [x] Invalid traffic %
- [x] Charts

### ADM-02 · User management · M · Needs: AUTH-05, UI-04

- [x] Separate lists for advertisers, publishers and admins: search, filters (status, signup date), export
- [x] User detail page:
  - [x] Profile
  - [x] Wallet and ledger (advertiser)
  - [x] Campaigns (advertiser)
  - [x] Sites and earnings (publisher)
  - [x] KYC (publisher)
  - [x] Login history
  - [x] Notes
- [x] Approve or reject with a reason
- [x] **Suspend or reactivate:**
  - [x] Suspended advertiser → all campaigns paused
  - [x] Suspended publisher → serving stopped and earnings held (earnings hold and logout now; SRV-01 also refuses suspended publishers)
- [x] Resend verification email, reset 2FA
- [x] Every action audit logged

### ADM-03 · Website management · S · Needs: PUB-03

- [x] All sites with status, verification state, ads.txt state and traffic
- [x] Approve, reject, block, unblock; change category

### ADM-04 · Campaign and ad oversight · S · Needs: CMP-03

- [x] All campaigns: filter by advertiser, status, format
- [x] Open any campaign
- [x] **Pause or stop any campaign or ad with a reason** (advertiser is notified)

### ADM-05 · Platform settings · M · Needs: DB-01

Every rule in section 0.3 can be edited here, with change history:

- [x] **Money:**
  - [x] Commission % (with per-publisher override)
  - [x] GST rate, SAC code
  - [x] Company invoice details (name, address, GSTIN, state, logo)
  - [x] Invoice number prefix
- [x] **Limits:**
  - [x] Minimum top-up
  - [x] Minimum total and daily budget
  - [x] Floor price per format and pricing model
- [x] **Ads:**
  - [x] CPV view rule
  - [x] Skip-after seconds
  - [x] Banner and video file limits
- [x] **Payouts:**
  - [x] Threshold
  - [x] Payout day
  - [x] Hold days
  - [x] TDS %
- [x] **Fraud:**
  - [x] Click and impression limits
  - [x] Time windows
  - [x] Minimum time before a click counts
  - [x] Alert thresholds
- [x] **Data:** raw event retention days
- [x] **Support:** support email and phone shown in panels and emails

### ADM-06 · Category management · S · Needs: DB-01

- [x] Add, edit and turn off categories; mark as sensitive
- [x] A category in use cannot be deleted, only turned off

### ADM-07 · Finance centre · M · Needs: WAL-04, WAL-06, PAY-04

- [x] Tabs, all with filters and export:
  - [x] Payments and top-ups
  - [x] Ledger (all wallets)
  - [x] Invoices and credit notes (download)
  - [x] Refund requests
  - [x] KYC queue
  - [x] Payout queue
- [x] Reconciliation results (TRK-05)

### ADM-08 · Audit log · S · Needs: DB-01

- [x] Every admin action and every money change is recorded: who, what, before and after values, time, IP (`audit()` service; IP stored as a keyed hash; WAL calls it for money changes)
- [x] Log screen with filters; entries cannot be edited

---

## 21. NTF: Notifications

### NTF-01 · Notification service · M · Needs: FND-08

- [x] One function sends both in-app and email notifications for each event type
- [x] Users choose email on or off per type; important types (security, money) are always on
- [x] Email templates in the brand layout

### NTF-02 · In-app notifications · S · Needs: NTF-01, UI-03

- [x] Bell with unread count; list; mark one or all as read; click opens the related page

### NTF-03 · All Phase 1 notification events · M · Needs: NTF-01

**Account**

- [x] Verify email
- [x] Welcome
- [x] Password reset
- [x] Password changed
- [x] 2FA turned on or off
- [x] New-device login

**Approvals**

- [x] Advertiser approved or rejected
- [x] Publisher approved or rejected
- [x] Site verified, approved or rejected
- [x] Site verification lost

**Ads and campaigns**

- [x] Ad approved or rejected
- [x] Campaign started
- [x] Daily budget reached
- [x] Total budget finished
- [x] Campaign completed
- [x] Campaign paused by admin
- [x] Campaign paused for low funds

**Wallet**

- [x] Top-up successful (invoice attached)
- [x] Top-up failed
- [x] Low balance
- [x] Refund requested
- [x] Refund approved, rejected or completed
- [x] Admin adjustment

**Publisher money**

- [x] KYC approved or rejected
- [x] Payout paid, failed or on hold
- [x] Earnings on hold

**Admin alerts**

- [x] New advertiser, publisher or site waiting
- [x] New ad to review
- [x] KYC submitted
- [x] Refund requested
- [x] Payouts ready
- [x] Fraud spike
- [x] Reconciliation mismatch

---

## 22. SEC: Security, privacy and legal

### SEC-01 · Application security · M · Needs: FND-05

- [x] Rate limits, set separately for login, the API, the ad server and tracking
- [x] Helmet and CSP for the web app; CORS allowlist
- [x] Input validation on every endpoint (Zod)
- [x] Block MongoDB operator injection (`$` keys); strict schemas
- [x] XSS: escape all user text; ads always inside sandboxed iframes
- [x] CSRF protection for cookie-based login (SameSite and a CSRF token)
- [x] File uploads: check real file type, size limits, re-encode images
- [x] SSRF protection for every server-side URL fetch (site verification, landing URL checks)
- [x] Dependency security checks (Dependabot, `pnpm audit`)

### SEC-02 · Data protection · S · Needs: DB-01

- [x] IP addresses hashed or shortened in stored events
- [x] PAN and bank numbers encrypted in the database; KYC files only through short-lived links
- [x] Log every time an admin views KYC data
- [x] Data retention rules written down and enforced
- [x] India DPDP Act 2023 basics:
  - [x] Consent at signup
  - [x] Privacy policy
  - [x] A way to ask for data correction or deletion (handled by admin in Phase 1)

### SEC-03 · Legal pages · S

- [x] Draft pages, to be checked by a lawyer: (drafts live on adspherio.com; the lawyer review is a launch step, `docs/runbooks/launch-checklist.md`)
  - [x] Terms of Service
  - [x] Privacy Policy
  - [x] Advertiser Terms
  - [x] Publisher Terms (payments, invalid traffic, payout rules)
  - [x] Ad Content Policy (REV-02)
  - [x] Refund Policy
  - [x] Cookie / ad tag notice for publishers to show their visitors
- [x] Each page has a version; signup records which version was accepted

### SEC-04 · Backups and recovery · S · Needs: FND-10

- [ ] Automatic MongoDB backups; a test restore done once before launch (local mongodump/mongorestore drill done, `docs/runbooks/backup-and-restore.md`; Atlas backups and the staging drill in 5B)
- [x] Redis is never the only copy of any data (counters can be rebuilt) (`serving:rebuild`)

---

## 23. QA: Testing and launch

### QA-01 · Unit tests (ongoing) · M

- [x] Money maths
- [x] GST
- [x] Location matching
- [x] Ranking
- [x] Pacing
- [x] Fraud rules
- [x] Campaign status changes
- [x] Token signing

### QA-02 · API integration tests · M · Needs: FND-05

- [x] Supertest + mongodb-memory-server
- [x] Areas: auth, access control, campaigns, wallet and ledger, Razorpay webhooks, refunds, payouts

### QA-03 · End-to-end test of the full flow · M · Needs: most epics

Playwright, one full happy path:

- [x] Advertiser signs up → admin approves (Playwright `e2e/`)
- [x] Advertiser tops up (Razorpay test mode) → invoice is created (test gateway locally)
- [x] Advertiser creates a campaign → admin approves the ad (browser: `e2e/tests/campaign-review.spec.ts`; API: `campaigns.test.ts`)
- [x] Publisher signs up → adds and verifies a site → admin approves it → publisher creates an ad unit (browser: `e2e/tests/publisher-journey.spec.ts`; API: `sites.test.ts`)
- [x] Tag placed on the demo page → ad shows → impression and click recorded (impression recorded and billed in the browser run; clicks in `tracking.test.ts`)
- [x] Reports update; wallet charged correctly; publisher earnings correct; platform commission correct (billing checked in the browser run; amounts in `tracking.test.ts` and `reports.test.ts`)
- [x] Month close → payout created → admin marks it paid (browser: `publisher-journey.spec.ts`, with the finished month written to the database; finalising after the hold: `moneyout.test.ts`)

### QA-04 · Performance · S · Needs: SRV-08

- [x] k6 targets met (locally; staging in 5B)
- [x] Tag size under budget (CI: 15 KB gzip budget)
- [x] Lighthouse check of the web app (scores in plan 11)

### QA-05 · Launch checklist · S · Needs: everything above

- [ ] Production domains and SSL
- [ ] Razorpay live keys; webhook URL set
- [ ] Email domain set up (SPF, DKIM, DMARC) and tested in Gmail and Outlook
- [ ] Production seeded: categories, geo data, settings, super admin with 2FA
- [ ] Monitoring and alerts on; backups on
- [ ] Legal pages live
- [ ] Test with 2–3 real publisher sites and 1–2 real advertisers on staging, then go live

---

## 24. Build order (milestones)

Each milestone ends with something that can be shown working.

| #   | Milestone            | Tasks                                                                            | Result                                                                                      |
| --- | -------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| M1  | Foundation           | FND-01–05, SHR-01–04, DB-01–03, UI-01                                            | Monorepo runs; API and web start; database ready                                            |
| M2  | Login and accounts   | AUTH-01–07, UI-02–06, ACC-01–03, ADM-02, ADM-08, FND-06, FND-08, NTF-01–02       | Users sign up, verify, log in with 2FA; admin approves them                                 |
| M3  | Money in             | WAL-01–04, WAL-07, ADM-05 (money part)                                           | Advertiser tops up with Razorpay and gets a GST invoice                                     |
| M4  | Publisher side       | PUB-01–05, ADM-03, ADM-06, FND-07                                                | Publisher adds and verifies a site, creates ad units, gets the tag code                     |
| M5  | Advertiser side      | CRE-01–03, GEO-01–03, TGT-01–04, CMP-01–02, CMP-04, CMP-06–07, REV-01–03, ADM-04 | Advertiser creates a full campaign; admin reviews the ads                                   |
| M6  | Ads go live          | TAG-01–08, GEO-04, SRV-01–07, TRK-01–03, FRD-01–05, WAL-05                       | Real ads show on the demo site; viewable impressions, clicks and views are billed correctly |
| M7  | Reports              | TRK-04–05, RPT-01–07, CMP-03, CMP-05, PUB-06, ADM-01, FRD-06                     | Live dashboards and reports for all 3 roles                                                 |
| M8  | Money out            | PAY-01–05, WAL-06, ADM-07                                                        | KYC, monthly payouts, statements, refunds                                                   |
| M9  | Hardening and launch | NTF-03, SEC-01–04, FND-09–11, SRV-08, QA-01–05                                   | Secure, monitored, tested, live                                                             |

---

## 25. PDF coverage check

Every Phase 1-related point from the PDF and where it is covered.

| PDF point                                                                              | Covered by                                         |
| -------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **Admin:** full control over users, websites, ads, payments                            | ADM-02, ADM-03, ADM-04, ADM-07 (apps: Phase 2)     |
| **Admin:** approve or reject advertisers, publishers and every ad                      | ADM-02, PUB-03, REV-01                             |
| **Admin:** set commission, minimum budgets, ad prices, payout rules                    | ADM-05                                             |
| **Admin:** manage payouts, refunds, KYC, invoices                                      | PAY-02, PAY-04, WAL-06, WAL-04, ADM-07             |
| **Admin:** complete platform reports (revenue, profit, top advertisers and publishers) | RPT-04, ADM-01                                     |
| **Admin:** team members with role-based access                                         | AUTH-06 (basic); separate roles later              |
| **Advertiser:** wallet, UPI / card / net banking top-up, GST invoices                  | WAL-01–04                                          |
| **Advertiser:** banner, video, native ads                                              | CRE-01, CRE-02 (native: Phase 2)                   |
| **Advertiser:** total budget, daily budget, start and end date                         | CMP-02 step 3                                      |
| **Advertiser:** choose specific websites, a category, or all                           | CMP-02 step 4, CMP-07 (apps: Phase 2)              |
| **Advertiser:** location and audience targeting                                        | GEO-01–04, TGT-01–04                               |
| **Advertiser:** pause, edit or stop anytime                                            | CMP-04                                             |
| **Publisher:** add websites and verify ownership                                       | PUB-01, PUB-02 (apps: Phase 2)                     |
| **Publisher:** ad units and a lightweight ad tag                                       | PUB-04, TAG-01–08                                  |
| **Publisher:** control allowed ad categories                                           | PUB-05, REV-03                                     |
| **Publisher:** live revenue dashboard; payouts to bank or UPI                          | PUB-06, RPT-03, PAY-03, PAY-04                     |
| **Publisher:** payout history and statements                                           | PAY-05                                             |
| **Targeting:** country, state, city, pincode, radius, exclude                          | GEO-03, GEO-04                                     |
| **Targeting:** device, OS, language, time and day, website or app, frequency cap       | TGT-01–04, CMP-02                                  |
| **Targeting:** interests                                                               | Phase 2 (see 0.1)                                  |
| **Targeting:** estimated reach before launch                                           | CMP-05                                             |
| **Format:** banner                                                                     | CRE-01, TAG-03                                     |
| **Format:** video, skippable and non-skippable                                         | CRE-02, TAG-04 (pre/mid-roll: Phase 2)             |
| **Format:** native, interstitial                                                       | Phase 2                                            |
| **Pricing:** CPM, CPC, CPV                                                             | CMP-02, SRV-02, TRK-02                             |
| **Instagram, Facebook and Google ads**                                                 | Phase 2                                            |
| **Reports:** live dashboard (views, clicks, CTR, spend, earnings)                      | RPT-02, RPT-03, RPT-05, RPT-07, PUB-06             |
| **Reports:** breakdown by country, state, city, pincode, device, website, hour, day    | TRK-04, RPT-02                                     |
| **Reports:** video 25/50/75/100%                                                       | TAG-04, TRK-04, RPT-02                             |
| **Reports:** conversions                                                               | Phase 2 (see 0.1)                                  |
| **Reports:** viewability                                                               | TAG-05, TRK-02                                     |
| **Reports:** download PDF/Excel; daily or weekly email                                 | RPT-06 (CSV/Excel); PDF and email reports: Phase 2 |
| **Safety:** fraud protection                                                           | FRD-01–06, SRV-05                                  |
| **Safety:** ad review                                                                  | REV-01, REV-02                                     |
| **Safety:** brand safety                                                               | REV-03, PUB-05                                     |
| **Safety:** secure payments, GST invoices, KYC for payouts                             | WAL-02, WAL-04, PAY-02                             |
| **Safety:** secure login, 2FA, privacy-friendly tracking                               | AUTH-02, AUTH-04, SEC-01, SEC-02                   |
| **Extras:** notifications (low balance, campaign completed, payouts)                   | NTF-01–03                                          |
| **Extras:** AI assistant, A/B testing                                                  | Phase 2                                            |
| **Extras:** retargeting                                                                | Phase 3                                            |
| **Extras:** referral program, multi-language panel, support tickets                    | Later (see 0.1)                                    |
| **Roadmap Phase 1:** "website code"                                                    | TAG-01–08                                          |
| **Page 6, Tech stack:** MERN + TypeScript, React + Vite, monorepo, small ad tag        | FND-01–05, UI-01, TAG-01                           |
| **Pages 7–8, Brand and theme:** colours, fonts, UI style, logo files                   | UI-01, UI-03, UI-04, UI-06, FND-08                 |
