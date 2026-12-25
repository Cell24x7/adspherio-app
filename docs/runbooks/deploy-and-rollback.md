# Deploy and rollback

## What runs where

| Part        | Staging                     | Production                      | Host                              |
| ----------- | --------------------------- | ------------------------------- | --------------------------------- |
| Web app     | `staging-app.adspherio.com` | `app.adspherio.com`             | Cloudflare Pages                  |
| API         | `staging-api.adspherio.com` | `api.adspherio.com`             | Render web service `api` (Docker) |
| Worker      | —                           | —                               | Render background worker `worker` |
| Files + CDN | `staging-cdn.adspherio.com` | `cdn.adspherio.com`             | Cloudflare R2                     |
| Database    | Atlas staging cluster       | Atlas production cluster (M10+) | MongoDB Atlas, AWS Mumbai         |
| Redis       | Render Key Value (staging)  | Render Key Value (production)   | Render, same region as the API    |

With `API_ROLE=all` (the default) the API process also runs the background jobs, so a server that only runs the API still sends emails and bills spend (`RUN_WORKERS_IN_API=false` turns this off). A separate worker can run as well; BullMQ gives each job to one worker.

API and worker are the **same Docker image** (`apps/api/Dockerfile`) with different commands:

| Service            | Command                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------- |
| API (web service)  | default `CMD` = `node --enable-source-maps --import ./dist/instrument.js dist/server.js` |
| Worker             | `node --enable-source-maps --import ./dist/instrument.js dist/worker.js`                 |
| Pre-deploy command | `node dist/migrate.js` (creates missing indexes, then runs pending migrations; DB-03)    |

Render settings for both services: **Auto-Deploy: Off** (only deploy hooks deploy). API health check path: `/ready`.

Both services also need `DATA_ENCRYPTION_KEY` (a different `pnpm gen:secret` value per environment, never changed once data exists) and `JWT_ACCESS_SECRET` (another `pnpm gen:secret` value; changing it logs everyone out within 15 minutes), and `AD_TOKEN_SECRET` (a third `pnpm gen:secret` value; changing it makes ad events of the last hour unbillable). Keep `AUTH_COOKIE_SECURE=true`.

**Payments:** set `PAYMENTS_PROVIDER=razorpay` and the Razorpay values on both services:

- Staging uses the `rzp_test_…` keys; production must use `rzp_live_…`.
- `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` come from Dashboard → Settings → API keys.
- `RAZORPAY_WEBHOOK_SECRET` comes from Dashboard → Settings → Webhooks.
  - URL: `https://api.<domain>/api/v1/payments/webhooks/razorpay`
  - events: `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`

**Publisher tag:** the ad server serves the built tag at `/tag.js`, `/tag.<version>.js` and `/conv.js` (copied into `dist/tag` by the API build, so every deploy ships it). The code publishers copy points at `AD_SERVER_URL` + `/tag.js`; there is no separate setting (an old `AD_TAG_URL` is ignored). The built tag is also committed in `packages/ad-tag/dist`, so a server that runs from a git checkout serves a new tag right after a pull and `ADS_TXT_DOMAIN` (default `adspherio.com`). Do not change `ADS_TXT_DOMAIN` once publishers have added their ads.txt line. Never set `SITE_CHECK_DEV_ORIGIN` outside local development; the API refuses to start if it is set with another `APP_ENV`.

**Location data (M5):** after the first deploy, run `node dist/geo-import.js` once in the API shell (downloads GeoNames, about a minute). For IP locations, add `MAXMIND_ACCOUNT_ID`, `MAXMIND_LICENSE_KEY` and `GEOIP_DB_PATH` (for example `/var/data/GeoLite2-City.mmdb` on a persistent disk shared by the API and worker), then run `node dist/geoip-download.js`; the worker refreshes it every Wednesday. Show "This product includes GeoLite2 data created by MaxMind" wherever locations are shown, as the licence asks.

**Public website (plan 08):** adspherio.com is a separate project (`../adspherio-website`, its own Cloudflare Pages project). On the API set:

- `PUBLIC_SITE_URL` (default `https://adspherio.com`). It is the only origin CORS allows for `POST /api/v1/public/contact`, and where a no-JavaScript form post is redirected (`/contact/thanks`).
- `TURNSTILE_SECRET_KEY`, from Cloudflare → Turnstile → the widget → secret key. Set it together with the website's site key. Without it the Turnstile check is skipped; the rate limit (5 messages per IP per hour) and the spam trap still apply.

`/api/v1/public/sellers.json` must stay public: the website's `/sellers.json` reads it. On the web app set `VITE_PUBLIC_SITE_URL` (default `https://adspherio.com`); the logo, legal links and footer point there.

**Ad server (M6):** after the first deploy, run `node dist/fraud-update-ranges.js` once in the worker shell. It loads the AWS, Google Cloud, Oracle and DigitalOcean IP ranges into the blocklist; the worker refreshes them every Thursday. The worker also runs the spend batch every minute and the CTR check hourly.

