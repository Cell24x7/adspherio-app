# Plan 01: Foundation & DevOps (FND) + Shared Package (SHR)

**Covers:** FND-01 to FND-11, SHR-01 to SHR-04 (15 tasks) from [phase-1-tasks.md](../phase-1-tasks.md)
**Result:** a working monorepo with:

- the API, a background worker and the web app running locally
- MongoDB, Redis, file storage and email running in Docker
- shared types and money/date utilities
- CI on every pull request
- staging deployed, with monitoring and alerts

**Machine checked on 2026-12-06:** Node 24.19, pnpm 11.24, Docker 29.7. Git remote is `github.com/lalitbansal40/adspherio`, with no commits yet.

---

## Part A: Decisions this plan uses

Confirm these before starting. Each one is used by the steps below.

| #   | Decision                                 | This plan uses                                                                                                                                                                                                                         | Other option                                               |
| --- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| D1  | Monorepo tool                            | **pnpm workspaces + Turborepo**                                                                                                                                                                                                        | Nx                                                         |
| D2  | Node version                             | **Node 24 LTS** (already installed)                                                                                                                                                                                                    | none                                                       |
| D3  | Module system                            | **ESM everywhere** (`"type": "module"`)                                                                                                                                                                                                | CommonJS                                                   |
| D4  | Build tool for packages and API          | **tsup** (fast, bundles the shared package into the API)                                                                                                                                                                               | plain `tsc`                                                |
| D5  | Dev runner for the API                   | **tsx watch**                                                                                                                                                                                                                          | nodemon + ts-node                                          |
| D6  | Test runner                              | **Vitest** (all packages) + Supertest (API)                                                                                                                                                                                            | Jest                                                       |
| D7  | Local file storage                       | ~~MinIO~~ → **RustFS** (S3-compatible). MinIO's official images are no longer public (found while building Batch 1)                                                                                                                    | Real dev bucket on R2                                      |
| D8  | Email provider                           | **Resend** for staging and production; **Mailpit** locally. Code uses an adapter, so it can switch to AWS SES later                                                                                                                    | AWS SES                                                    |
| D9  | Email templates                          | **React Email**                                                                                                                                                                                                                        | MJML                                                       |
| D10 | Hosting                                  | **Cloudflare:** DNS, Pages for web, R2 + CDN. **MongoDB Atlas:** Mumbai region. **Render:** API, worker and Redis-compatible Key Value, Singapore region                                                                               | AWS Mumbai (ECS + ElastiCache): closer but much more setup |
| D11 | Errors                                   | **Sentry**                                                                                                                                                                                                                             | none                                                       |
| D12 | Logs + uptime                            | **Better Stack** (logs and uptime in one)                                                                                                                                                                                              | Grafana Cloud + UptimeRobot                                |
| D13 | Metrics                                  | **prom-client** `/metrics` endpoint, scraped by Grafana Cloud (free tier)                                                                                                                                                              | Better Stack metrics                                       |
| D14 | SHR-02 scope (**changes the task file**) | Build the schema **foundation and common schemas now**. Each module's schemas (auth, campaigns and so on) are written inside that module's task. Writing them all now, before those APIs are designed, would mean rewriting them later | Write every module's schemas now                           |

### Changes found while building Batch 1 (2026-12-06)

| Planned           | Actual                              | Why                                                                                                                                                                          |
| ----------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript latest | **TypeScript 6.0**                  | TypeScript 7 (native) is not supported by typescript-eslint yet (needs `<6.1`)                                                                                               |
| `mongo:8` locally | **`mongo:8.2`**                     | MongoDB 8.0 and 8.3+ refuse to start on Linux kernels 6.19.0–7.0.13 (SERVER-121912); Docker Desktop's kernel here is 7.0.12. Atlas in staging and production is not affected |
| MinIO + `mc`      | **RustFS 1.0.7 + AWS CLI init job** | MinIO images are no longer publicly pullable                                                                                                                                 |
| Mailpit 1025/8025 | **1026/8026**                       | Another local project's Mailpit already uses 1025/8025. All infra ports can be overridden by env                                                                             |
| ESLint 9          | **ESLint 10**                       | Latest stable; flat config is the same                                                                                                                                       |

### Changes found while building Batch 4 (2026-12-06)

| Planned                                              | Actual                                                                     | Why                                                                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Final upload path `<purpose>/<yyyy>/<mm>/…`          | **`<purpose prefix>/<yyyy>/<mm>/…`** (e.g. `creatives/images/2026/12/…`)   | SHR-03 already gives every purpose a key prefix; the tmp key keeps the purpose name so confirm can read it back                           |
| `moveObject(fromKey, toKey)`                         | **`moveObject(bucket, fromKey, toKey)`**                                   | There are two buckets, like every other storage function                                                                                  |
| Type checks on Content-Type only (content in SEC-01) | **Plus a magic-bytes check on confirm** (first 16 bytes)                   | Browsers take a file's type from its extension, so a `.txt` renamed to `.png` would pass. SEC-01 still adds re-encoding and deeper checks |
| Email job data `{ emailLogId }`                      | **`{ emailLogId, props }`**                                                | The worker needs the props to render, and `emailLogs` must not store the body. Props live only in Redis until the job is removed          |
| S3 SDK defaults                                      | **`requestChecksumCalculation: 'WHEN_REQUIRED'`**                          | New AWS SDKs add CRC32 checksums to presigned PUTs, which browsers cannot send                                                            |
| Logo uploaded by a script                            | **Local: `s3-init` uploads it; staging/production: `brand:upload` script** | `pnpm infra:reset` gives a working email logo with no extra step                                                                          |
| `@react-email/components` only                       | **Plus `@react-email/ui`** (dev)                                           | React Email 6's preview server needs it                                                                                                   |
| `packages/shared` built for ES2017                   | **ES2020**                                                                 | The money split's BigInt fallback needs ES2020 (esbuild warned)                                                                           |
| Tests share Redis DB 0                               | **Tests use Redis DB 1 and a random queue prefix**                         | Tests never touch local dev jobs                                                                                                          |

### Changes found while building Batch 5A (2026-12-06)

| Planned                                        | Actual                                                                                             | Why                                                                                                                                                                       |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI with a Redis service only                   | **Redis, RustFS (S3) and Mailpit service containers**; buckets made by `infra/s3/init.sh`          | Every integration test (queues, uploads, SMTP) runs in CI instead of being skipped                                                                                        |
| `gitleaks/gitleaks-action`                     | **gitleaks CLI in Docker** (`zricethezav/gitleaks:v8.30.1`)                                        | No licence key needed; PRs scan their own commits, pushes to `main` the full history                                                                                      |
| `CMD node --enable-source-maps dist/server.js` | **`node --enable-source-maps --import ./dist/instrument.js dist/server.js`** (same for the worker) | Sentry's ESM setup loads its instrumentation with `--import` before the app                                                                                               |
| `sendDefaultPii: false`                        | **`dataCollection: NO_PERSONAL_DATA`** (`apps/api/src/lib/sentry.ts`)                              | Sentry SDK v11 replaced `sendDefaultPii`; also turns off bodies, query strings, DB query data, job data and stack-frame variables                                         |
| Sentry Express error handler                   | **`expressIntegration({ shouldHandleError: false })` + our error handler reports every 5xx**       | `setupExpressErrorHandler` is deprecated in v11; this way 4xx (validation, not found) never reach Sentry and our handler still sends the response                         |
| API source maps uploaded with `sentry-cli`     | **Not uploaded; Sentry release + deploy marker only**                                              | `node --enable-source-maps` already turns API stack traces into TypeScript lines before Sentry sees them. Web maps are uploaded by the Vite plugin (hidden, then deleted) |
| `_redirects` SPA fallback                      | **No `_redirects`**                                                                                | Cloudflare Pages serves `index.html` for unknown paths when the build has no top-level `404.html`                                                                         |
| `GIT_SHA` from the build                       | **`GIT_SHA`, else Render's `RENDER_GIT_COMMIT`**                                                   | Render sets the commit on every deploy, so no build argument is needed there                                                                                              |
| Logger pretty output when `APP_ENV=local`      | **Only when also `NODE_ENV` is not `production`**                                                  | `pino-pretty` is a dev dependency and is not in the Docker image                                                                                                          |
| Pushes through pull requests                   | **Batches 1–5A pushed straight to `main`**                                                         | Requested by the project owner; branch protection (`docs/runbooks/github-setup.md`) turns on PR-only merges from 5B                                                       |

### Accounts you need to create (needed only from FND-10 onward)

| Account                                   | Needed for                              | When          |
| ----------------------------------------- | --------------------------------------- | ------------- |
| Domain name (for example `adspherio.com`) | All environments                        | Before FND-10 |
| Cloudflare (free)                         | DNS, web hosting, R2 storage, CDN       | FND-10        |
| MongoDB Atlas                             | Database                                | FND-10        |
| Render                                    | API, worker, Redis                      | FND-10        |
| Resend                                    | Email sending (domain must be verified) | FND-10        |
| Sentry (free tier)                        | Error tracking                          | FND-11        |
| Better Stack (free tier)                  | Logs and uptime                         | FND-11        |
| Grafana Cloud (free tier)                 | Metrics                                 | FND-11        |

FND-01 to FND-09 and SHR-01 to SHR-04 need **no accounts**. Everything runs locally.

