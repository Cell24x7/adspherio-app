# Adspherio

One platform to run, earn from and measure ads. Advertisers buy ad space, publishers earn from their websites, and the platform admin controls everything.

Monorepo: **MongoDB, Express, React, Node.js**, with **TypeScript** everywhere.

| Package           | What it is                                                                |
| ----------------- | ------------------------------------------------------------------------- |
| `apps/api`        | Node.js + Express 5 API and the background worker (BullMQ jobs)           |
| `apps/web`        | React + Vite web app (admin, advertiser and publisher panels)             |
| `packages/shared` | Types, Zod schemas, constants, money and date utilities used by every app |
| `packages/ad-tag` | Tiny dependency-free script that publishers put on their websites         |

Planning documents:

- [Phase 1 task list](docs/phase-1-tasks.md)
- [Plans](docs/plans/)
- [Prompts](docs/prompts/)

## Prerequisites

- **Node.js 24**, for example `fnm install 24` or `nvm install 24`. The repo has an `.nvmrc`.
- **pnpm**: run `corepack enable`. The exact pnpm version comes from `packageManager` in `package.json`.
- **Docker** (Docker Desktop or OrbStack), for the local database, Redis, file storage and email.

## First run

```bash
pnpm install
pnpm infra:up                               # starts MongoDB, Redis, S3 storage, Mailpit
cp apps/api/.env.example apps/api/.env      # skip if it already exists
cp apps/web/.env.example apps/web/.env
# set DATA_ENCRYPTION_KEY and JWT_ACCESS_SECRET in apps/api/.env (two different `pnpm gen:secret` values)
pnpm build --filter @adspherio/shared
pnpm --filter @adspherio/api db:reset       # migrations + local admin + demo data
pnpm dev                                    # builds shared, then starts api + worker + web
```

Open http://localhost:5173 and log in. Emails (verification, password reset, approvals) arrive in Mailpit at http://localhost:8026.

**Local logins after `db:reset`** (local demo data only, password `Demo@12345`):