**Video ads:** the API image includes ffmpeg. The `media` queue runs one video at a time per worker.

Before the first top-up, fill in the company invoice details in Admin → Platform settings (GSTIN, address, state and SAC code: confirm with your CA).

**First super admin** (once per environment): open the API service's Render shell and run `node dist/seed-admin.js --email <your email>`. It asks for the password (hidden) and refuses if a super admin already exists. 2FA is set up at the first login.

**Migration went wrong:** a failed migration is not marked as applied, and the deploy stops before the new release gets traffic. Fix it in a new commit. To undo the last applied migration, run `node dist/migrate.js down 1` in the Render shell (only for migrations that have a `down` step).

## How a deploy flows

1. A pull request is merged into `main`.
2. **CI** (`.github/workflows/ci.yml`) runs on `main`.
3. When CI passes, **Deploy → staging** (`.github/workflows/deploy.yml`) calls the Render deploy hooks for the API and the worker with `ref=<commit SHA>`, so Render builds exactly that commit.
4. Render builds the image, runs the pre-deploy command, starts the new API, and switches traffic only after `/ready` returns 200 (zero downtime). The worker restarts after running jobs finish (graceful shutdown).
5. **Cloudflare Pages** builds the web app from `main` on its own (Git integration) and publishes it to `staging-app`.
6. If `SENTRY_AUTH_TOKEN` is set, a Sentry release named after the commit SHA gets a `staging` deploy marker.

Every deploy is tagged with the commit SHA. The API reads it from `GIT_SHA` (or Render's `RENDER_GIT_COMMIT`) and uses it as the Sentry release.

## How to promote to production

Only a commit that passed CI and was checked on staging.

**Option A: manual run**

1. GitHub → **Actions** → **Deploy** → **Run workflow**.
2. **sha:** the commit that is live on staging (empty = latest `main`). Click **Run workflow**.
3. The `production` job waits for approval. Open it → **Review deployments** → tick `production` → **Approve and deploy**.
4. The job checks that CI passed for that commit, then calls the production deploy hooks.

**Option B: version tag**

```bash
git tag v0.1.0 <sha> && git push origin v0.1.0
```

Then approve the `production` job as above.

**Web app to production:** in Cloudflare Pages, production web deploys only on promotion (method agreed in Batch 5B; record it in `docs/runbooks/environments.md`).

After a production deploy, check:

```bash
curl -i https://api.adspherio.com/ready        # 200, mongo and redis "up"
```

and that `app.adspherio.com` loads, and that the release shows in Sentry with environment `production`.

## How to roll back

**API or worker (Render)**

1. Render dashboard → the service (`api` or `worker`) → **Events** (or **Deploys**).
2. Find the last good deploy → **Rollback** (or **⋯ → Redeploy**).
3. Render deploys that build again (health check first). Roll back the API and the worker to the same commit.
4. If the bad release changed the database (from DB-03 on), follow that migration's down steps first.

**Web app (Cloudflare Pages)**

1. Cloudflare dashboard → **Workers & Pages** → the Pages project → **Deployments**.
2. Find the last good deployment → **⋯** → **Rollback to this deployment**.

**Roll forward again:** merge the fix to `main` (staging deploys on its own), then promote that commit.

## Where environment variables live

Names only here; values are never in the repo.

| Where                                                   | What                                                                                                                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Render → service → **Environment**                      | All API/worker variables (see `apps/api/.env.example`), per environment                                                                                                 |
| Cloudflare Pages → **Settings → Variables**             | `VITE_API_URL`, `VITE_APP_ENV`, `VITE_SENTRY_DSN` (public!), `VITE_PUBLIC_SITE_URL`, and build-only `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` for source maps |
| GitHub → **Settings → Secrets and variables → Actions** | Deploy hooks per environment, `SENTRY_AUTH_TOKEN` (secret), `SENTRY_ORG` (variable)                                                                                     |
| Your machine, `apps/*/.env`                             | Local values only (copied from `.env.example`)                                                                                                                          |

### GitHub secrets used by `deploy.yml`

| Name                                   | Environment | What                                                                 |
| -------------------------------------- | ----------- | -------------------------------------------------------------------- |
| `RENDER_DEPLOY_HOOK_API_STAGING`       | staging     | Render → staging `api` → Settings → Deploy Hook                      |
| `RENDER_DEPLOY_HOOK_WORKER_STAGING`    | staging     | Render → staging `worker` → Settings → Deploy Hook                   |
| `RENDER_DEPLOY_HOOK_API_PRODUCTION`    | production  | Render → production `api` → Deploy Hook                              |
| `RENDER_DEPLOY_HOOK_WORKER_PRODUCTION` | production  | Render → production `worker` → Deploy Hook                           |
| `SENTRY_AUTH_TOKEN` (optional)         | both        | Sentry → Settings → Auth Tokens (scopes: project:releases, org:read) |
| `SENTRY_ORG` (variable, optional)      | repo        | Sentry organisation slug                                             |

A missing secret makes its step print a warning and skip; it never fails the workflow.