---

## Part B: Batches and order

| Batch | Tasks                          | Why together                                       | Check at the end                                                      |
| ----- | ------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------- |
| **1** | FND-01, FND-02, FND-03, FND-04 | Repo, tooling, env and local infrastructure        | `pnpm dev` starts everything; Docker services are healthy             |
| **2** | SHR-01, SHR-02, SHR-03, SHR-04 | Everything else imports these                      | All shared unit tests pass                                            |
| **3** | FND-05                         | The API base that every feature builds on          | Sample endpoint shows validation, logging and error format            |
| **4** | FND-06, FND-07, FND-08         | Jobs, files and email (email is sent through jobs) | Test job runs; browser upload works; branded email arrives in Mailpit |
| **5** | FND-09, FND-10, FND-11         | CI, deployment and monitoring                      | Pull request checks run; staging is live; alerts fire                 |

**After every batch:**

- lint, typecheck and tests pass
- tick the boxes in `phase-1-tasks.md`
- commit

---

## Part C: Final folder structure (after all 15 tasks)

```
adspherio/
├── .github/
│   ├── workflows/ci.yml
│   ├── workflows/deploy.yml
│   ├── dependabot.yml
│   └── pull_request_template.md
├── .husky/pre-commit
├── apps/
│   ├── api/
│   │   ├── src/
│   │   │   ├── server.ts            # starts HTTP server
│   │   │   ├── worker.ts            # starts background worker
│   │   │   ├── app.ts               # builds the Express app (used by server and tests)
│   │   │   ├── routes.ts            # mounts all module routers under /api/v1
│   │   │   ├── config/env.ts        # Zod-validated env
│   │   │   ├── lib/                 # logger, db, redis, errors, http helpers, storage, metrics, sentry
│   │   │   ├── middleware/          # requestId, validate, errorHandler, notFound
│   │   │   ├── jobs/                # queues, scheduler, processors
│   │   │   ├── emails/              # React Email templates + layout
│   │   │   └── modules/
│   │   │       ├── health/
│   │   │       ├── system/          # dev-only test endpoints
│   │   │       └── uploads/
│   │   ├── test/
│   │   ├── Dockerfile
│   │   ├── .env.example
│   │   ├── tsup.config.ts
│   │   └── vitest.config.ts
│   └── web/
│       ├── src/ (main.tsx, App.tsx, config/env.ts, dev/UploadTest.tsx)
│       ├── public/_headers          # Cloudflare cache rules
│       ├── .env.example
│       └── vite.config.ts
├── packages/
│   ├── shared/
│   │   └── src/
│   │       ├── enums/
│   │       ├── schemas/
│   │       ├── constants/
│   │       ├── money/
│   │       ├── dates/
│   │       └── index.ts
│   └── ad-tag/
│       └── src/index.ts             # placeholder until TAG-01
├── assets/brand/adspherio-logo.svg
├── docs/
├── infra/docker-compose.yml
├── scripts/                         # check-size.mjs, gen-secret.mjs
├── .editorconfig  .gitattributes  .gitignore  .npmrc  .nvmrc
├── .prettierrc  .prettierignore  eslint.config.js
├── package.json  pnpm-workspace.yaml  turbo.json  tsconfig.base.json
└── README.md
```

**Package names:** `@adspherio/api`, `@adspherio/web`, `@adspherio/shared`, `@adspherio/ad-tag`.

**Local ports:**

| Service             | Port                                                                         |
| ------------------- | ---------------------------------------------------------------------------- |
| API                 | 4000                                                                         |
| Web                 | 5173                                                                         |
| MongoDB             | 27017                                                                        |
| Redis               | 6379                                                                         |
| S3 storage (RustFS) | 9000                                                                         |
| S3 console          | 9001                                                                         |
| Mailpit SMTP        | 1026 (changed from 1025 because another local Mailpit used it; configurable) |
| Mailpit UI          | 8026 (configurable)                                                          |

---

# BATCH 1: Repo, tooling, env, local infrastructure

## FND-01 · Monorepo setup

### Step 1: Root files

1. `package.json` (root):
   - `"private": true`, `"type": "module"`
   - `"packageManager": "pnpm@11.24.0"` (exact version, so everyone uses the same pnpm)
   - `"engines": { "node": ">=24 <25" }`
   - Scripts:

     | Script         | Runs                                                      |
     | -------------- | --------------------------------------------------------- |
     | `dev`          | `turbo run dev`                                           |
     | `build`        | `turbo run build`                                         |
     | `lint`         | `turbo run lint`                                          |
     | `typecheck`    | `turbo run typecheck`                                     |
     | `test`         | `turbo run test`                                          |
     | `format`       | `prettier --write .`                                      |
     | `format:check` | `prettier --check .`                                      |
     | `infra:up`     | `docker compose -f infra/docker-compose.yml up -d --wait` |
     | `infra:down`   | `docker compose -f infra/docker-compose.yml down`         |
     | `infra:reset`  | `down -v`, then `up` (deletes all local data)             |
     | `infra:logs`   | Docker Compose logs                                       |
     | `gen:secret`   | `node scripts/gen-secret.mjs`                             |
2. `pnpm-workspace.yaml`: packages `apps/*` and `packages/*`.
3. `.nvmrc`: `24`.
4. `.npmrc`: `engine-strict=true`.
5. `.editorconfig`: 2 spaces, LF, UTF-8, final newline, trim trailing whitespace.
6. `.gitattributes`: `* text=auto eol=lf`.
7. `.gitignore`:
   - `node_modules/`, `dist/`, `build/`, `.turbo/`, `coverage/`, `*.log`, `.DS_Store`
   - `.env`, `.env.*` and `!.env.example`
   - `.vscode/*` but `!.vscode/extensions.json`
   - **The existing empty root `.env` becomes ignored.** It is empty and unused, so it can be deleted.

### Step 2: Turborepo

1. Install `turbo` as a root dev dependency.
2. `turbo.json` tasks:

   | Task        | Settings                                                                                        |
   | ----------- | ----------------------------------------------------------------------------------------------- |
   | `build`     | `dependsOn: ["^build"]`, `outputs: ["dist/**"]`                                                 |
   | `dev`       | `dependsOn: ["^build"]` (shared is built before apps start), `cache: false`, `persistent: true` |
   | `lint`      | `dependsOn: ["^build"]`                                                                         |
   | `typecheck` | `dependsOn: ["^build"]`                                                                         |
   | `test`      | `dependsOn: ["^build"]`, `outputs: ["coverage/**"]`                                             |

3. Add `.env*` files to `globalDependencies`, so an env change clears the cache.

### Step 3: Minimal packages (placeholders, filled in later tasks)

1. **`packages/shared`:**
   - `package.json`: name `@adspherio/shared`, `"type": "module"`, `"sideEffects": false`
   - `exports` for `.`, `./enums`, `./schemas`, `./constants`, `./money` and `./dates`, each with `types` and `import` pointing to `dist`
   - Subpath imports keep the ad tag and web bundles small
   - `tsup.config.ts`: one entry per subpath, ESM, `dts: true`, `clean: true`
   - Scripts: `build`, `dev` (`tsup --watch`), `typecheck`, `lint`, `test`
   - `src/index.ts` exports a single `VERSION` constant for now
2. **`apps/api`:**
   - `package.json` with dependencies `express` and `@adspherio/shared` (`workspace:*`)
   - `src/server.ts` starts Express on port 4000 with `GET /health` → `{ ok: true }`
   - Script `dev`: `tsx watch --env-file-if-exists=.env src/server.ts`
   - Scripts `build` (tsup) and `start` (`node dist/server.js`)
3. **`apps/web`:**
   - Created with `pnpm create vite` (React + TypeScript template), then demo files removed
   - `App.tsx` shows "Adspherio web is running" and the result of calling `/api/health`
   - `vite.config.ts`: dev proxy `/api` → `http://localhost:4000`
   - With the proxy, cookies work on localhost (matters for AUTH-02)
4. **`packages/ad-tag`:**
   - `src/index.ts` placeholder
   - tsup builds one minified **IIFE** file, `dist/tag.js`, target `es2017`, no dependencies

### Step 4: Brand asset and README

1. Move `adspherio-logo.svg` to `assets/brand/adspherio-logo.svg`.
2. `README.md`:
   - Prerequisites: Node 24 (nvm or fnm), `corepack enable`, Docker Desktop or OrbStack
   - First run: `pnpm install` → `pnpm infra:up` → copy `.env.example` files to `.env` → `pnpm dev`
   - URLs and ports table
   - Common problems: port busy, Docker not running, wrong Node version
   - Links to `docs/phase-1-tasks.md` and this plan

### Step 5: Check

- [ ] `pnpm install` works with no warnings about the engine or pnpm version
- [ ] `pnpm dev` builds shared first, then starts API (4000) and web (5173)
- [ ] The web page shows the API health result through the proxy
- [ ] `git status` does not show `.env`

---

## FND-02 · TypeScript, lint and format

### Step 1: TypeScript