- admin: `admin@demo.adspherio.test`, or `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `apps/api/.env`
- advertisers: `advertiser@demo.adspherio.test`, `advertiser2@demo.adspherio.test` (pending)
- publishers: `publisher@demo.adspherio.test`, `publisher2@demo.adspherio.test` (pending)

The admin must set up two-factor login at the first login (any authenticator app).

## Commands

| Command                                      | What it does                                              |
| -------------------------------------------- | --------------------------------------------------------- |
| `pnpm dev`                                   | Builds `shared`, then runs every package in watch mode    |
| `pnpm build`                                 | Production build of every package                         |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | Checks (CI runs the same)                                 |
| `pnpm format` / `pnpm format:check`          | Prettier                                                  |
| `pnpm infra:up`                              | Starts local services and waits until all are healthy     |
| `pnpm infra:down`                            | Stops local services (data is kept)                       |
| `pnpm infra:reset`                           | **Deletes all local data** and starts fresh               |
| `pnpm infra:logs`                            | Follows the logs of the local services                    |
| `pnpm gen:secret`                            | Prints a random secret for `.env` values                  |
| `pnpm brand:export-email-logo`               | Re-exports the email logo PNG from the SVG (sharp)        |
| `pnpm brand:export-icons`                    | White logo, icon SVG, favicons and app icons from the SVG |

API package commands (`pnpm --filter @adspherio/api <command>`):

| Command                      | What it does                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| `dev`                        | API and worker together (`dev:api` / `dev:worker` run one of them)                     |
| `start` / `start:worker`     | Run the production build of the API / the worker (with Sentry instrumentation)         |
| `migrate`                    | Pre-deploy migrations from the build (`node dist/migrate.js`, Render pre-deploy)       |
| `db:migrate [command]`       | Migrations locally: `up` (default), `down [n]`, `status`, `create <name>`              |
| `db:seed:admin --email x`    | Creates the first super admin (password from `SEED_ADMIN_PASSWORD` or a hidden prompt) |
| `db:seed:demo`               | Adds demo advertisers, publishers, sites, campaigns, wallet and 7 days of traffic      |
| `db:seed:apps`               | **Local only:** adds the SDK sample apps to a demo database seeded before M13; once    |
| `db:reset`                   | **Local only:** drops the database, then migrations, admin and demo data               |
| `email:test you@example.com` | Sends the test email through the queue (the worker must be running)                    |
| `email:preview`              | React Email preview server for the templates at http://localhost:3030                  |
| `brand:upload`               | Uploads the email logo to the public bucket of the env in `.env` (staging/production)  |

## Local URLs and ports

| Service             | URL / port                           | Notes                                                                                                        |
| ------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Web app             | http://localhost:5173                | `/api/*` is proxied to the API                                                                               |
| API                 | http://localhost:4000                | `GET /health`                                                                                                |
| MongoDB             | `localhost:27017`                    | Single-node replica set `rs0` (needed for transactions)                                                      |
| Redis               | `localhost:6379`                     | `maxmemory-policy noeviction`                                                                                |
| S3 storage (RustFS) | http://localhost:9000                | Buckets `adspherio-public` (public read) and `adspherio-private`                                             |
| S3 console          | http://localhost:9001                | User `adspherio`, password `adspherio-dev-secret` (local only)                                               |
| Mailpit SMTP        | `localhost:1026`                     | Catches every email sent locally                                                                             |
| Mailpit UI          | http://localhost:8026                | View the caught emails                                                                                       |
| Job dashboard       | http://localhost:4000/admin/queues   | Bull Board. Basic auth: `BULL_BOARD_USER` / `BULL_BOARD_PASSWORD` in `apps/api/.env`. Never on in production |
| Upload test page    | http://localhost:5173/dev/upload     | Dev only: presign → upload → confirm                                                                         |
| Theme preview       | http://localhost:5173/dev/theme      | Dev only: brand colours, fonts, radius and base components                                                   |
| Component gallery   | http://localhost:5173/dev/components | Dev only: every UI-04 component with sample data                                                             |

All host ports can be changed with environment variables when running `pnpm infra:up`: `MONGO_PORT`, `REDIS_PORT`, `S3_PORT`, `S3_CONSOLE_PORT`, `MAILPIT_SMTP_PORT`, `MAILPIT_UI_PORT`.

### Tools

- **MongoDB Compass:** connect to `mongodb://localhost:27017/?directConnection=true`.
- **S3 console:** http://localhost:9001.
- **Mailpit:** http://localhost:8026.

## Environment variables

- Every app has an `.env.example`. Copy it to `.env` and change values only if needed. `.env` files are never committed.
- `apps/api/src/config/env.ts` validates every variable at startup. If something is missing, the API lists the problems and stops.
- `VITE_` variables in the web app are **public**: they are built into the browser bundle, so never put secrets there.

## Common problems

| Problem                                      | Fix                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Cannot connect to the Docker daemon`        | Start Docker Desktop or OrbStack, then run `pnpm infra:up` again.                                                                                               |
| `port is already allocated`                  | Another app uses that port. Stop it, or start with another port, e.g. `MONGO_PORT=27018 pnpm infra:up`. Then update `apps/api/.env` to match.                   |
| `Unsupported engine` / wrong Node            | Run `fnm use` or `nvm use` in the repo (reads `.nvmrc`).                                                                                                        |
| MongoDB container keeps restarting           | MongoDB 8.0 and 8.3+ do not start on Linux kernels 6.19.0–7.0.13 (SERVER-121912). The compose file pins `mongo:8.2`, which works. Check with `pnpm infra:logs`. |
| API says `Invalid environment configuration` | Copy `apps/api/.env.example` to `apps/api/.env`, or add the variable it names.                                                                                  |

## Database

- Every collection, its links and its indexes: [docs/data-model.md](docs/data-model.md). Models live in `apps/api/src/modules/<module>/<name>.model.ts` and are listed in `apps/api/src/models.ts`.
- Migrations are TypeScript files in `apps/api/src/migrations`, listed in order in `index.ts`. Create one with `pnpm --filter @adspherio/api db:migrate create <name>`. Never edit a migration that has run anywhere.
- `sanitizeFilter` is on: wrap query operators with `trusted()` from `mongoose`, e.g. `{ _id: trusted({ $in: ids }) }`.
- KYC numbers are encrypted with `DATA_ENCRYPTION_KEY` (`lib/crypto.ts`). Use a different key per environment and never change it once data exists.

## Web UI

- Tailwind CSS v4. The brand tokens are in `apps/web/src/styles/globals.css`, for example:
  - colours: `bg-brand-blue`, `text-brand-navy`, `text-muted-foreground`, `bg-success/10`
  - corners: `rounded-control` (8px), `rounded-card` (12px)
  - fonts: `font-heading`
- shadcn/ui components are in `apps/web/src/components/ui`, with `components.json` for `pnpm dlx shadcn@latest add <component>`. Combine classes with `cn()` from `@/lib/utils`.
- Data fetching uses TanStack Query (`src/lib/queryClient.ts`): 4xx errors are never retried, and neither are mutations. Errors become one toast unless the query or mutation has `meta: { silent: true }`.
- API calls go through `apiRequest` / `apiList` (`src/lib/api/client.ts`). The access token stays in memory; a 401 triggers one shared refresh (refresh cookie) and the call is repeated.
- Routes are in `src/router.tsx`. Guards: `GuestOnly`, `RequireSession`, `RequireStatus` (one page per account state) and `RequireRole`. `handle.title` sets the page title and the breadcrumb.
- Forms: `useZodForm(schema)` with the shared Zod schemas, `<Form>` (warns before leaving unsaved changes), `FormField` / `FormMessage`, `SubmitButton`, and `applyFieldErrors` to show API field errors.
- Dev-only pages: `/dev/components` (every UI component), `/dev/theme`, `/dev/upload` (log in first), `/dev/health`.

## Login and accounts

- Access token: 15-minute JWT. Refresh token: httpOnly, `SameSite=Strict` cookie on `/api/v1/auth`, rotated on every refresh; reuse of an old one logs out that login everywhere.
- Statuses: `pending_email` → `pending_profile` → `pending_approval` → `active` / `rejected`; `suspended` at any time. Business endpoints need `active`; admins also need two-factor login.
- Every router declares its roles with `authorize({ roles })` (`apps/api/src/middleware/auth.ts`). Records of other users are reported as not found.
- Notifications: `notify(userId, type, data)` (`modules/notifications`), with the types in `notification.types.ts`. Admin actions: `audit(ctx, …)` (`modules/audit`).

## Payments and invoices

- Wallet changes only through `postLedgerEntries` / `spendFromWallet` (`apps/api/src/modules/wallet/ledger.service.ts`): one transaction, idempotency keys, never negative.
- `PAYMENTS_PROVIDER=test` (default locally) gives a "Test payment" dialog with Pay and Fail, and no money moves. For Razorpay test mode, set `PAYMENTS_PROVIDER=razorpay` and the three `RAZORPAY_*` values in `apps/api/.env` (see `.env.example`).
- Top-ups need the company invoice details in **Admin → Platform settings → Company**. `db:seed:demo` fills in fake ones locally.
- Invoices: gap-free numbers per financial year, made in the payment transaction. The PDF (pdfkit) is stored in the private bucket and emailed by the `billing` queue. Fonts and logo for PDFs are in `apps/api/assets`.

## Publisher websites

- Sites, ownership checks and ad units live in `apps/api/src/modules/sites`. Every request to a publisher's website goes through `safeFetch` (`apps/api/src/lib/safeFetch.ts`): only ports 80/443, public IPs only (checked again on each redirect), 10-second and 512 KB limits.
- To verify a site locally, set `SITE_CHECK_DEV_ORIGIN=http://127.0.0.1:4599` in `apps/api/.env` (allowed only with `APP_ENV=local`) and serve the meta tag and `ads.txt` from that port. The `X-Adspherio-Site` header tells the test server which site is asking.
- `AD_TAG_URL` is the script in the code publishers copy; `ADS_TXT_DOMAIN` is the first field of their ads.txt line (`adspherio.com, <sellerId>, DIRECT`).
- A weekly job (Mondays 03:00 IST) checks ownership again and warns the publisher once if it is lost.

## Campaigns and ads

- Campaigns, ads and the review queue live in `apps/api/src/modules/campaigns` and `modules/ads`. Every allowed campaign status change is listed in `campaign.status.ts`.
- Video ads are checked by the `media` queue with **ffmpeg/ffprobe** (`brew install ffmpeg` locally; the Docker image and CI install it). The job makes a poster and, for videos above 720p or not in H.264, a 720p copy.
- Location data: `pnpm --filter @adspherio/api geo:import` downloads GeoNames (cities and about 19,000 Indian pincodes) and loads it; run it once after `db:reset`. It can run again safely. `--dir <folder>` reads files you already downloaded.
- IP to location uses MaxMind GeoLite2 when `GEOIP_DB_PATH` points to the database (`geo:download-ip` with `MAXMIND_LICENSE_KEY`). Without it, every visitor's location is "unknown".

## Public website

- adspherio.com is a separate project in `../adspherio-website` (Next.js static export on Cloudflare Pages). Its Log in and Sign up buttons open this app: `/signup?role=advertiser|publisher` preselects the role.
- The website's first-touch UTM tags (`utm_*`, `ref`, `landing`) are kept in sessionStorage by `apps/web/src/lib/attribution.ts`. They are sent with the signup and stored on the user as `signupAttribution`; admins see them under "Signed up from".
- `POST /api/v1/public/contact` is the website's contact form:
  - it accepts JSON or a form post
  - the spam trap (`website`) and the rate limit (5 per IP per hour) always apply
  - Turnstile is checked only when `TURNSTILE_SECRET_KEY` is set
  - messages are stored in `contactMessages`, emailed to `SUPPORT_EMAIL` (Reply-To: the sender), and listed in Admin → Messages
- `GET /api/v1/public/sellers.json` is the IAB sellers.json. It lists active publishers with an approved site; individuals are confidential. It is cached for 10 minutes, and the website serves it at `adspherio.com/sellers.json`.
- CORS: the contact endpoint allows only `PUBLIC_SITE_URL` (and `localhost:3000`/`4700` locally); sellers.json allows any origin.
- Try it locally:

  ```sh
  curl -X POST localhost:4000/api/v1/public/contact -H 'content-type: application/json' \
    -d '{"name":"Riya","email":"riya@example.com","role":"advertiser","topic":"general","message":"Hello, this is a test message.","consent":true}'
  curl localhost:4000/api/v1/public/sellers.json
  ```

  The email shows up in Mailpit.

## Ad server and tag (M6)

- **Ad server:** `apps/api/src/modules/serving`. It serves a public, cookie-free area at `/ad/v1`:
  - `POST /ad/v1/request`
  - `POST /ad/v1/events`
  - `GET /ad/v1/click`
  - `GET /ad/v1/house/<size>.svg`
- **Choosing an ad:** it reads an in-memory snapshot (rebuilt every 30 s and on `serving:changed`) and Redis counters, never MongoDB. Tokens are signed with `AD_TOKEN_SECRET`.
- **Events and billing:**
  - The `events` worker checks tokens, drops duplicates, runs the fraud checks and charges.
  - `billing.spend` moves charges from wallets to publisher earnings every minute (`apps/api/src/modules/events`).
- **Fraud:**
  - Rules live in Admin → Blocklist.
  - `pnpm --filter @adspherio/api fraud:update-ranges` loads cloud data-centre ranges; the worker also does this every Thursday.
  - CTR alerts run hourly.
- **The tag:** `packages/ad-tag`, under 15 KB gzipped (about 4.5 KB now). `pnpm --filter @adspherio/ad-tag build` writes `dist/tag.js` and `dist/tag.<version>.js`. Locally the API serves it at `http://localhost:4000/tag.js` (`AD_TAG_URL`).
- **Try it locally:**
  1. Run `pnpm --filter @adspherio/ad-tag demo`. It serves `http://demo.localhost:4600/?site=SITE_ID&banner=UNIT_ID&video=UNIT_ID&server=http://localhost:4000`.
  2. The site's domain must be `demo.localhost`, and the publisher's own logins from 127.0.0.1 count as self-traffic, so log the publisher out first.
  3. Add `&adspherio_test=1` for a test ad and `&adspherio_debug=1` for console logs.

## Reports (M7)

- **Rollups:** the worker's `stats.rollup` job adds raw events to `statsHourly` and `statsDaily` every minute, up to 30 seconds ago (`apps/api/src/modules/stats`). Requests and fill rate come from per-unit Redis counters copied into `unitStatsDaily`. Reports are at most 1–2 minutes behind.
- **API:** `GET /api/v1/reports` (date range, grouping, filters, sort, page) is scoped by role. `GET /api/v1/reports/export` gives CSV or XLSX; over 5,000 rows the file is made in the background and a notification links to `/downloads/:id`.
- **Dashboards:** one request per home page: `/advertiser/dashboard`, `/publisher/dashboard`, `/admin/dashboard`. The pages refresh every 60 seconds.
- **Reconciliation:** `reconcile.daily` (01:30 IST) checks yesterday's money and notifies admins of any difference; results are in `reconciliations`.
- **Fraud:** Admin → Fraud shows invalid traffic per site and publisher, alerts (CTR and invalid-traffic spikes, hourly), reversals and the earnings hold.

## Money out (M8)

- **Refunds:** advertisers ask from the wallet page. The amount is held at once, and admins approve or reject it in Admin → Finance → Refunds.
  - **Razorpay:** the credit plus its GST goes back to the original payments. The test gateway processes refunds at once; real ones finish on the `refund.processed` webhook.
  - **Bank:** the admin marks it paid with the UTR.
  - Completion posts the ledger entries and one GST credit note per invoice.
- **Earnings:** the `earnings.finalise` job (02:00 IST) moves a month from estimated to available once `earningsHoldDays` have passed after it. Held publishers' earnings stay on hold.
- **KYC:** publishers add PAN, bank or UPI, and documents at `/publisher/payouts/kyc`. Numbers are encrypted and documents are private. Admins review them in Finance → KYC (every view is audit logged).
- **Payouts:** the `payouts.day` job runs on `payoutDayOfMonth`. It makes one payout per publisher who has:
  - available earnings at or above the threshold
  - approved KYC
  - no hold

  TDS is taken from settings. Admins approve each payout, download the bank CSV (the payouts move to processing), pay by hand, then mark each paid with its UTR or failed.

- **Statements:** publishers download the payout PDF, the monthly earnings PDF and the yearly TDS CSV from `/publisher/payouts`.

## Hardening and launch (M9)

- **Security headers:** the web app's CSP, HSTS and Permissions-Policy live in `apps/web/public/_headers` (Cloudflare Pages). Add any new outside origin there, or the browser blocks it.
- **Uploads:** banner and KYC images are re-encoded with sharp before anyone sees them (`apps/api/src/lib/images.ts`).
- **Personal data:** a super admin can remove a suspended account's personal data (Admin → user → Remove personal data). What is kept, and for how long: [data retention](docs/data-retention.md).
- **`API_ROLE`:** `all` (default), `app` or `ads`. Production runs the ad server as its own `ads` service from the same image.
- **Redis lost?** `pnpm --filter @adspherio/api serving:rebuild` (or `node dist/serving-rebuild.js`) puts the spend and wallet counters back from MongoDB. See [backup and restore](docs/runbooks/backup-and-restore.md).
- **Load test:** k6 scripts and the last numbers in [load/README.md](load/README.md).
- **End-to-end test:** with the local stack and demo data running, `pnpm --filter @adspherio/e2e e2e` (about 4 minutes). It covers the main flow, a campaign from the wizard to approval, a publisher from signup to a paid payout, and the ad tag in Chrome, Firefox, Safari (WebKit) and phone sizes. Run `npx playwright install firefox webkit` once in `e2e/`; the rest uses the installed Google Chrome. It reads emails from Mailpit, resets the demo admin's 2FA and answers the site check on port 4599 (`SITE_CHECK_DEV_ORIGIN`). Login limits allow about two runs every 15 minutes.
- **Launch:** every remaining step, and who does it, is in the [launch checklist](docs/runbooks/launch-checklist.md).

## Background jobs

- The worker (`apps/api/src/worker.ts`) runs every queued job. `pnpm dev` starts it next to the API.
- Queues and default retry rules are in `apps/api/src/jobs/queues.ts`; repeating jobs in `jobs/scheduler.ts`.
- Try it: `curl -X POST localhost:4000/api/v1/system/jobs/test -H 'content-type: application/json' -d '{"fail":true}'`, then watch the retries in the job dashboard.

## Email

- Every email goes through `sendEmail()` → `emailLogs` record → `email` queue → worker → provider.
- Locally the provider is SMTP to Mailpit; staging and production use Resend (`EMAIL_PROVIDER=resend`).
- Emails use the PNG logo `assets/brand/adspherio-logo-email@2x.png`. `pnpm infra:up` uploads it to local storage.

## CI, Docker and deploys

- **CI** (`.github/workflows/ci.yml`) runs on every pull request and on `main`: `pnpm audit` (high and above), format check, lint, typecheck, tests (with Redis, S3 and Mailpit services), build, ad tag size check, and a gitleaks secret scan.
- **Docker image** for the API and the worker: `docker build -f apps/api/Dockerfile -t adspherio-api .`
- **Deploys** (`.github/workflows/deploy.yml`): staging after CI passes on `main`; production by manual run or `v*` tag, with approval. See [deploy and rollback](docs/runbooks/deploy-and-rollback.md) and [GitHub setup](docs/runbooks/github-setup.md).
- **Monitoring:** Sentry (API, worker, web; off when the DSN is empty), Prometheus metrics at `GET /metrics` (bearer `METRICS_TOKEN`; locally without a token only from localhost), worker heartbeat ping (`HEARTBEAT_URL`).
- `node scripts/check-size.mjs <file> <max gzip bytes>` checks a file's gzip size (the ad tag must stay under 15 KB).

## Local storage note

MinIO's official Docker images are no longer publicly available, so local S3 storage uses **RustFS**, which is S3-compatible. The app only talks the S3 protocol, so staging and production use Cloudflare R2 with no code changes.