1. `tsconfig.base.json` (root):

   | Setting                            | Value                                                                                  |
   | ---------------------------------- | -------------------------------------------------------------------------------------- |
   | `target`                           | `ES2022`                                                                               |
   | `module`                           | `ESNext`                                                                               |
   | `moduleResolution`                 | `Bundler` (all code runs through tsup, tsx or Vite, so no `.js` extensions in imports) |
   | `strict`                           | `true`                                                                                 |
   | `noUncheckedIndexedAccess`         | `true`                                                                                 |
   | `noImplicitOverride`               | `true`                                                                                 |
   | `noFallthroughCasesInSwitch`       | `true`                                                                                 |
   | `forceConsistentCasingInFileNames` | `true`                                                                                 |
   | `isolatedModules`                  | `true`                                                                                 |
   | `verbatimModuleSyntax`             | `true`                                                                                 |
   | `resolveJsonModule`                | `true`                                                                                 |
   | `skipLibCheck`                     | `true`                                                                                 |
   | `declaration`                      | `false` (tsup makes types for shared)                                                  |

2. Each package has its own `tsconfig.json` that extends the base:
   - `api`: `types: ["node"]`; path alias `@/*` → `src/*` (tsx and tsup both read tsconfig paths)
   - `web`: `lib: ["ES2022", "DOM", "DOM.Iterable"]`, `jsx: "react-jsx"`; `@/*` alias also set in `vite.config.ts`
   - `ad-tag`: `target: "ES2017"`, `lib: ["ES2017", "DOM"]`
   - `shared`: no DOM and no Node types, so it can run anywhere
3. Every package has a `typecheck` script: `tsc --noEmit`.

### Step 2: ESLint 9 (flat config, one file at root)

1. Install: `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `eslint-config-prettier`, `globals`.
2. Configure `eslint.config.js`:
   - `@eslint/js` recommended + `typescript-eslint` recommended, with type-aware linting through `projectService`
   - **Important rules:**
     - `@typescript-eslint/no-floating-promises`: error (unawaited promises are a common money-bug source)
     - `@typescript-eslint/no-misused-promises`: error
     - `@typescript-eslint/consistent-type-imports`: error
     - `@typescript-eslint/no-unused-vars`: error, but names starting with `_` are allowed
     - `no-console`: warn (use the logger); off for `scripts/`
     - `eqeqeq`: error
   - React rules only for `apps/web/**`
   - Browser globals for `web` and `ad-tag`, Node globals for `api` and `scripts`
   - Ignore `dist`, `coverage` and `.turbo`
   - `eslint-config-prettier` last
3. Every package has a `lint` script: `eslint .`.

### Step 3: Prettier

1. `.prettierrc`: `semi: true`, `singleQuote: true`, `trailingComma: "all"`, `printWidth: 100`.
2. `.prettierignore`: `dist`, `coverage`, `.turbo`, `pnpm-lock.yaml`, `*.pdf`.
3. The Tailwind class-sorting Prettier plugin is added later, in UI-01.

### Step 4: Vitest base

1. Every package has a `vitest.config.ts` and a `test` script: `vitest run`.
2. Every package has one sample test, so `pnpm test` is green from day one.

### Step 5: Git hooks

1. Install `husky` and `lint-staged`; run `husky init`.
2. `.husky/pre-commit` runs `pnpm exec lint-staged`.
3. `lint-staged` config in the root `package.json`:
   - `*.{ts,tsx}`: `eslint --fix`, then `prettier --write`
   - `*.{json,md,yml,yaml,css}`: `prettier --write`
4. Typecheck and tests are **not** in the hook (too slow); CI runs them.

### Step 6: Editor

1. `.vscode/extensions.json` recommends the ESLint, Prettier, Tailwind CSS and Vitest extensions.

### Step 7: Check

- [ ] `pnpm lint`, `pnpm typecheck` and `pnpm test` all pass
- [ ] A floating promise added on purpose fails lint
- [ ] A commit runs the hook and formats staged files

---

## FND-03 · Environment config

### Step 1: API env schema (`apps/api/src/config/env.ts`)

1. Parse `process.env` with Zod. Coerce numbers and booleans.
2. If anything is wrong, print **every** problem as a list (never the values) and exit with code 1.
3. Export one frozen, typed `env` object. No other file reads `process.env`.
4. Variables in this plan:

   | Variable                                   | Example (local)                                             | Used by                                                                              |
   | ------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
   | `NODE_ENV`                                 | `development`                                               | All                                                                                  |
   | `APP_ENV`                                  | `local` / `test` / `staging` / `production`                 | All (separate from `NODE_ENV`, because staging also runs with `NODE_ENV=production`) |
   | `PORT`                                     | `4000`                                                      | FND-05                                                                               |
   | `LOG_LEVEL`                                | `debug`                                                     | FND-05                                                                               |
   | `API_PUBLIC_URL`                           | `http://localhost:4000`                                     | FND-05                                                                               |
   | `WEB_APP_URL`                              | `http://localhost:5173`                                     | FND-05, FND-08                                                                       |
   | `CORS_ORIGINS`                             | `http://localhost:5173` (comma separated)                   | FND-05                                                                               |
   | `TRUST_PROXY`                              | `0` locally, `1` behind Render or Cloudflare                | FND-05                                                                               |
   | `MONGODB_URI`                              | `mongodb://localhost:27017/adspherio?directConnection=true` | FND-05                                                                               |
   | `REDIS_URL`                                | `redis://localhost:6379`                                    | FND-06                                                                               |
   | `BULL_BOARD_USER`, `BULL_BOARD_PASSWORD`   | (dev values)                                                | FND-06                                                                               |
   | `S3_ENDPOINT`                              | `http://localhost:9000`                                     | FND-07                                                                               |
   | `S3_REGION`                                | `auto`                                                      | FND-07                                                                               |
   | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | (MinIO dev keys)                                            | FND-07                                                                               |
   | `S3_FORCE_PATH_STYLE`                      | `true` locally                                              | FND-07                                                                               |
   | `S3_BUCKET_PUBLIC`, `S3_BUCKET_PRIVATE`    | `adspherio-public`, `adspherio-private`                     | FND-07                                                                               |
   | `PUBLIC_ASSETS_URL`                        | `http://localhost:9000/adspherio-public`                    | FND-07                                                                               |
   | `EMAIL_PROVIDER`                           | `smtp` / `resend`                                           | FND-08                                                                               |
   | `EMAIL_FROM`                               | `Adspherio <no-reply@adspherio.com>`                        | FND-08                                                                               |
   | `SMTP_HOST`, `SMTP_PORT`                   | `localhost`, `1025`                                         | FND-08                                                                               |
   | `RESEND_API_KEY`                           | (staging and production only)                               | FND-08                                                                               |
   | `SUPPORT_EMAIL`, `SUPPORT_PHONE`           | (values)                                                    | FND-08                                                                               |
   | `SENTRY_DSN`                               | empty locally                                               | FND-11                                                                               |
   | `METRICS_TOKEN`                            | (secret)                                                    | FND-11                                                                               |
   | `DATA_ENCRYPTION_KEY`                      | (secret, `pnpm gen:secret`)                                 | DB-01 (added in plan 02)                                                             |

5. Required-ness depends on the environment. For example, `RESEND_API_KEY` is required only when `EMAIL_PROVIDER=resend`, and `SENTRY_DSN` only in staging and production.
6. Later tasks add their own variables here (JWT secrets in AUTH, Razorpay in WAL, MaxMind in GEO). **Rule:** every new variable goes into the schema **and** `.env.example` in the same commit.

### Step 2: Env files

1. `apps/api/.env.example`: every variable, with a comment explaining it and a safe local default.
2. `apps/api/.env.test`: committed, no secrets; used by Vitest.
3. `apps/web/.env.example`:
   - `VITE_API_URL` (`/api` locally)
   - `VITE_APP_ENV`
   - `VITE_SENTRY_DSN`
4. `apps/web/src/config/env.ts` validates `import.meta.env` with Zod. Types go in `vite-env.d.ts`.
5. **Rule:** only public values go in `VITE_` variables, because they end up in the browser bundle.

### Step 3: Secret helper

1. `scripts/gen-secret.mjs` prints a 48-byte random base64url string (for JWT, HMAC and encryption keys later).

### Step 4: Check

- [ ] Remove `MONGODB_URI` → the API refuses to start with a clear list of problems
- [ ] Restore it → the API starts
- [ ] `git status` shows `.env.example` but never `.env`

---

## FND-04 · Local infrastructure (`infra/docker-compose.yml`)

### Step 1: Services

| Service      | Image             | Details                                                                                                                                                                                                                                                                                                                                 |
| ------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mongo`      | `mongo:8`         | Command: `--replSet rs0 --bind_ip_all`. Volume `mongo-data`. **Healthcheck runs `rs.initiate()` if the replica set is not set up yet**, with member host `localhost:27017`. The app connects with `directConnection=true`, which works from both the host and containers. A replica set is needed for **transactions** (wallet ledger). |
| `redis`      | `redis:7-alpine`  | `--appendonly yes`, volume `redis-data`, healthcheck `redis-cli ping`. Default policy `noeviction` (BullMQ needs this).                                                                                                                                                                                                                 |
| `minio`      | `minio/minio`     | `server /data --console-address :9001`, dev access keys, volume `minio-data`, healthcheck on `/minio/health/live`.                                                                                                                                                                                                                      |
| `minio-init` | `minio/mc`        | Runs once after MinIO is healthy:<br>• creates buckets `adspherio-public` (anonymous download) and `adspherio-private` (no anonymous access)<br>• adds a lifecycle rule that deletes `tmp/` objects after 1 day (used by FND-07)                                                                                                        |
| `mailpit`    | `axllent/mailpit` | SMTP 1025, web UI 8025.                                                                                                                                                                                                                                                                                                                 |

### Step 2: Scripts and docs

1. `pnpm infra:up` waits until every healthcheck passes (`--wait`).
2. The README explains:
   - how to open MongoDB Compass (`mongodb://localhost:27017/?directConnection=true`)
   - the MinIO console at `localhost:9001`
   - the Mailpit UI at `localhost:8025`

### Step 3: Check

- [ ] `pnpm infra:up` finishes with all services healthy
- [ ] In `mongosh`, `rs.status().ok` is `1`
- [ ] Both buckets exist; a file in the public bucket opens in a browser without login
- [ ] `pnpm infra:reset` wipes everything and comes back healthy
- [ ] A new developer can go from clone to running in under 10 minutes by following the README

**Batch 1 done:** commit, tick FND-01 to FND-04.

---

# BATCH 2: Shared package

Everything in `packages/shared` must run in the browser, in Node and in the ad tag. So: **no Node-only or DOM-only APIs**, and no heavy dependencies. Zod is the only runtime dependency.

## SHR-01 · Shared types and enums (`src/enums/`)

### Step 1: Pattern

Each enum is a `const` object. From it, export the union type and a Zod enum:

```ts
export const Role = { Admin: 'admin', Advertiser: 'advertiser', Publisher: 'publisher' } as const;
export type Role = (typeof Role)[keyof typeof Role];
export const RoleSchema = z.enum(Role);
```

Values are lowercase `snake_case` strings, because they are stored in MongoDB and must never change once data exists.

### Step 2: Enums to create

| File           | Enum                       | Values                                                                                                                                                                                                                                           |
| -------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `roles.ts`     | `Role`                     | `admin`, `advertiser`, `publisher`                                                                                                                                                                                                               |
| `account.ts`   | `AccountStatus`            | `pending_email`, `pending_profile`, `pending_approval`, `active`, `rejected`, `suspended`                                                                                                                                                        |
|                | `PublisherType`            | `individual`, `business`                                                                                                                                                                                                                         |
|                | `AccountRejectionReason`   | `incomplete_details`, `invalid_details`, `policy_violation`, `other`                                                                                                                                                                             |
| `site.ts`      | `SiteStatus`               | `pending_verification`, `verified`, `pending_approval`, `approved`, `rejected`, `blocked`                                                                                                                                                        |
|                | `VerificationMethod`       | `meta_tag`, `html_file`, `dns_txt`                                                                                                                                                                                                               |
|                | `SiteRejectionReason`      | `low_quality_content`, `policy_violation`, `not_enough_content`, `ownership_issue`, `other`                                                                                                                                                      |
| `adUnit.ts`    | `AdUnitStatus`             | `active`, `paused`, `archived`                                                                                                                                                                                                                   |
|                | `PlacementLabel`           | `header`, `sidebar`, `in_content`, `footer`, `other`                                                                                                                                                                                             |
|                | `NoFillBehavior`           | `collapse`, `fallback_html`, `blank`                                                                                                                                                                                                             |
| `ad.ts`        | `AdFormat`                 | `banner`, `video` (native and interstitial are added in Phase 2)                                                                                                                                                                                 |
|                | `PricingModel`             | `cpm`, `cpc`, `cpv`                                                                                                                                                                                                                              |
|                | `PRICING_MODELS_BY_FORMAT` | banner → `cpm`, `cpc`; video → `cpm`, `cpv`                                                                                                                                                                                                      |
|                | `AdStatus`                 | `draft`, `pending_review`, `approved`, `rejected`, `paused`, `archived`                                                                                                                                                                          |
|                | `AdRejectionReason`        | `misleading`, `prohibited_content`, `broken_link`, `low_quality`, `wrong_category`, `other`                                                                                                                                                      |
| `campaign.ts`  | `CampaignStatus`           | `draft`, `pending_review`, `rejected`, `scheduled`, `active`, `paused`, `paused_by_admin`, `paused_insufficient_funds`, `daily_budget_reached`, `completed`, `stopped`                                                                           |
|                | `PlacementType`            | `all`, `categories`, `sites`                                                                                                                                                                                                                     |
|                | `DeliveryPacing`           | `even`, `asap`                                                                                                                                                                                                                                   |
| `targeting.ts` | `DeviceType`               | `mobile`, `tablet`, `desktop`, `other`                                                                                                                                                                                                           |
|                | `OperatingSystem`          | `android`, `ios`, `windows`, `macos`, `other`                                                                                                                                                                                                    |
|                | `GeoLevel`                 | `country`, `state`, `city`, `pincode`, `radius`                                                                                                                                                                                                  |
| `events.ts`    | `EventType`                | `ad_request`, `served`, `rendered`, `viewable`, `click`, `video_start`, `video_q25`, `video_q50`, `video_q75`, `video_complete`, `video_view`, `video_skip`, `video_mute`, `video_unmute`, `ad_close`                                            |
|                | `InvalidTrafficReason`     | `invalid_token`, `expired_token`, `duplicate`, `bot_user_agent`, `headless_browser`, `datacenter_ip`, `blocked_ip`, `ip_rate_limit`, `click_without_impression`, `click_too_fast`, `repeated_click`, `domain_mismatch`, `publisher_self_traffic` |
| `money.ts`     | `LedgerEntryType`          | `topup_credit`, `promo_credit`, `spend_debit`, `ivt_reversal_credit`, `refund_hold`, `refund_hold_release`, `refund_debit`, `adjustment_credit`, `adjustment_debit`                                                                              |
|                | `PaymentStatus`            | `created`, `pending`, `captured`, `failed`, `refunded`, `partially_refunded`                                                                                                                                                                     |
|                | `RefundStatus`             | `requested`, `approved`, `processing`, `completed`, `rejected`, `failed`                                                                                                                                                                         |
|                | `KycStatus`                | `not_submitted`, `pending_review`, `approved`, `rejected`                                                                                                                                                                                        |
|                | `PayoutMethod`             | `bank_transfer`, `upi`                                                                                                                                                                                                                           |
|                | `PayoutStatus`             | `pending`, `approved`, `processing`, `paid`, `failed`, `on_hold`, `rejected`                                                                                                                                                                     |
|                | `EarningStage`             | `estimated`, `finalised`, `available`, `paid`, `on_hold`                                                                                                                                                                                         |
| `errors.ts`    | `ErrorCode`                | `VALIDATION_ERROR` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `PAYLOAD_TOO_LARGE` (413), `RATE_LIMITED` (429), `INTERNAL_ERROR` (500), `SERVICE_UNAVAILABLE` (503)                                     |
|                | `ERROR_HTTP_STATUS`        | Map from each code to its HTTP status                                                                                                                                                                                                            |

### Step 3: Notes

1. Notification types and audit action names are added in NTF and ADM. They are not needed yet.
2. `src/enums/index.ts` re-exports everything; it is also available as `@adspherio/shared/enums`.

### Step 4: Check

- [ ] A test confirms every enum value is unique and lowercase `snake_case` (error codes: UPPER_CASE)
- [ ] A test confirms every `ErrorCode` has an HTTP status

---

## SHR-02 · Zod schemas: foundation and common schemas (`src/schemas/`)

Scope follows decision **D14**: build the foundation now; module schemas are written in each module's task.

### Step 1: Common field schemas (`common.ts`)

| Schema         | Rule                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `objectId`     | 24-character hex string                                                                                    |
| `email`        | Trimmed, lowercased, valid email, max 254 characters                                                       |
| `password`     | 8–128 characters, at least one letter and one number. It is only checked, never changed                    |
| `personName`   | Trimmed, 2–100 characters                                                                                  |
| `indianMobile` | Accepts `9876543210`, `+91 98765 43210` or `09876543210` → stored as `+919876543210`. Must start with 6–9  |
| `pincode`      | 6 digits, first digit 1–9                                                                                  |
| `gstin`        | 15 characters, correct pattern, **state code 01–38 valid**, and **checksum character verified**            |
| `pan`          | `AAAAA9999A` pattern; 4th letter checked (P for person, C for company, and so on)                          |
| `ifsc`         | `^[A-Z]{4}0[A-Z0-9]{6}$`                                                                                   |
| `upiId`        | `name@bank` pattern                                                                                        |
| `httpsUrl`     | Valid URL, must be `https`, max 2,048 characters                                                           |
| `domain`       | Strips `http(s)://`, `www.`, path and port; lowercased; valid hostname; not an IP address; not `localhost` |
| `paise`        | Safe integer ≥ 0                                                                                           |
| `percentBps`   | Integer 0–10,000 (basis points: 30% = 3,000)                                                               |
| `isoDate`      | `YYYY-MM-DD`                                                                                               |
| `isoDateTime`  | ISO 8601 with timezone                                                                                     |
| `dateRange`    | `from` and `to`, with `from ≤ to` and a maximum length (366 days)                                          |

### Step 2: API envelope (`api.ts`)

1. Success: `{ success: true, data: T, meta?: {...} }`.
2. Error: `{ success: false, error: { code: ErrorCode, message: string, details?: FieldError[], requestId: string } }`.
3. `FieldError`: `{ path: string, message: string }`. The web form library maps these to form fields (UI-05).
4. Helper `apiSuccess(schema)` builds a typed response schema for any `data` type.

### Step 3: Pagination and lists (`pagination.ts`)

1. Query: `page` (≥ 1, default 1), `limit` (1–100, default 20), `sort` (for example `-createdAt`), `q` (search text, max 100 characters). Numbers are converted from query strings.
2. Response `meta`: `{ page, limit, total, totalPages }`.
3. Helper `paginated(itemSchema)` builds the list response schema.

### Step 4: Rules for module schemas (later tasks)

1. File per module: `src/schemas/<module>.ts` (for example `auth.ts`, `campaign.ts`).
2. Each endpoint has `<Name>RequestSchema` and `<Name>ResponseSchema`, with types from `z.infer`.
3. Objects are **strict** (unknown keys rejected). This also blocks MongoDB operator injection in request bodies.
4. **Update `phase-1-tasks.md` SHR-02** to say: "Foundation and common schemas here; module schemas are created inside each module's task."

### Step 5: Check

- [ ] Tests for each common schema, with valid and invalid examples (real-format GSTIN, PAN, IFSC, UPI, phone and domain cases)
- [ ] The GSTIN checksum test uses a known-valid number and the same number with one character changed

---

## SHR-03 · Constants and seed lists (`src/constants/`)

**Rule:** constants are **hard limits and defaults**. Values an admin can change live in settings (ADM-05). The defaults here are used to seed settings.

### Step 1: Ad sizes (`adSizes.ts`)

1. Each banner size has: `{ key: '300x250', width: 300, height: 250, name: 'Medium Rectangle', devices: [...] }`.
2. The list:

   | Size    | Name                |
   | ------- | ------------------- |
   | 300×250 | Medium Rectangle    |
   | 336×280 | Large Rectangle     |
   | 728×90  | Leaderboard         |
   | 970×90  | Large Leaderboard   |
   | 970×250 | Billboard           |
   | 468×60  | Banner              |
   | 320×50  | Mobile Banner       |
   | 320×100 | Large Mobile Banner |
   | 160×600 | Wide Skyscraper     |
   | 300×600 | Half Page           |

### Step 2: Creative rules (`creativeRules.ts`)

1. **Banner:**
   - Types: JPEG, PNG, GIF, WebP
   - Default maximum size: 150 KB
   - Hard maximum: 500 KB
2. **Video:**
   - Types: MP4 (H.264) and WebM
   - Default maximum size: 30 MB; hard maximum: 100 MB
   - Default maximum length: 60 seconds; minimum: 5 seconds
   - Aspect ratios: 16:9, 9:16, 1:1
   - Default skip-after: 5 seconds
3. Each file type is listed by MIME type **and** extension.

### Step 3: Categories (`categories.ts`)

1. Seed list: `{ slug, name, sensitive }`.
2. **Normal:** news, games, education, technology, sports, fashion, food, finance, entertainment, travel, automobile, real-estate, jobs, shopping, lifestyle, business, kids-family, music, movies-tv, other.
3. **Sensitive (off by default for publishers):** alcohol, gambling, dating, political, crypto, health-medicine.

### Step 4: Indian states (`indianStates.ts`)

1. All states and union territories: `{ code: 'MH', gstCode: '27', name: 'Maharashtra', type: 'state' | 'ut' }`.
2. Must include:
   - Ladakh (38)
   - the merged Dadra and Nagar Haveli and Daman and Diu (26)
   - Andhra Pradesh with the current code (37)
   - Telangana (36)
3. **Check the final list against the official GST portal state code list** before committing.
4. Helper `stateByGstCode()`, used for place of supply on invoices.

### Step 5: Languages and other lists (`targeting.ts`)

1. Languages (ISO 639-1):
   - English
   - Hindi
   - Bengali, Telugu, Marathi, Tamil, Urdu, Gujarati
   - Kannada, Malayalam, Odia, Punjabi, Assamese
2. Device and OS display labels.
3. Placement label display names.

### Step 6: Defaults (`defaults.ts`)

1. `DEFAULT_SETTINGS` holds every value from section 0.3 of the task file, as integers:

   | Setting                 | Value                                                     |
   | ----------------------- | --------------------------------------------------------- |
   | Commission              | 3,000 bps                                                 |
   | GST                     | 1,800 bps                                                 |
   | Minimum top-up          | 50,000 paise                                              |
   | Minimum campaign budget | 1,00,000 paise                                            |
   | Minimum daily budget    | 20,000 paise                                              |
   | Floors (in paise)       | Banner CPM 1,500; Banner CPC 200; Video CPM 4,000; CPV 50 |
   | CPV view                | 10 seconds                                                |
   | Viewability             | 50% for 1,000 ms (banner); 2,000 ms (video)               |
   | Payout threshold        | 1,00,000 paise                                            |
   | Payout day              | 21                                                        |
   | Hold days               | 15                                                        |
   | Raw event retention     | 90 days                                                   |

2. Other constants:
   - `TIMEZONE = 'Asia/Kolkata'`
   - `CURRENCY = 'INR'`
   - `IST_OFFSET_MINUTES = 330`

### Step 7: Check

- [ ] Tests:
  - [ ] Size keys are unique
  - [ ] Category slugs are unique
  - [ ] State GST codes are unique, two digits, and within 01–38
  - [ ] Every default setting is a valid integer

---

## SHR-04 · Money and date utilities

### Step 1: Units (`src/money/units.ts`)

1. **Paise** (whole number): used for wallets, ledger, invoices, payouts, budgets and bids. ₹1 = 100 paise.
2. **Micros** (whole number): used for per-event costs and batches. ₹1 = 1,000,000 micros, so 1 paise = 10,000 micros.
3. Why micros: a ₹15 CPM costs 1.5 paise per impression. In micros it is exactly 15,000, with no rounding.
4. Branded TypeScript types `Paise` and `Micros`, so they cannot be mixed by mistake.
5. **Limit:** JavaScript safe integers hold up to about ₹900 crore in micros. That is fine for per-event and per-batch amounts. Large report totals are summed in **paise**, never in micros. Write this limit in a code comment.

### Step 2: Conversions and maths (`src/money/math.ts`)

| Function                                    | What it does                                                                                                                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rupeesToPaise(input: string)`              | Parses user input such as `"1,234.5"` or `"₹ 1234.50"` **as text, not with floats**. Rejects more than 2 decimal places, negatives and empty input                                                              |
| `paiseToMicros(p)`                          | × 10,000                                                                                                                                                                                                        |
| `cpmBidToMicrosPerImpression(bidPaise)`     | `bidPaise × 10` (exact: bid ÷ 1,000 impressions, × 10,000)                                                                                                                                                      |
| `bidToMicrosPerEvent(bidPaise)`             | For CPC and CPV: `bidPaise × 10,000`                                                                                                                                                                            |
| `microsToPaiseWithCarry(totalMicros)`       | Returns `{ paise: floor(total / 10,000), carryMicros: total % 10,000 }`. **Rounding rule:** a batch debits whole paise and carries the leftover micros into the next batch, so no money is ever lost or created |
| `splitRevenue(chargeMicros, commissionBps)` | Publisher share = `floor(charge × (10,000 − bps) / 10,000)`; platform share = `charge − publisher` (the two always add up exactly)                                                                              |
| `percentOf(paise, bps, rounding)`           | General percentage, with an explicit rounding mode: `floor`, `round` (half up) or `ceil`                                                                                                                        |

### Step 3: GST (`src/money/gst.ts`)

1. `calculateGst({ taxablePaise, rateBps, supplierStateGstCode, customerStateGstCode })`:
   - Total tax = `round(taxable × rate / 10,000)`
   - **Same state:** CGST = `round(tax / 2)`, SGST = `tax − CGST`
   - **Different state, or customer state unknown:** IGST = tax
   - Returns `{ taxablePaise, cgstPaise, sgstPaise, igstPaise, totalTaxPaise, grandTotalPaise, type: 'intra' | 'inter' }`
2. `topupWithGst(creditPaise, rateBps)` returns the amount to charge, for example ₹1,000 credit → ₹1,180.

### Step 4: Formatting (`src/money/format.ts`)

| Function                          | Output                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `formatINR(paise, { showPaise })` | `₹1,23,456.50` (Indian grouping, using `Intl.NumberFormat('en-IN')`)                                                        |
| `formatINRCompact(paise)`         | `₹1.2 K`, `₹3.4 L`, `₹5.6 Cr`                                                                                               |
| `amountInWords(paise)`            | Indian system with lakh and crore. Example: `Rupees One Thousand One Hundred Eighty and Fifty Paise Only`. Used on invoices |

### Step 5: Dates (`src/dates/ist.ts`)

1. India has **no daylight saving**; IST is always UTC+05:30. So these helpers are simple offset maths with no library, and work the same in browser and Node.
2. **Rule:** the database always stores UTC; IST is used only for day boundaries, reports and display.
3. Functions:

   | Function                                          | Returns                      |
   | ------------------------------------------------- | ---------------------------- |
   | `toIST(date)`                                     | The IST parts of a date      |
   | `istDayKey(date)`                                 | `'2026-12-06'`               |
   | `istHour(date)`                                   | 0–23                         |
   | `istDayOfWeek(date)`                              | 0–6                          |
   | `startOfIstDay(date)`, `endOfIstDay(date)`        | As UTC `Date`                |
   | `startOfIstMonth(date)`, `endOfIstMonth(date)`    | As UTC `Date`                |
   | `financialYear(date)`                             | `'2026-27'` (April to March) |
   | `istMonthKey(date)`                               | `'2026-12'`                  |
   | `formatIST(date, 'date' \| 'datetime' \| 'time')` | `06 Dec 2026, 7:30 PM`       |

### Step 6: Tests (most important in this batch)

- [ ] `rupeesToPaise`: commas, ₹ sign, spaces, `"0.1"`, `"10.005"` (rejected), `"-5"` (rejected), `""` (rejected)
- [ ] Micros carry: 1,000 impressions at ₹15 CPM equal exactly ₹15.00 debited across any batch split
- [ ] `splitRevenue`: publisher + platform always equals the charge (looped over many random values)
- [ ] GST:
  - [ ] Same-state and other-state examples
  - [ ] An odd tax amount splits so CGST + SGST equals the total
  - [ ] ₹1,000 → ₹1,180
- [ ] `amountInWords`: 0, 1, 99, 100, 1,00,000, 1,00,00,000 and paise cases
- [ ] IST:
  - [ ] 18:29 UTC is still the same IST day, and 18:30 UTC is the next day
  - [ ] Month boundaries
  - [ ] Financial year on 31 March and 1 April
- [ ] **Coverage of 100% for `money/` and `dates/`**

**Batch 2 done:** commit, tick SHR-01 to SHR-04.

---

# BATCH 3: API skeleton

## FND-05 · API skeleton

### Step 1: Install

1. Runtime dependencies:
   - `express` (v5), `helmet`, `cors`, `compression`, `cookie-parser`
   - `pino`, `pino-http`
   - `mongoose`, `zod`
   - `@adspherio/shared`
2. Dev dependencies:
   - `pino-pretty`, `tsx`, `tsup`, `vitest`, `supertest`
   - `@types/*` packages for the above

### Step 2: Logger (`lib/logger.ts`)

1. pino, JSON output in staging and production, `pino-pretty` locally.
2. **Redact:**
   - `req.headers.authorization`
   - `req.headers.cookie`
   - `*.password`, `*.token`, `*.secret`
   - `*.pan`, `*.accountNumber`
3. Base fields: `service` (`api` or `worker`), `env`.

### Step 3: Errors (`lib/errors.ts`)

1. `AppError` class: `(code: ErrorCode, message, details?)`. The HTTP status comes from `ERROR_HTTP_STATUS`.
2. Helpers: `badRequest()`, `notFound()`, `forbidden()`, `conflict()` and so on.

### Step 4: HTTP helpers (`lib/http.ts`)

1. `ok(res, data, meta?)` and `created(res, data)` send the standard success envelope.

### Step 5: Middleware (in this order in `app.ts`)

1. `app.set('trust proxy', env.TRUST_PROXY)`, so the real client IP is read behind Render or Cloudflare.
2. **Request ID:** use the incoming `X-Request-Id` if it is a valid UUID, otherwise create one with `crypto.randomUUID()`. Set it on the response header and the logger.
3. `pino-http`: logs method, path, status and duration. Skips `/health`.
4. `helmet()`.
5. `cors`: only origins in `CORS_ORIGINS`, `credentials: true`.
6. `compression()`.
7. `express.json({ limit: '100kb' })`. Too large → `PAYLOAD_TOO_LARGE`; bad JSON → `VALIDATION_ERROR`.
8. `cookieParser()`.
9. Routes.
10. `notFound` → `NOT_FOUND` in the standard format.
11. `errorHandler`:
    - `AppError` → its status and code
    - `ZodError` → 400 with `details`
    - Mongoose `CastError` → 400
    - Duplicate key → 409 `CONFLICT`
    - Anything else → 500 `INTERNAL_ERROR`, with a generic message in production and full details in the log
    - Always includes `requestId`

### Step 6: Validation middleware (`middleware/validate.ts`)

1. `validate({ body?, query?, params? })` takes Zod schemas from shared.
2. **Express 5 note:** `req.query` is read-only. Store parsed values in `req.valid.body`, `req.valid.query` and `req.valid.params`, with a typed request helper. Never reassign `req.query`.

### Step 7: Database (`lib/db.ts`)

1. `mongoose.set('strictQuery', true)` and **`mongoose.set('sanitizeFilter', true)`**. The second one blocks `$` operator injection in query filters.
2. `autoIndex` is `true` locally and `false` in staging and production (indexes are created by migrations in DB-02).
3. Connect with retry and backoff; log connect, disconnect and reconnect.
4. `pingDb()` for readiness.

### Step 8: Routes and modules

1. **Module layout:**
   ```
   modules/<name>/
     <name>.routes.ts
     <name>.controller.ts
     <name>.service.ts
     <name>.model.ts
   ```
   - Controllers only read `req.valid` and call services
   - Services contain the business logic
2. `routes.ts` mounts everything under `/api/v1`.
3. **Health module:**
   - `GET /health`: liveness, always `200 { ok: true }` while the process is running
   - `GET /ready`: pings MongoDB (and Redis from FND-06); `503` if either is down
4. **System module, dev and test only:**
   - `POST /api/v1/system/echo` validates `{ name: personName, email }` and returns it
   - Proves validation and the error format
   - Not mounted in staging or production

### Step 9: Server and shutdown (`server.ts`)

1. Order: load env → connect DB → start listening → log `listening on :4000`.
2. On `SIGTERM` or `SIGINT`:
   - stop accepting connections
   - finish in-flight requests
   - close MongoDB (and Redis and queues later)
   - exit
   - **force exit after 10 seconds**
3. `unhandledRejection` and `uncaughtException`: log at fatal level, then exit with code 1. The host restarts the process.
4. Times: the server runs in UTC. JSON dates are ISO strings; money is always in paise (integers).

### Step 10: Build

1. `tsup.config.ts`:
   - entries `server.ts` and `worker.ts`
   - ESM, target `node24`, sourcemaps
   - **`noExternal: ['@adspherio/shared']`**, so shared code is bundled in
2. `start` script: `node --enable-source-maps dist/server.js`.

### Step 11: Tests (`apps/api/test/`)

1. `createApp()` is built without starting a server, so Supertest can call it directly.
2. Test cases:
   - [ ] `/health` → 200
   - [ ] Unknown route → 404 in the standard format, with `requestId`
   - [ ] `/system/echo` with a bad email → 400 with `details[0].path === 'email'`
   - [ ] Bad JSON → 400
   - [ ] A body over 100 KB → 413
   - [ ] A thrown error → 500 with a generic message (production mode)
   - [ ] An `X-Request-Id` header sent in comes back in the response

### Step 12: Check

- [ ] `pnpm dev`: API logs are readable; `curl localhost:4000/ready` → 200
- [ ] Stop Mongo (`docker stop`) → `/ready` returns 503
- [ ] Start Mongo again → the API reconnects on its own
- [ ] `Ctrl+C` → clean shutdown log, no hanging process

**Batch 3 done:** commit, tick FND-05.

---

# BATCH 4: Jobs, file storage, email

## FND-06 · Background jobs and scheduler

### Step 1: Install

1. `bullmq`, `ioredis`, `@bull-board/api`, `@bull-board/express`.

### Step 2: Redis (`lib/redis.ts`)

1. A function that creates ioredis connections. BullMQ connections need **`maxRetriesPerRequest: null`**.
2. Separate connections for the app (cache and counters later) and for BullMQ.
3. `pingRedis()` is added to `/ready`.
4. On startup, **log a warning if Redis `maxmemory-policy` is not `noeviction`**. BullMQ can lose jobs if Redis is allowed to evict keys.

### Step 3: Queues (`jobs/queues.ts`)

1. Queue names are constants, for example `QUEUE.email` and `QUEUE.system`. Later tasks add `events`, `billing`, `reports` and so on.
2. Default job options:
   - `attempts: 5`
   - `backoff: { type: 'exponential', delay: 5000 }`
   - `removeOnComplete: { age: 86400, count: 1000 }`
   - `removeOnFail: { age: 7 * 86400 }` (failed jobs are kept 7 days for checking)
3. One typed helper per queue, for example `enqueueEmail(data)`, so job data is always checked with Zod.

### Step 4: Worker process (`worker.ts`)

1. Loads env, connects MongoDB and Redis, then registers processors from `jobs/processors/*`.
2. Concurrency is set per queue (email: 5).
3. Logs job start, finish and failure with job ID, queue and attempt number. Final failures are reported to Sentry (FND-11).
4. Graceful shutdown: `worker.close()` waits for running jobs, then closes connections. Same 10-second force exit.
5. The API `dev` script runs **both** processes:
   ```
   concurrently -n api,worker "tsx watch ... src/server.ts" "tsx watch ... src/worker.ts"
   ```

### Step 5: Scheduler (`jobs/scheduler.ts`)

1. Uses BullMQ **job schedulers** (`queue.upsertJobScheduler`) with `tz: 'Asia/Kolkata'`.
2. Registered once at worker start, so restarting the worker never creates duplicates.
3. One test schedule for now: `system.heartbeat` every 5 minutes, which logs "heartbeat". Later tasks add the daily budget reset, campaign start and end, rollups and so on.

### Step 6: Job dashboard

1. Bull Board at `/admin/queues`.
2. **For now:** protected by basic auth (`BULL_BOARD_USER` and `BULL_BOARD_PASSWORD`) and turned off in production.
3. **AUTH-05 later replaces this** with an admin-role check. Add a `TODO(AUTH-05)` comment.

### Step 7: Tests and check

- [ ] Test with real local Redis: a job is added, processed, and fails then retries with backoff
- [ ] `system.test` job: enqueue → worker logs it
- [ ] A forced failure shows 5 attempts in Bull Board, then failed
- [ ] The heartbeat log appears every 5 minutes
- [ ] Restarting the worker does not duplicate the schedule

---

## FND-07 · File storage

### Step 1: Install

1. `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`.

### Step 2: Storage library (`lib/storage.ts`)

1. One S3 client from env. `forcePathStyle` is on for MinIO.
2. Two buckets:
   - `public` (creatives, served from the CDN)
   - `private` (KYC documents, never public)
3. Functions:

   | Function                                                      | What it does                                                                             |
   | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
   | `presignUpload({ bucket, key, contentType, expiresIn: 300 })` | Presigned **PUT** URL. PUT is used because Cloudflare R2 does not support presigned POST |
   | `headObject(bucket, key)`                                     | Returns real size and content type                                                       |
   | `moveObject(fromKey, toKey)`                                  | Copy, then delete                                                                        |
   | `deleteObject(bucket, key)`                                   | Deletes a file                                                                           |
   | `publicUrl(key)`                                              | `PUBLIC_ASSETS_URL + '/' + key`                                                          |
   | `signedDownloadUrl(bucket, key, expiresIn: 300)`              | Short-lived link for private files                                                       |

### Step 3: Upload flow (`modules/uploads/`)

1. **Upload purposes** are defined in shared constants, each with allowed types, maximum size, bucket and key prefix:
   - `creative_image` (public)
   - `creative_video` (public)
   - `kyc_document` (private)
   - `dev_test` (dev only)
2. **`POST /api/v1/uploads/presign`** with `{ purpose, fileName, contentType, size }`:
   - Checks type and size against the purpose rules → `VALIDATION_ERROR` if not allowed
   - Creates the key: `tmp/<purpose>/<uuid>.<ext>`. The original file name is never used in the key
   - Returns `{ uploadUrl, key, headers: { 'Content-Type': ... }, expiresAt }`
3. The browser uploads with **PUT** directly to storage.
4. **`POST /api/v1/uploads/confirm`** with `{ key }`:
   - `headObject` checks the **real** size and content type against the rules (the browser could have lied)
   - If OK: moves the file to the final path `<purpose>/<yyyy>/<mm>/<uuid>.<ext>` and returns `{ key, url }` (public) or `{ key }` (private)
   - If not OK: deletes the file and returns `VALIDATION_ERROR`
5. Anything left in `tmp/` (never confirmed) is deleted automatically after 1 day by the bucket lifecycle rule.
6. **For now** these endpoints are open in dev only. **AUTH-05 adds login and ownership checks.** Add a `TODO(AUTH-05)` comment. Deeper checks (reading file content, re-encoding images, ffprobe for video) are added in SEC-01, CRE-01 and CRE-02.

### Step 4: Bucket CORS

1. Allow `PUT` and `GET` from `WEB_APP_URL` with header `Content-Type`.
2. Configure it in `minio-init` locally, and in the R2 bucket settings (FND-10).

### Step 5: Dev test page

1. `apps/web/src/dev/UploadTest.tsx` at `/dev/upload`, available only when `import.meta.env.DEV`.
2. Flow: pick an image → presign → PUT with a progress bar → confirm → show the image from the returned URL.

### Step 6: Tests and check

- [ ] Unit tests: purpose rule checks, key creation
- [ ] Integration test against MinIO: presign → PUT → confirm → file is at the final path; a wrong type is rejected and deleted
- [ ] Manual: `/dev/upload` uploads an image, and it opens from the public URL
- [ ] A private test file gives 403 without a signed link, and opens with one

---

## FND-08 · Email service

### Step 1: Install

1. `nodemailer` (SMTP for Mailpit, and for SES later), `resend`, `@react-email/components`, `react`, `react-dom`.

### Step 2: Provider adapter (`lib/email/`)

1. Interface:
   ```ts
   send({ to, subject, html, text, replyTo?, tags? }): Promise<{ providerMessageId }>
   ```
2. `smtpProvider` (nodemailer) and `resendProvider`, chosen by `EMAIL_PROVIDER`.
3. Startup check: the provider config must be complete for the chosen provider (FND-03).

### Step 3: Brand layout (`emails/components/Layout.tsx`)

1. Header with the **PNG logo** from `PUBLIC_ASSETS_URL`. **Not SVG**, because Gmail and Outlook do not show SVG. A 2× PNG of the full-colour logo is exported and uploaded to the public bucket now. UI-06 later adds all sizes.
2. Brand colours from the theme: primary button `#2563EB`, headings `#0B1F3A`, muted text `#64748B`, page background `#F8FAFC`.
3. Fonts: `'Plus Jakarta Sans', Arial, Helvetica, sans-serif` (most email apps fall back to Arial).
4. Footer:
   - "Adspherio"
   - Support email and phone (from env, later from settings)
   - "You received this because you have an Adspherio account"
   - Company address placeholder (filled in ADM-05)
5. Max width 600 px, mobile friendly, dark-mode safe (no text that only works on white).
6. Reusable pieces: `Button`, `Heading`, `Paragraph`, `InfoBox`, `KeyValueTable` (for amounts on invoices and payouts).

### Step 4: Templates

1. `TestEmail.tsx` for now, to prove the layout. AUTH, WAL, PAY and NTF add the real templates.
2. Each template exports:
   - a `subject` function
   - a Zod props schema
   - the component
3. A plain-text version is created automatically from the HTML.
4. `pnpm --filter @adspherio/api email:preview` runs the React Email preview server to view templates in the browser.

### Step 5: Sending through the queue

1. `sendEmail({ template, to, props })`:
   - checks the props against the template schema
   - writes an `emailLogs` record (status `queued`)
   - enqueues to `QUEUE.email`
2. The worker processor:
   - renders HTML and text
   - sends through the provider
   - updates `emailLogs` to `sent` with the provider message ID, or `failed` with the error after the final attempt
3. **`emailLogs` model:** `{ template, to, subject, status, providerMessageId, error, attempts, relatedType?, relatedId?, createdAt, sentAt }`
   - Index on `to` and `createdAt`
   - This is the first model; DB-01 adds the rest
4. No email body is stored (privacy and size). Only the template name and props summary are kept.

### Step 6: Check

- [ ] Unit test: the template renders and the subject is correct
- [ ] `pnpm --filter @adspherio/api email:test you@example.com` → the email shows in Mailpit (`localhost:8025`) with logo, colours and footer
- [ ] Mailpit's HTML check shows no major problems
- [ ] With Mailpit stopped, the job retries, then `emailLogs.status = failed`

**Batch 4 done:** commit, tick FND-06 to FND-08.

---

# BATCH 5: CI, deployment, monitoring

## FND-09 · CI pipeline

### Step 1: `.github/workflows/ci.yml`

1. **Runs on:** `pull_request`, and `push` to `main`.
2. **Concurrency:** one run per branch; a new push cancels the old run.
3. **Job `checks`** (ubuntu-latest, 20-minute timeout):
   1. Checkout
   2. `pnpm/action-setup` (reads `packageManager`)
   3. `actions/setup-node` with `node-version-file: .nvmrc` and pnpm cache
   4. `actions/cache` for `.turbo`
   5. `pnpm install --frozen-lockfile`
   6. `pnpm format:check`
   7. `pnpm turbo run lint typecheck test build`
   8. **Ad tag size check:** `node scripts/check-size.mjs packages/ad-tag/dist/tag.js 15360` gzips the file and fails if it is over 15 KB
4. **Services:** a `redis:7` service container (for job tests). MongoDB tests use `mongodb-memory-server` (QA-02), so no Mongo service is needed.
5. **Job `secrets-scan`:** `gitleaks` scans the code for accidentally committed keys.

### Step 2: Repo files

1. `.github/dependabot.yml`:
   - npm and GitHub Actions
   - weekly
   - minor and patch updates grouped into one pull request
2. `.github/pull_request_template.md`:
   - Task IDs covered
   - What changed
   - How it was tested
   - Screenshots for UI changes
   - Checklist: env example updated, tests added, task file ticked

### Step 3: GitHub settings (you do this in the GitHub website)

1. Protect `main`:
   - pull request required
   - `checks` and `secrets-scan` must pass
   - no force push
2. Turn on Dependabot alerts and secret scanning.

### Step 4: Check

- [ ] A test pull request shows both jobs green
- [ ] A pull request with a lint error shows red, and merge is blocked

---

## FND-10 · Deployment (staging and production)

### Step 1: Domains and DNS (Cloudflare)

| Purpose              | Staging                                               | Production          |
| -------------------- | ----------------------------------------------------- | ------------------- |
| Web app              | `staging-app.adspherio.com`                           | `app.adspherio.com` |
| API                  | `staging-api.adspherio.com`                           | `api.adspherio.com` |
| Ad server + tracking | `staging-ads.adspherio.com` (reserved, used from SRV) | `ads.adspherio.com` |
| Tag + creatives      | `staging-cdn.adspherio.com`                           | `cdn.adspherio.com` |

1. Staging uses `staging-app` and not `app.staging`, because Cloudflare's free SSL covers only **one** subdomain level.
2. SSL mode "Full (strict)"; always use HTTPS; HSTS turned on after launch.
3. `api` and `app` share the main domain, so login cookies can be `SameSite=Lax` with domain `.adspherio.com` (AUTH-02).

### Step 2: Database (MongoDB Atlas)

1. **Region:** AWS Mumbai (`ap-south-1`).
2. **Staging:** a small cluster. Even the free tier is a replica set, so transactions work.
3. **Production:** a dedicated cluster (M10 or higher) with **continuous backups** turned on.
4. Separate database users per environment, with least privilege (read and write to their own database only).
5. Network access: only Render's outbound IPs. Not `0.0.0.0/0` in production.

### Step 3: Redis (Render Key Value)

1. One instance per environment, in the same region as the API.
2. **`maxmemory-policy` set to `noeviction`** (needed for BullMQ).
3. Internal connection URL only (not public).

### Step 4: API and worker (Render)

1. **`apps/api/Dockerfile`**, multi-stage:
   1. `turbo prune @adspherio/api --docker`, so only the files the API needs are copied
   2. install with the frozen lockfile
   3. build
   4. final image: `node:24-slim`, production dependencies only, **runs as a non-root user**, `NODE_ENV=production`
2. **Two Render services from the same image:**
   - **Web service `api`:** command `node dist/server.js`, health check `/ready`, at least 1 instance
   - **Background worker `worker`:** command `node dist/worker.js`
   - The ad server gets its own service in SRV, so it can scale separately. Its DNS is already reserved
3. All env variables set in Render, per environment. Secrets are never in the repo.
4. `TRUST_PROXY=1`. `CORS_ORIGINS` set to that environment's web URL.
5. **Pre-deploy command:** placeholder now (`node dist/migrate.js` is added in DB-03).
6. Zero-downtime deploys: the health check must pass before traffic switches.

### Step 5: Web (Cloudflare Pages)

1. Build command: `pnpm turbo run build --filter=@adspherio/web`; output `apps/web/dist`.
2. **Single-page app fallback:** all routes → `index.html`.
3. `public/_headers`:
   - `index.html`: `Cache-Control: no-cache`
   - `/assets/*` (hashed files): `public, max-age=31536000, immutable`
4. Env per environment: `VITE_API_URL` (full API URL), `VITE_APP_ENV`, `VITE_SENTRY_DSN`.

### Step 6: Storage and CDN (Cloudflare R2)

1. Buckets per environment:
   - `adspherio-staging-public`, `adspherio-staging-private`
   - `adspherio-prod-public`, `adspherio-prod-private`
2. The public bucket is connected to the custom domain `cdn` / `staging-cdn`. The private bucket has **no** public access.
3. Lifecycle rule: delete `tmp/` after 1 day.
4. CORS rule (as in FND-07) for that environment's web URL.
5. API keys limited to those buckets only.

### Step 7: Email (Resend)

1. Verify the sending domain (`adspherio.com` or a subdomain like `mail.adspherio.com`): add the **SPF and DKIM** DNS records in Cloudflare.
2. Add a **DMARC** record (start with `p=none` and a report address, make it stricter after launch).
3. Staging sends only to an allow-list of team emails, so test emails never reach real users.

### Step 8: Deploy pipeline (`.github/workflows/deploy.yml`)

1. **Staging:** after CI passes on `main`, call the Render deploy hooks for api and worker. Cloudflare Pages deploys the web app from `main` automatically.
2. **Production:** manual run (`workflow_dispatch`) or a version tag `v*`, using a GitHub **environment `production` with required approval**. Deploys the same commit that passed on staging.
3. **Rollback:** Render "redeploy previous deploy"; Cloudflare Pages "rollback to previous". Write both in the README.
4. Each deploy is tagged with the git commit SHA. The same value is used as the Sentry release in FND-11.

### Step 9: Check

- [ ] `https://staging-api.adspherio.com/ready` → 200
- [ ] `https://staging-app.adspherio.com` loads and shows API health
- [ ] Worker heartbeat logs appear in Render
- [ ] Merging a pull request to `main` auto-deploys staging
- [ ] Upload test (with dev pages enabled on staging only) works through `staging-cdn`
- [ ] A test email from staging arrives in Gmail with SPF, DKIM and DMARC "pass"
- [ ] A rollback was tried once and works

---

## FND-11 · Monitoring and alerts

### Step 1: Sentry

1. Projects: `adspherio-api` (used by both API and worker, tagged `service=api` or `service=worker`) and `adspherio-web`.
2. **API:** `@sentry/node`, set up before anything else in `server.ts` and `worker.ts`:
   - Express error handler integration
   - `environment = APP_ENV`, `release = git SHA`
   - **`sendDefaultPii: false`**, and a filter that removes cookies, authorization headers and request bodies
   - Low trace sample rate (for example 10%) to stay inside the free tier
3. **Worker:** final job failures are reported with queue, job name and job ID (not the job data, which can contain emails).
4. **Web:** `@sentry/react` with a React error boundary and a "Something went wrong" screen.
5. **Source maps:** uploaded during the CI/deploy build (Sentry Vite plugin for web, `sentry-cli` for the API), and **not** served publicly.
6. **Alert rules:**
   - a new type of error appears
   - errors over a set count in 5 minutes
   - sent to email (and Slack if used)

### Step 2: Logs (Better Stack)

1. Connect Render log streams for api and worker to Better Stack. The logs are already JSON from pino.
2. Saved searches:
   - level `error` and above
   - by `requestId`
   - by `service`
3. Retention as per plan (about 30 days).

### Step 3: Uptime (Better Stack)

1. Checks every 1 minute:
   - `staging-api` and `api` `/ready`
   - `app` and `staging-app` home pages
   - (`ads` from SRV)
2. Alert after 2 failed checks in a row, by email (and Slack or phone if wanted).
3. A public status page is optional.

### Step 4: Metrics (`lib/metrics.ts`, prom-client)

1. Metrics:

   | Metric                                    | What it measures                            |
   | ----------------------------------------- | ------------------------------------------- |
   | `http_request_duration_seconds`           | Histogram by route and status               |
   | `http_requests_total`                     | Request count                               |
   | `queue_jobs_waiting`, `queue_jobs_failed` | Per queue (gauge, updated every 30 seconds) |
   | Default Node metrics                      | Event loop lag, memory                      |

2. `GET /metrics` is protected with `Authorization: Bearer <METRICS_TOKEN>`.
3. Grafana Cloud scrapes it.
4. Dashboard panels: request rate, p95 latency, error rate, queue backlog.
5. **Ad server latency** (target p95 under 50 ms) is added to this same setup in SRV-01.

### Step 5: Alert rules

1. 5xx rate over 2% for 5 minutes.
2. p95 API latency over 1 second for 10 minutes.
3. Email queue waiting over 500, or any failed jobs in the last 15 minutes.
4. Worker heartbeat missing for 15 minutes. Use a Better Stack **heartbeat monitor** that the `system.heartbeat` job pings.

### Step 6: Check

- [ ] Staging-only `POST /api/v1/system/debug-error` (protected by `METRICS_TOKEN`) → error in Sentry with release and environment, and an alert email
- [ ] A forced frontend error shows in Sentry with readable source code
- [ ] Stop the staging API for 3 minutes → uptime alert arrives; start again → "recovered" alert
- [ ] Stop the worker → heartbeat alert arrives
- [ ] The Grafana dashboard shows live request and queue numbers
- [ ] Logs for one request can be found by its `requestId`

**Batch 5 done:** commit, tick FND-09 to FND-11.

---

## Part D: Things this plan deliberately leaves for later tasks

| Item                                                     | Comes in                                |
| -------------------------------------------------------- | --------------------------------------- |
| Admin login protecting Bull Board and uploads            | AUTH-05                                 |
| Rate limiting, CSRF, full upload content checks          | SEC-01                                  |
| All MongoDB models except `emailLogs`; migrations; seeds | DB-01, DB-02, DB-03                     |
| Module schemas (auth, campaigns, wallet, etc.)           | Each module's task (decision D14)       |
| Tailwind theme, shadcn, layouts                          | UI-01 onward                            |
| Logo PNG/favicon full set                                | UI-06 (one email PNG is made in FND-08) |
| Separate ad server service and its latency metric        | SRV-01                                  |
| Razorpay, MaxMind keys                                   | WAL-02, GEO-02                          |

## Part E: Final check for all 15 tasks

- [ ] A new clone → README steps → everything running locally in under 10 minutes
- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` all green
- [ ] Money and date utilities have 100% test coverage
- [ ] API: standard success and error format, request IDs, clean shutdown, `/ready` reflects MongoDB and Redis
- [ ] Jobs retry and the schedule runs in IST
- [ ] Browser upload → confirm → CDN URL works; private files need signed links
- [ ] Branded email is sent through the queue and logged
- [ ] Pull requests are checked by CI; `main` is protected
- [ ] Staging is live on HTTPS and auto-deploys
- [ ] Production pipeline is ready with approval
- [ ] Errors, downtime, missing worker heartbeat and queue backlog all send alerts
- [ ] `phase-1-tasks.md`: FND-01 to FND-11 and SHR-01 to SHR-04 ticked, and SHR-02's wording updated
