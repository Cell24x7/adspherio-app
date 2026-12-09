# Prompts 01: Foundation & DevOps (FND) + Shared Package (SHR)

Built from [docs/plans/01-foundation-and-shared-plan.md](../plans/01-foundation-and-shared-plan.md).
Task list: [docs/phase-1-tasks.md](../phase-1-tasks.md).

## How to use

1. Run the prompts **in order**, one at a time: 1 → 2 → 3 → 4 → 5A → 5B.
2. Start a **fresh Claude Code session** for each prompt and paste the whole prompt block (everything inside the fence).
3. Each prompt ends with a report. Read it, try the "check it yourself" steps, and only then start the next prompt.
4. If you changed any decision in Part A of the plan (D1–D14), update the plan file first. The prompts tell Claude to follow the plan.

| Prompt | Tasks                                | Needs accounts? |
| ------ | ------------------------------------ | --------------- |
| 1      | FND-01, FND-02, FND-03, FND-04       | No              |
| 2      | SHR-01, SHR-02, SHR-03, SHR-04       | No              |
| 3      | FND-05                               | No              |
| 4      | FND-06, FND-07, FND-08               | No              |
| 5A     | FND-09 + code for FND-10, FND-11     | No              |
| 5B     | FND-10, FND-11 (cloud setup, guided) | **Yes**         |

---

## Prompt 1: Repo, tooling, env, local infrastructure (FND-01 to FND-04)

````text
You are building Batch 1 of the Adspherio project: an ad platform (advertisers, publishers, admin), MERN + TypeScript monorepo.

## Read first (fully, before writing any code)
1. docs/plans/01-foundation-and-shared-plan.md: Part A (decisions D1–D14), Part B, Part C (folder structure, package names, ports), and the whole "BATCH 1" section (FND-01, FND-02, FND-03, FND-04). This plan is the source of truth. Follow it step by step.
2. docs/phase-1-tasks.md: sections FND-01 to FND-04 (the checkboxes you must satisfy).

## Ground rules
- Follow the plan exactly. If a step is impossible, wrong, or a tool behaves differently than the plan expects, STOP and tell me the problem and your proposed fix before deviating. Never silently skip a step.
- Use the latest stable versions of every package at install time. Check they work together (Node 24, ESM). Install with pnpm; never edit versions by hand without installing.
- Everything is TypeScript, ESM ("type": "module"). No CommonJS files except where a tool demands it (say so if that happens).
- Never commit secrets. Never print secret values in logs or output.
- Do not create anything that belongs to later batches (no Mongoose models, no Express middleware beyond the minimal health route, no shared enums). Placeholders only where the plan says.
- Keep a running list of every assumption you make and every deviation; put it in the final report.

## Current repo state
- Only these exist: an empty `.env` at the repo root (0 bytes), `adspherio-logo.svg` at the root, `docs/`, and `.git` with remote origin `https://github.com/lalitbansal40/adspherio.git` and no commits yet.
- Machine: Node 24.19, pnpm 11.24, Docker 29.7 (macOS).

## Do these steps in order

### FND-01: Monorepo setup (plan "FND-01" Steps 1–5)
1. Root files exactly as the plan's Step 1:
   - `package.json`:
     - private, ESM
     - `packageManager` = the installed pnpm version
     - engines Node >=24 <25
     - all scripts listed: dev, build, lint, typecheck, test, format, format:check, infra:up (with `--wait`), infra:down, infra:reset, infra:logs, gen:secret
   - `pnpm-workspace.yaml` with `apps/*` and `packages/*`
   - `.nvmrc` (24)
   - `.npmrc` (`engine-strict=true`)
   - `.editorconfig`
   - `.gitattributes` (LF)
   - `.gitignore`:
     - must ignore `.env` and `.env.*` but keep `.env.example`
     - ignores node_modules, dist, build, .turbo, coverage, logs, .DS_Store
     - ignores `.vscode/*` except `extensions.json`
2. Turborepo: install `turbo`; `turbo.json` with tasks:
   - `build`: dependsOn `^build`, outputs `dist/**`
   - `dev`: dependsOn `^build`, cache false, persistent true
   - `lint`, `typecheck`: dependsOn `^build`
   - `test`: dependsOn `^build`, outputs `coverage/**`
   - add `.env*` to `globalDependencies`
3. Create the four packages as minimal placeholders (plan Step 3):
   - **`packages/shared`** (`@adspherio/shared`):
     - `"sideEffects": false`
     - `exports` for `.`, `./enums`, `./schemas`, `./constants`, `./money`, `./dates` (types + import → dist)
     - tsup config with one entry per subpath, ESM, dts, clean
     - scripts: build, dev (tsup --watch), typecheck, lint, test
     - one placeholder file per subpath so the build works
     - `src/index.ts` exporting a `VERSION` constant
   - **`apps/api`** (`@adspherio/api`):
     - depends on express and `@adspherio/shared` (`workspace:*`)
     - `src/server.ts`: Express on port 4000, `GET /health` → `{ ok: true }`
     - dev script: `tsx watch --env-file-if-exists=.env src/server.ts`
     - build with tsup; start script `node dist/server.js`
   - **`apps/web`** (`@adspherio/web`):
     - scaffold with `pnpm create vite` (React + TypeScript), remove demo assets and styles
     - `App.tsx` shows "Adspherio web is running" and the JSON result of `fetch('/api/health')`
     - `vite.config.ts` dev proxy: `/api` → `http://localhost:4000`, rewriting `/api/health` to `/health` for now
     - port 5173
   - **`packages/ad-tag`** (`@adspherio/ad-tag`):
     - placeholder `src/index.ts`
     - tsup builds ONE minified IIFE file `dist/tag.js`, target es2017, no dependencies
4. Move `adspherio-logo.svg` to `assets/brand/adspherio-logo.svg` (use `git mv` if tracked, else `mv`).
5. Root `.env`: it is empty and now ignored. Delete it ONLY if it is still 0 bytes; if it has content, leave it and tell me.
6. `README.md` with:
   - prerequisites: Node 24 via nvm or fnm, `corepack enable`, Docker Desktop or OrbStack
   - first-run steps: `pnpm install` → `pnpm infra:up` → copy each `.env.example` to `.env` → `pnpm dev`
   - URLs and ports table (from plan Part C)
   - how to open MongoDB Compass, the MinIO console and the Mailpit UI
   - common problems: port busy, Docker not running, wrong Node version
   - links to `docs/phase-1-tasks.md` and `docs/plans/`

### FND-02: TypeScript, lint, format (plan "FND-02" Steps 1–7)
1. `tsconfig.base.json` with EXACTLY the options in the plan's table:
   - ES2022, ESNext, moduleResolution Bundler
   - strict, noUncheckedIndexedAccess, noImplicitOverride, noFallthroughCasesInSwitch, forceConsistentCasingInFileNames
   - isolatedModules, verbatimModuleSyntax, resolveJsonModule, skipLibCheck
2. Per-package `tsconfig.json` extending the base:
   - api: node types, `@/*` alias
   - web: DOM libs, react-jsx, `@/*` alias also in Vite config
   - ad-tag: ES2017 + DOM
   - shared: no DOM, no node types
3. Every package gets a `typecheck` script: `tsc --noEmit`.
4. ESLint 9 flat config at root (`eslint.config.js`):
   - Packages: `@eslint/js`, `typescript-eslint` (type-aware via `projectService`), `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh` (web only), `globals`, `eslint-config-prettier` (last)
   - Rules, all as the plan says:
     - `no-floating-promises`: error
     - `no-misused-promises`: error
     - `consistent-type-imports`: error
     - `no-unused-vars`: error, allowing names that start with `_`
     - `no-console`: warn (off in `scripts/`)
     - `eqeqeq`: error
   - Browser globals for web and ad-tag; Node globals for api and scripts
   - Ignore dist, coverage, .turbo
   - Every package gets a `lint` script
5. Prettier:
   - `.prettierrc`: semi true, singleQuote true, trailingComma all, printWidth 100
   - `.prettierignore`: dist, coverage, .turbo, pnpm-lock.yaml, *.pdf
6. Vitest:
   - every package has a `vitest.config.ts`, a `test` script (`vitest run`) and one trivial passing test
   - web uses the jsdom or happy-dom environment
7. Husky + lint-staged:
   - pre-commit runs `pnpm exec lint-staged`
   - lint-staged config in root package.json: `*.{ts,tsx}` → `eslint --fix` then `prettier --write`; `*.{json,md,yml,yaml,css}` → `prettier --write`
   - NO typecheck and NO tests in the hook
8. `.vscode/extensions.json` recommending the ESLint, Prettier, Tailwind CSS and Vitest extensions.

### FND-03: Environment config (plan "FND-03" Steps 1–4)
1. `apps/api/src/config/env.ts`:
   - Zod schema with coercion for numbers and booleans
   - on failure: print EVERY problem (variable name + reason, never the value), then `process.exit(1)`
   - export one frozen typed `env` object
   - add an ESLint rule (`no-restricted-properties` on `process.env`) so only this file may read `process.env`
2. For THIS batch the schema contains only:
   - `NODE_ENV`
   - `APP_ENV` (`local` | `test` | `staging` | `production`)
   - `PORT` (default 4000)
   - `LOG_LEVEL`
   - `API_PUBLIC_URL`
   - `WEB_APP_URL`
   - `CORS_ORIGINS` (comma-separated → `string[]`)
   - `TRUST_PROXY`
   - `MONGODB_URI`

   The other variables in the plan's table are added by the batch that uses them. Add a header comment listing which later tasks will add which variables.
3. Use `env.PORT` in `server.ts`, so the env loader is actually used and tested.
4. Env files:
   - `apps/api/.env.example`: every variable above, each with a comment and a safe local default. `MONGODB_URI=mongodb://localhost:27017/adspherio?directConnection=true`
   - `apps/api/.env.test`: committed, no secrets
   - `apps/web/.env.example`: `VITE_API_URL=/api`, `VITE_APP_ENV=local`, `VITE_SENTRY_DSN=` (empty)
   - `apps/web/src/config/env.ts`: validates `import.meta.env` with Zod
   - `vite-env.d.ts`: types for the VITE_ variables
   - Comment in the web env file: "VITE_ values are public, never put secrets here"
5. `scripts/gen-secret.mjs`: prints a 48-byte random base64url string.
6. Unit test for the API env loader:
   - valid env → parses
   - missing `MONGODB_URI` → reports it
   - `CORS_ORIGINS` is split correctly

### FND-04: Local infrastructure (plan "FND-04" Steps 1–3)
`infra/docker-compose.yml` with these services. Use named volumes and a healthcheck on every long-running service.

- **`mongo`:**
  - image `mongo:8`
  - command `--replSet rs0 --bind_ip_all`
  - port 27017, volume `mongo-data`
  - healthcheck runs mongosh: if `rs.status()` fails, call `rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})`, then report healthy only when the replica set is ok
  - give it a sensible `start_period`
- **`redis`:**
  - `redis:7-alpine`, `--appendonly yes`, port 6379, volume `redis-data`
  - healthcheck `redis-cli ping`
  - make sure `maxmemory-policy` stays `noeviction` (the default; set it explicitly)
- **`minio`:**
  - `server /data --console-address :9001`
  - ports 9000 and 9001
  - dev root user and password (put them in the README and `apps/api/.env.example` comments; they are local-only)
  - volume `minio-data`
  - healthcheck on `/minio/health/live`
  - If the official MinIO image cannot be pulled, STOP and tell me (plan decision D7 fallback).
- **`minio-init`:**
  - `minio/mc`, depends on minio being healthy, runs once
  - creates bucket `adspherio-public` with anonymous **download** only
  - creates bucket `adspherio-private` with no anonymous access
  - adds a lifecycle rule on both buckets: expire objects under the `tmp/` prefix after 1 day
  - exits 0
- **`mailpit`:** `axllent/mailpit`, ports 1025 (SMTP) and 8025 (UI).

`pnpm infra:up` must wait for all healthchecks (`--wait`). `infra:reset` = `down -v`, then `up --wait`.

## Verify (run each one; all must pass; paste the key output in your report)
1. `pnpm install` gives no engine or packageManager warnings.
2. `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` all pass.
3. Add a floating promise to a scratch file → `pnpm lint` fails → remove it.
4. `pnpm infra:up` → all services healthy.
   - `docker compose -f infra/docker-compose.yml exec mongo mongosh --quiet --eval "rs.status().ok"` prints 1
   - both buckets exist (`mc ls`)
   - a test file uploaded to `adspherio-public` opens with `curl` without credentials, and the same in `adspherio-private` gives 403
   - delete the test files afterwards
5. `pnpm dev` starts shared (watch), api (:4000) and web (:5173).
   - `curl localhost:4000/health` → `{"ok":true}`
   - `curl localhost:5173/api/health` → same (through the proxy)
   - stop dev afterwards
6. Temporarily remove `MONGODB_URI` from `apps/api/.env` → the API refuses to start with a clear list → restore it.
7. `pnpm infra:reset` → comes back healthy.
8. `git status`: no `.env` files listed (only `.env.example` and `.env.test`).
9. `ad-tag` build produces `packages/ad-tag/dist/tag.js` as a single IIFE file.

## Finish
1. In `docs/phase-1-tasks.md` tick every checkbox of FND-01, FND-02, FND-03 and FND-04 that is truly done. If any box is NOT done, leave it unticked and explain why.
2. Make the first commit on `main`:
   ```
   chore: monorepo foundation, tooling, env config and local infra (FND-01..04)
   ```
   Make sure the pre-commit hook runs. Then push to origin.
3. Report to me:
   - what was built (short)
   - the verification results
   - the exact versions installed for the main tools
   - every assumption or deviation
   - anything I must do by hand
   - the commands I can run myself to see it working
````

---

## Prompt 2: Shared package (SHR-01 to SHR-04)

````text
You are building Batch 2 of the Adspherio project: an ad platform (advertisers, publishers, admin), MERN + TypeScript monorepo. Batch 1 (monorepo, tooling, env, Docker infra) is already done and committed.

## Read first (fully, before writing any code)
1. docs/plans/01-foundation-and-shared-plan.md: Part A (decisions, especially D14) and the whole "BATCH 2" section (SHR-01, SHR-02, SHR-03, SHR-04). This plan is the source of truth. Follow every step and every table row.
2. docs/phase-1-tasks.md: sections SHR-01 to SHR-04 and section 0.3 (business rule defaults).
3. Look at the current `packages/shared` setup from Batch 1 (exports, tsup config) before changing it.

## Ground rules
- Follow the plan exactly. If something in the plan is wrong or impossible, STOP and tell me before deviating.
- `packages/shared` must run in the browser, in Node and in the ad tag:
  - NO Node-only APIs (fs, Buffer, process, crypto from node)
  - NO DOM APIs
  - Zod is the ONLY runtime dependency
  - No date libraries (IST is a fixed +05:30 offset)
- Money is ALWAYS integers. Never use floating-point arithmetic for money, not even temporarily. Parse rupee strings as text.
- Stored enum values are lowercase snake_case and must never change later. Error codes are UPPER_CASE.
- Use the latest Zod major (v4). `z.enum()` accepts a const object in Zod 4. Use top-level formats (`z.email()` etc.) where they exist.
- Every exported function has a JSDoc line saying what it does and which unit (paise or micros) it takes and returns.
- Do not build anything from other batches (no Express, no Mongoose, no module-specific API schemas such as auth or campaign; see D14).
- Keep a list of every assumption and deviation for the final report.

## Do these steps in order
(One exception: create `src/constants/indianStates.ts` from SHR-03 step 5 BEFORE SHR-02, because the GSTIN schema checks state codes against it.)

### SHR-01: Enums (`packages/shared/src/enums/`), plan "SHR-01" Steps 1–4
1. Use the pattern from plan Step 1 for EVERY enum: a const object, the derived union type, and a Zod schema named `<Name>Schema`.
2. Create these files with EXACTLY the enums and values in the plan's table (do not add, rename or drop values):
   - `roles.ts`
   - `account.ts`
   - `site.ts`
   - `adUnit.ts`
   - `ad.ts`: including the `PRICING_MODELS_BY_FORMAT` map (banner → cpm, cpc; video → cpm, cpv) and a helper `isPricingModelAllowed(format, model)`
   - `campaign.ts`
   - `targeting.ts`
   - `events.ts`
   - `money.ts`
   - `errors.ts`: `ErrorCode` + `ERROR_HTTP_STATUS` map typed so every code MUST have a status (use `satisfies Record<ErrorCode, number>`)
3. `src/enums/index.ts` re-exports everything. Reachable as `@adspherio/shared/enums` and from the root export.
4. Tests:
   - all values in each enum are unique
   - stored values match `/^[a-z][a-z0-9_]*$/`
   - error codes match `/^[A-Z][A-Z_]*$/`
   - every ErrorCode has a status
   - `isPricingModelAllowed` works for all 6 combinations

### SHR-02: Schema foundation (`packages/shared/src/schemas/`), plan "SHR-02" Steps 1–5 (D14 scope)
1. `common.ts`: every schema in the plan's Step 1 table, with exactly those rules.
   - **`indianMobile`:** accepts `9876543210`, `+91 98765 43210`, `+91-98765-43210`, `09876543210` and `919876543210`; outputs `+919876543210`; rejects numbers not starting with 6–9 and wrong lengths.
   - **`gstin`:**
     - pattern: `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`
     - the first 2 digits must be a valid state code (01–38, from the SHR-03 state list)
     - the 15th character must match the official GSTIN checksum (base-36 weighted mod-36 algorithm over the first 14 characters)
     - put the checksum logic in its own exported function `isValidGstinChecksum` with tests
   - **`pan`:** `^[A-Z]{5}[0-9]{4}[A-Z]$`, and the 4th character must be one of `P C H F A T B L J G` (holder types). Input is uppercased and trimmed first.
   - **`domain`:**
     - normalises `https://www.Example.com:8080/path?x=1` → `example.com`
     - rejects IPv4 and IPv6 addresses, `localhost`, names without a dot, and labels longer than 63 characters
     - keeps other subdomains (`blog.example.com` stays as is)
     - only a leading `www.` is removed
   - Also: `objectId`, `email` (trim + lowercase, max 254), `password` (8–128, at least one letter and one digit; never transformed), `personName`, `pincode`, `ifsc`, `upiId`, `httpsUrl`, `paise`, `percentBps`, `isoDate`, `isoDateTime`, `dateRange` (from ≤ to, max 366 days).
2. `api.ts`:
   - success envelope `{ success: true, data, meta? }`
   - error envelope `{ success: false, error: { code: ErrorCode, message, details?: FieldError[], requestId } }`
   - `FieldError = { path: string, message: string }`
   - helper `apiSuccess(dataSchema)` that returns a typed schema
3. `pagination.ts`:
   - query schema: `page` (coerced, ≥ 1, default 1), `limit` (coerced, 1–100, default 20), `sort` (optional, pattern `^-?[a-zA-Z0-9_.]+$`), `q` (trimmed, max 100)
   - `meta` schema `{ page, limit, total, totalPages }`
   - helper `paginated(itemSchema)`
   - helper `buildPageMeta(page, limit, total)`
4. Add a `src/schemas/README.md` stating the rules for module schemas from plan Step 4:
   - one file per module
   - `<Name>RequestSchema` and `<Name>ResponseSchema`
   - strict objects
   - types via `z.infer`
5. Update `docs/phase-1-tasks.md` SHR-02 wording to: "Foundation and common schemas here; module schemas are created inside each module's task (decision D14 in plan 01)". Keep its checkbox list consistent with that.
6. Tests, with valid and invalid examples for EVERY common schema. Include:
   - a GSTIN with a correct checksum, and the same GSTIN with one character changed (must fail)
   - an invalid state code
   - PAN with an invalid 4th character
   - IFSC with a non-zero 5th character
   - the phone formats above
   - each domain normalisation case above
   - `dateRange` with from > to, and with 367 days

### SHR-03: Constants (`packages/shared/src/constants/`), plan "SHR-03" Steps 1–7
1. **`adSizes.ts`:** the 10 sizes in the plan table, as `{ key, width, height, name }`, plus a lookup helper `getAdSize(key)`.
2. **`creativeRules.ts`:**
   - banner and video types, by MIME type AND extension
   - default and hard maximum sizes
   - video min/max length
   - aspect ratios with a tolerance helper `matchesAspectRatio(width, height)`, allowing ±2% because encoders round
   - default skip-after seconds
3. **`uploadPurposes.ts`:** add this now, because FND-07 needs it. Purposes:
   - `creative_image` (public bucket)
   - `creative_video` (public bucket)
   - `kyc_document` (private bucket; PDF, JPEG, PNG; max 5 MB)
   - `dev_test` (public bucket)

   Each purpose has `{ allowedMimeTypes, maxBytes, bucket: 'public' | 'private', prefix }`.
4. **`categories.ts`:** the exact normal and sensitive lists from the plan, as `{ slug, name, sensitive }`.
5. **`indianStates.ts`:**
   - every Indian state and union territory as `{ code, gstCode, name, type: 'state' | 'ut' }`
   - must include: Ladakh 38, Dadra and Nagar Haveli and Daman and Diu 26, Andhra Pradesh 37, Telangana 36
   - do NOT include the old codes 25 (Daman & Diu, merged) and 28 (old Andhra Pradesh)
   - helpers: `stateByGstCode()` and `stateByCode()`
   - **Put a comment saying the list must be checked against the official GST portal state code list, and list this as an item for me to verify in your report.**
6. **`targeting.ts`:** the 13 languages (ISO 639-1 code + English name + native name), and device, OS and placement-label display names.
7. **`defaults.ts`:**
   - `DEFAULT_SETTINGS` with every value from the plan's Step 6 table, as integers in paise, basis points, seconds, milliseconds and days
   - field names make the unit obvious (e.g. `minTopupPaise`, `commissionBps`)
   - `TIMEZONE`, `CURRENCY`, `IST_OFFSET_MINUTES = 330`
8. Tests:
   - unique size keys, category slugs and state GST codes
   - GST codes are two digits in 01–38
   - every `DEFAULT_SETTINGS` value is a non-negative safe integer
   - every upload purpose has a valid bucket and non-empty types

### SHR-04: Money and dates, plan "SHR-04" Steps 1–6
1. **`src/money/units.ts`:**
   - branded types `Paise` and `Micros`
   - constants `PAISE_PER_RUPEE = 100`, `MICROS_PER_RUPEE = 1_000_000`, `MICROS_PER_PAISE = 10_000`
   - constructor helpers that throw if the value is not a safe integer
   - write the "about ₹900 crore in micros" safe-integer limit in a comment, and state that big report totals must be in paise
2. **`src/money/math.ts`:** every function in the plan's Step 2 table with exactly that behaviour.
   - **`rupeesToPaise(input: string)`:**
     - strips `₹`, spaces and Indian or western commas
     - accepts at most 2 decimals
     - rejects negatives, empty input, letters, more than 2 decimals, and values above the safe range
     - returns a result type `{ ok: true, paise } | { ok: false, error }`
     - uses NO floats
   - **`microsToPaiseWithCarry`:** returns `{ paise, carryMicros }`; floors; carry is 0–9,999.
   - **`splitRevenue(chargeMicros, commissionBps)`:** publisher = floor(charge × (10,000 − bps) / 10,000); platform = charge − publisher. **Guard against intermediate overflow:** if `charge × 10,000` could exceed the safe integer range, compute with BigInt internally and convert back. Test this path.
   - **`percentOf(paise, bps, mode)`:** modes `floor`, `round` (half up) and `ceil`; integer maths only.
3. **`src/money/gst.ts`:**
   - `calculateGst({ taxablePaise, rateBps, supplierStateGstCode, customerStateGstCode? })`: unknown customer state = inter-state (IGST)
   - CGST = round(tax / 2), SGST = tax − CGST
   - `topupWithGst(creditPaise, rateBps)`
4. **`src/money/format.ts`:**
   - `formatINR(paise, { showPaise })` using `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`
   - `formatINRCompact(paise)` → `₹1.2 K`, `₹3.4 L`, `₹5.6 Cr`
   - `amountInWords(paise)`:
     - Indian system: thousand, lakh, crore; crores above 99 handled, e.g. "One Hundred Twenty Crore"
     - "Rupees … and … Paise Only"
     - zero rupees → "Rupees Zero Only"
5. **`src/dates/ist.ts`:** every function in the plan's Step 5 table, using offset maths only (no libraries, no `Intl` timezone dependency for the calculations).
   - All boundary functions return UTC `Date` objects.
   - `formatIST` may use `Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata' })` for display only.
6. **Tests**, all the cases in the plan's Step 6 plus:
   - [ ] 1,000 impressions at ₹15 CPM, split into random batch sizes and run through `microsToPaiseWithCarry` with carry, total exactly 1,500 paise
   - [ ] `splitRevenue`, 10,000 random cases: publisher + platform === charge, and both ≥ 0
   - [ ] GST:
     - [ ] intra-state with an odd tax amount: CGST + SGST === total
     - [ ] inter-state
     - [ ] unknown customer state
     - [ ] ₹1,000 → ₹1,180
   - [ ] `amountInWords` for 0, 1, 99, 100, 101, 1,000, 1,00,000, 1,00,00,000 and 1,234,567.89 rupees (in paise), and 50 paise only
   - [ ] IST:
     - [ ] `2026-12-05T18:29:59Z` is IST day 2026-12-05, and `18:30:00Z` is 2026-12-06
     - [ ] start/end of IST day and month across a month end
     - [ ] financial year on 31 March 23:59 IST and 1 April 00:00 IST
   - [ ] Coverage report: 100% lines and branches for `src/money/` and `src/dates/`. Configure Vitest coverage thresholds for those folders so CI fails below 100%.

### Package wiring
1. Make sure `exports` and the tsup entries cover `.`, `./enums`, `./schemas`, `./constants`, `./money`, `./dates`, and that the root `index.ts` re-exports all.
2. Prove `apps/api` and `apps/web` can import from both the root and a subpath. Add one tiny usage each, e.g. the web page shows `formatINR(118000)`, and fix any type or ESM resolution problem.
3. Check the ad-tag bundle size did not change (ad-tag must NOT import shared yet).

## Verify (all must pass; include key output in the report)
1. `pnpm lint`, `pnpm typecheck`, `pnpm test` (with coverage) and `pnpm build` are all green.
2. Coverage for `money/` and `dates/` is 100%.
3. `pnpm dev` still starts; the web page shows `₹1,180.00`.
4. `grep -rE "parseFloat|Number\(.*\.|toFixed" packages/shared/src/money` finds nothing that does money maths with floats. Explain any hit.

## Finish
1. Tick the completed SHR-01 to SHR-04 checkboxes in `docs/phase-1-tasks.md`. Leave and explain any not done.
2. Create branch `batch-2-shared`, commit:
   ```
   feat(shared): enums, common schemas, constants, money and IST date utils (SHR-01..04)
   ```
   Push, and open a pull request to `main` with `gh`. The PR body lists the task IDs and the test summary.
3. Report:
   - what was built
   - verification output
   - the Indian states list items I must verify against the GST portal
   - all assumptions and deviations
   - the PR link
````

---

## Prompt 3: API skeleton (FND-05)

````text
You are building Batch 3 of the Adspherio project: an ad platform, MERN + TypeScript monorepo. Done already: Batch 1 (monorepo, tooling, env loader, Docker infra) and Batch 2 (`@adspherio/shared`: enums incl. ErrorCode/ERROR_HTTP_STATUS, common schemas, api envelope, pagination, constants, money/date utils).

## Read first (fully)
1. docs/plans/01-foundation-and-shared-plan.md: Part A, Part C (folder structure), and the whole "BATCH 3: FND-05" section (Steps 1–12). Source of truth; follow every step.
2. docs/phase-1-tasks.md: FND-05.
3. The current `apps/api` code, `apps/api/src/config/env.ts`, and `packages/shared/src/enums/errors.ts` + `schemas/api.ts` + `schemas/pagination.ts`.

## Ground rules
- Follow the plan exactly; STOP and ask before any deviation.
- **Express 5** (latest), ESM, TypeScript.
- Every response uses the shared success and error envelopes. Never hand-write the envelope shape in a controller.
- No secrets or personal data in logs.
- Do not add auth, rate limiting, Redis, queues, storage or email; those are later batches. Leave `TODO(<TASK-ID>)` comments where the plan says something is added later.
- Keep `app.ts` (builds the app, no listening) separate from `server.ts` (connects and listens), so tests can use the app directly.
- Record all assumptions and deviations.

## Do these steps in order (plan FND-05 Steps 1–12)
1. **Install** runtime and dev dependencies from plan Step 1 (latest stable).
2. **`src/lib/logger.ts`:**
   - pino: JSON when `APP_ENV` is staging or production, pino-pretty in local
   - base fields `service` (api) and `env`
   - redact paths: `req.headers.authorization`, `req.headers.cookie`, `*.password`, `*.token`, `*.secret`, `*.pan`, `*.accountNumber`
   - export a `createLogger(service)` so the worker can reuse it in Batch 4
3. **`src/lib/errors.ts`:**
   - `AppError(code, message, details?)`; status taken from `ERROR_HTTP_STATUS`
   - helpers: `badRequest`, `unauthorized`, `forbidden`, `notFound`, `conflict`, `payloadTooLarge`, `rateLimited`, `internal`, `serviceUnavailable`
4. **`src/lib/http.ts`:**
   - `ok(res, data, meta?)`
   - `created(res, data)`
   - `noContent(res)`
5. **Middleware**, in `app.ts` in EXACTLY the plan's order (Step 5, items 1–11):
   1. trust proxy from `env.TRUST_PROXY`
   2. `middleware/requestId.ts`: use the incoming `X-Request-Id` only if it is a valid UUID, else `crypto.randomUUID()`; set it on `res` and attach it to the request logger
   3. pino-http: skip `/health`; use the request ID; log method, url, status, response time
   4. helmet
   5. cors: origin allowlist from `env.CORS_ORIGINS`, `credentials: true`
   6. compression
   7. `express.json({ limit: '100kb' })`
   8. cookie-parser
   9. routes
   10. `middleware/notFound.ts`
   11. `middleware/errorHandler.ts`:
       - `AppError` → its status and code
       - `ZodError` → 400 `VALIDATION_ERROR` with `details` as `{ path: 'a.b', message }[]`
       - body-parser `entity.too.large` → 413 `PAYLOAD_TOO_LARGE`
       - JSON syntax error → 400 `VALIDATION_ERROR`
       - Mongoose `CastError` → 400
       - Mongo duplicate key (code 11000) → 409 `CONFLICT`, mentioning the field
       - anything else → 500 `INTERNAL_ERROR`, with a generic message when `APP_ENV` is staging or production, and the full error in the log
       - every error response includes `requestId`
6. **`src/middleware/validate.ts`:**
   - `validate({ body?, query?, params? })` with shared Zod schemas
   - Express 5: `req.query` is a read-only getter, so NEVER reassign it
   - store results in `req.valid = { body, query, params }`
   - add a module augmentation for Express `Request` types, and a typed helper so controllers get inferred types
7. **`src/lib/db.ts`:**
   - `mongoose.set('strictQuery', true)` and `mongoose.set('sanitizeFilter', true)`
   - `autoIndex` true only when `APP_ENV` is local or test
   - connect with retry and exponential backoff (cap the delay)
   - log connected, disconnected and reconnected events
   - export `connectDb()`, `disconnectDb()` and `pingDb()`
8. **Routes and modules:**
   - `src/routes.ts` mounts module routers under `/api/v1`
   - health module at the ROOT (not under `/api/v1`):
     - `GET /health` → `200 { ok: true }`, no DB call
     - `GET /ready` → pings MongoDB; 200 with `{ ok: true, checks: { mongo: 'up' } }`, or 503 `SERVICE_UNAVAILABLE` with the failing checks
     - code it so Batch 4 can add the Redis check easily
   - system module, mounted ONLY when `APP_ENV` is local or test:
     - `POST /api/v1/system/echo`
     - body schema strict object `{ name: personName, email }`
     - returns the parsed body
   - Follow the module layout `modules/<name>/<name>.routes.ts | .controller.ts | .service.ts` (model only when needed)
   - Update the web dev proxy so `/api/*` maps to the API without the rewrite hack from Batch 1:
     - the web app calls `/api/health` and `/api/v1/...`
     - change the proxy so `/api/v1` passes through
     - keep `/api/health` working, or point the web page at `/api/v1`-style paths
     - tell me what you chose
9. **`src/server.ts`:**
   - order: env → `connectDb` → `createApp()` → listen → log
   - graceful shutdown on SIGTERM and SIGINT: stop accepting, wait for in-flight requests, disconnect DB, exit 0; force exit after 10 s with exit 1
   - `unhandledRejection` and `uncaughtException` → log fatal, exit 1
   - the server runs in UTC; do not set TZ
10. **Build:**
    - `tsup.config.ts`: entry `src/server.ts` (leave room for `src/worker.ts` in Batch 4), ESM, target `node24`, sourcemap, `noExternal: ['@adspherio/shared']`
    - start script `node --enable-source-maps dist/server.js`
    - confirm `pnpm --filter @adspherio/api build && pnpm --filter @adspherio/api start` works against local Mongo
11. **Tests** (`apps/api/test/`), using Supertest against `createApp()`. Use `mongodb-memory-server` (replica set mode) where a DB is needed.
    - [ ] `/health` → 200
    - [ ] `/ready` with DB up → 200; with DB disconnected → 503 with the standard error shape
    - [ ] unknown route → 404 standard shape with `requestId`
    - [ ] `/api/v1/system/echo`:
      - [ ] bad email → 400 with `details[0].path === 'email'`
      - [ ] extra unknown key → 400 (strict)
      - [ ] valid → 200 success envelope
    - [ ] malformed JSON → 400
    - [ ] body > 100 KB → 413
    - [ ] a route that throws a plain Error → 500; message is generic when `APP_ENV=production`, detailed in local
    - [ ] incoming valid `X-Request-Id` is echoed back; an invalid one is replaced
    - [ ] CORS: allowed origin gets the headers; a disallowed origin does not
    - [ ] the system module is NOT mounted when `APP_ENV=production`

## Verify (all must pass; include key output)
1. `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` are green.
2. `pnpm infra:up` and `pnpm dev`:
   - logs are readable
   - `curl -i localhost:4000/ready` → 200 with an `X-Request-Id` header
   - `curl -i -X POST localhost:4000/api/v1/system/echo -H 'content-type: application/json' -d '{"name":"A","email":"bad"}'` → 400 standard error
3. `docker stop` the mongo container → `/ready` → 503 → `docker start` it → `/ready` returns to 200 without restarting the API.
4. Ctrl+C on the API → clean shutdown log lines, process exits, no hang.

## Finish
1. Tick FND-05 checkboxes in `docs/phase-1-tasks.md` (explain any not done).
2. Branch `batch-3-api-skeleton`, commit:
   ```
   feat(api): express 5 skeleton with logging, validation, errors, health and graceful shutdown (FND-05)
   ```
   Push, open a PR with `gh`.
3. Report: what was built, verification output, assumptions and deviations, the PR link.
````

---

## Prompt 4: Jobs, file storage, email (FND-06 to FND-08)

````text
You are building Batch 4 of the Adspherio project: an ad platform, MERN + TypeScript monorepo. Done already: monorepo, tooling, env loader, Docker infra (Mongo replica set, Redis, MinIO with buckets `adspherio-public`/`adspherio-private` and a `tmp/` 1-day lifecycle rule, Mailpit); `@adspherio/shared` (enums, schemas, constants incl. `uploadPurposes`, money/date utils); the Express 5 API skeleton (logger, AppError, envelopes, validate middleware, `/health` and `/ready`, graceful shutdown, dev-only system module).

## Read first (fully)
1. docs/plans/01-foundation-and-shared-plan.md: Part A (D7, D8, D9), Part C, and the whole "BATCH 4" section (FND-06, FND-07, FND-08, every step). Source of truth.
2. docs/phase-1-tasks.md: FND-06, FND-07, FND-08.
3. Current code: `apps/api/src/{app.ts,server.ts,config/env.ts,lib/*,middleware/*,modules/*}`, `packages/shared/src/constants/uploadPurposes.ts`, `infra/docker-compose.yml`.

## Ground rules
- Follow the plan exactly; STOP and ask before deviating.
- Every new env variable is added to the Zod env schema AND `apps/api/.env.example` (with a comment and local default) in the same change.
  - FND-06 adds: `REDIS_URL`, `BULL_BOARD_USER`, `BULL_BOARD_PASSWORD`
  - FND-07 adds: `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_BUCKET_PUBLIC`, `S3_BUCKET_PRIVATE`, `PUBLIC_ASSETS_URL`
  - FND-08 adds: `EMAIL_PROVIDER` (smtp|resend), `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `RESEND_API_KEY` (required only when provider = resend), `SUPPORT_EMAIL`, `SUPPORT_PHONE`
- Job data and email props are always validated with Zod.
- No email body content and no secrets in logs or the DB.
- Upload and Bull Board endpoints are NOT protected by login yet. Add `TODO(AUTH-05)` exactly where the plan says. Make sure they are disabled or protected as the plan specifies.
- Record all assumptions and deviations.

## FND-06: Background jobs and scheduler (plan FND-06 Steps 1–7)
1. Install `bullmq`, `ioredis`, `@bull-board/api`, `@bull-board/express`, `concurrently` (dev).
2. **`src/lib/redis.ts`:**
   - factory for ioredis connections; the BullMQ connection uses `maxRetriesPerRequest: null`
   - one app connection, separate from the BullMQ connections
   - `pingRedis()`; add a `redis` check to `/ready`
   - on startup, read `CONFIG GET maxmemory-policy` and log a WARNING if it is not `noeviction`; never crash on this
3. **`src/jobs/queues.ts`:**
   - `QUEUE` constants: `system`, `email`
   - default job options EXACTLY as the plan: attempts 5, exponential backoff 5000 ms, `removeOnComplete { age: 86400, count: 1000 }`, `removeOnFail { age: 604800 }`
   - typed enqueue helpers that validate data with Zod: `enqueueSystemJob`, `enqueueEmail`
4. **`src/worker.ts`:**
   - loads env, `createLogger('worker')`, connects Mongo and Redis
   - registers processors from `src/jobs/processors/` with per-queue concurrency (email 5, system 1)
   - logs start, complete and failed with jobId, queue, name, attempt
   - leave a `TODO(FND-11)` where final failures will go to Sentry
   - graceful shutdown: `worker.close()` waits for active jobs, then closes connections; 10 s force exit
   - add `src/worker.ts` as a tsup entry; add a `start:worker` script
   - API `dev` script uses `concurrently -n api,worker` running both with `tsx watch`
5. **`src/jobs/scheduler.ts`:**
   - register `system.heartbeat` every 5 minutes with `queue.upsertJobScheduler(...)`, `tz: 'Asia/Kolkata'`, called once at worker start (idempotent)
   - the processor logs "heartbeat"
   - leave a `TODO(FND-11)` for pinging the Better Stack heartbeat URL
6. **`system.test` job:**
   - the processor logs its payload
   - if the payload has `{ fail: true }` it throws, to prove retries
   - add a dev-only route `POST /api/v1/system/jobs/test` (in the existing system module) that enqueues it
7. **Bull Board:**
   - mount at `/admin/queues`
   - only when `APP_ENV` is not production
   - behind HTTP basic auth using `BULL_BOARD_USER` and `BULL_BOARD_PASSWORD`, compared in constant time
   - `TODO(AUTH-05)` to replace with an admin-role check
8. Make `server.ts` shutdown also close the Redis connections and queues.
9. **Tests** (use the local Redis from Docker; skip with a clear message if Redis is not reachable, but CI will provide Redis in Batch 5):
   - [ ] enqueue → processed
   - [ ] failing job retries with backoff and ends failed after 5 attempts (use a tiny backoff in the test)
   - [ ] calling the scheduler registration twice leaves exactly one scheduler
   - [ ] `/ready` reports redis down → 503

## FND-07: File storage (plan FND-07 Steps 1–6)
1. Install `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`.
2. **`src/lib/storage.ts`:** functions EXACTLY as the plan table:
   - `presignUpload` (**PUT**, 300 s, signs Content-Type)
   - `headObject`
   - `moveObject` (copy then delete)
   - `deleteObject`
   - `publicUrl`
   - `signedDownloadUrl` (300 s)
   - bucket chosen by `'public' | 'private'`
3. **`src/modules/uploads/`:**
   - **`POST /api/v1/uploads/presign`:**
     - body `{ purpose, fileName, contentType, size }` (strict Zod)
     - check purpose, type and size against `uploadPurposes` from shared
     - key = `tmp/<purpose>/<uuid>.<ext>`, with the ext from an allow-listed MIME → extension map (never from the user's file name)
     - returns `{ uploadUrl, key, headers: { 'Content-Type' }, expiresAt }`
   - **`POST /api/v1/uploads/confirm`:**
     - body `{ key }`; the key must match `^tmp/<known-purpose>/<uuid>.<ext>$`
     - `headObject`: real size and content type must satisfy the purpose rules
     - OK → move to `<purpose>/<yyyy>/<mm>/<uuid>.<ext>` (IST year and month via the shared date utils) and return `{ key, url }` for public or `{ key }` for private
     - not OK → delete and return `VALIDATION_ERROR`
     - missing object → `NOT_FOUND`
   - Both endpoints: dev and test only for now, with `TODO(AUTH-05)`.
   - Note in code: content sniffing, image re-encoding and ffprobe come in SEC-01, CRE-01 and CRE-02.
4. **Bucket CORS:**
   - update `minio-init` to set CORS on both buckets: allow `PUT` and `GET` from `http://localhost:5173`, header `Content-Type`
   - if this MinIO version applies CORS globally instead of per bucket, configure it the way that works and explain
5. **Dev page `apps/web/src/dev/UploadTest.tsx`** at route `/dev/upload`, only when `import.meta.env.DEV`:
   - file picker → presign → PUT with a progress bar (XHR for progress) → confirm → show the image from the returned URL
   - show readable errors
   - add minimal routing if the web app has none yet (react-router), with no other pages
6. **Tests:**
   - [ ] unit: purpose validation (allowed/denied type, too big), key format, extension map
   - [ ] integration against local MinIO:
     - [ ] presign → PUT with fetch → confirm → object at the final path and gone from `tmp/`
     - [ ] wrong real content type → rejected and deleted
     - [ ] private purpose: object not readable anonymously (403) and readable via `signedDownloadUrl`

## FND-08: Email service (plan FND-08 Steps 1–6)
1. Install `nodemailer`, `resend`, `@react-email/components`, `@react-email/render` (or whatever the current React Email render API is), `react`, `react-dom`, and dev types. Configure tsup and tsconfig for `.tsx` in the api.
2. **`src/lib/email/`:**
   - provider interface `send({ to, subject, html, text, replyTo?, tags? }) → { providerMessageId }`
   - `smtpProvider` (nodemailer, Mailpit locally)
   - `resendProvider`
   - picked by `EMAIL_PROVIDER`
   - env schema rules: `RESEND_API_KEY` required only for resend; `SMTP_HOST` and `SMTP_PORT` required only for smtp
3. **Brand logo PNG for email:**
   - export the full-colour logo `assets/brand/adspherio-logo.svg` to a 2× PNG (about 400 px wide, transparent) and save it as `assets/brand/adspherio-logo-email@2x.png` (use `sharp` via a script in `scripts/`, and keep the script)
   - add a script that uploads it to the public bucket as `brand/adspherio-logo-email@2x.png`
   - the layout uses `PUBLIC_ASSETS_URL + '/brand/adspherio-logo-email@2x.png'`
   - NEVER use SVG in email
4. **`src/emails/components/Layout.tsx`**, plan Step 3 exactly:
   - logo header
   - colours: button `#2563EB`, headings `#0B1F3A`, muted `#64748B`, background `#F8FAFC`
   - font stack `'Plus Jakarta Sans', Arial, Helvetica, sans-serif`
   - footer: "Adspherio", support email and phone from env, "You received this because you have an Adspherio account", company address placeholder with `TODO(ADM-05)`
   - max width 600 px, mobile friendly, dark-mode safe
   - also: `Button`, `Heading`, `Paragraph`, `InfoBox`, `KeyValueTable`
5. **`src/emails/templates/TestEmail.tsx`:**
   - exports `subject(props)`, a Zod `propsSchema` and the component
   - a template registry maps template name → `{ subject, propsSchema, Component }`
   - plain text is generated from the HTML
   - script `email:preview` runs the React Email preview server for `src/emails`
6. **`emailLogs` Mongoose model** (`src/modules/email/emailLog.model.ts`):
   - fields: `template`, `to`, `subject`, `status` (`queued` | `sent` | `failed`), `providerMessageId`, `error`, `attempts`, `relatedType?`, `relatedId?`, `createdAt`, `sentAt`
   - index `{ to: 1, createdAt: -1 }`
   - NO body stored
7. **`sendEmail({ template, to, props, related? })`:**
   - validate props with the template schema
   - create an `emailLogs` record (queued)
   - enqueue to `QUEUE.email` with the log ID
8. **Email processor in the worker:**
   - load the log → render HTML and text → send
   - update the log to `sent` (`providerMessageId`, `sentAt`, `attempts`)
   - on the final failed attempt, update to `failed` with the error message (no secrets)
   - earlier failures only increment `attempts` and rethrow
9. Script `email:test <to>` (`pnpm --filter @adspherio/api email:test you@example.com`) calls `sendEmail` with `TestEmail`. It needs the worker running; print a hint if the job is not picked up within 10 s.
10. **Tests:**
    - [ ] the template renders, the subject is correct, the logo URL is present, and the text version is not empty
    - [ ] `sendEmail` rejects bad props
    - [ ] the processor with a fake provider: success → `sent`; repeated failure → `failed` after the last attempt

## Verify (all must pass; include key output)
1. `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` are green.
2. `pnpm infra:reset` then `pnpm dev`:
   - API and worker both start
   - `/ready` shows mongo and redis up
   - a Redis maxmemory warning does NOT appear
3. `POST /api/v1/system/jobs/test` → worker logs it.
4. The same with `{ "fail": true }` → Bull Board (`localhost:4000/admin/queues`, basic auth) shows 5 attempts, then failed.
5. Wait for, or temporarily shorten, the heartbeat schedule and show the "heartbeat" log line. Restart the worker → still exactly one scheduler.
6. Open `http://localhost:5173/dev/upload`, upload a PNG → it shows from the public URL. Try a `.txt` renamed to `.png` → rejected.
7. `email:test` → the email appears in Mailpit (`localhost:8025`) with the logo, brand colours and footer. Report Mailpit's HTML check result. `emailLogs` record = `sent`.
8. Stop the mailpit container → `email:test` → the job retries → after the last attempt `emailLogs.status = failed` → start mailpit again.

## Finish
1. Tick FND-06, FND-07 and FND-08 checkboxes in `docs/phase-1-tasks.md` (explain any not done).
2. Branch `batch-4-jobs-storage-email`, commit:
   ```
   feat(api): bullmq jobs and scheduler, s3 uploads, branded email via queue (FND-06..08)
   ```
   Push, open a PR with `gh`.
3. Report:
   - what was built
   - verification output
   - a Mailpit screenshot path if possible
   - assumptions and deviations
   - the PR link
````

---

## Prompt 5A: CI, Docker, deploy workflow and monitoring code (FND-09 + code part of FND-10/11)

This part needs **no cloud accounts**. It prepares all code and config, so 5B only has to connect accounts.

````text
You are building Batch 5A of the Adspherio project: an ad platform, MERN + TypeScript monorepo (pnpm + Turborepo; apps/api with Express 5 server + BullMQ worker; apps/web Vite React; packages/shared; packages/ad-tag). Batches 1–4 are done.

## Read first (fully)
1. docs/plans/01-foundation-and-shared-plan.md: Part A (D10–D13), and the whole "BATCH 5" section (FND-09, FND-10, FND-11, every step). Source of truth.
2. docs/phase-1-tasks.md: FND-09, FND-10, FND-11.
3. Current: root package.json, turbo.json, `apps/api` (server.ts, worker.ts, app.ts, env.ts, tsup config, jobs/), `apps/web` (vite.config.ts, main.tsx), `packages/ad-tag` build output.

## Ground rules
- Follow the plan exactly; STOP and ask before deviating.
- This batch writes code and config ONLY. Do not create cloud resources, and do not require real DSNs or tokens. Everything must work with empty or optional values locally and in CI.
- New env variables:
  - API: `SENTRY_DSN` (optional locally; required when `APP_ENV` is staging or production), `METRICS_TOKEN` (required when staging or production), `GIT_SHA` (optional, used as release), `HEARTBEAT_URL` (optional)
  - Web: `VITE_SENTRY_DSN`, `VITE_GIT_SHA`

  Add them to the Zod schemas and `.env.example` files.
- No personal data to Sentry.
- Record all assumptions and deviations.

## FND-09: CI (plan FND-09 Steps 1–4)
1. **`.github/workflows/ci.yml`:**
   - on `pull_request`, and `push` to `main`
   - concurrency group per ref with cancel-in-progress
   - **job `checks`**, ubuntu-latest, timeout 20 min:
     - checkout
     - `pnpm/action-setup` (reads `packageManager`)
     - `actions/setup-node` with `node-version-file: .nvmrc`, cache pnpm
     - `actions/cache` for `.turbo` (key on OS + lockfile hash + sha, with restore-keys)
     - `pnpm install --frozen-lockfile`
     - `pnpm format:check`
     - `pnpm turbo run lint typecheck test build`
     - `node scripts/check-size.mjs packages/ad-tag/dist/tag.js 15360`
     - service container `redis:7` on 6379, with a health check
     - env for tests: `REDIS_URL=redis://localhost:6379`, `APP_ENV=test`
     - MinIO-dependent integration tests must be skipped cleanly in CI unless a MinIO service is added. Choose one: add a MinIO service container and create the buckets in a step, OR tag those tests and skip them when `S3_ENDPOINT` is not reachable. Tell me which and why; prefer running them.
   - **job `secrets-scan`:** gitleaks over the repo (`gitleaks/gitleaks-action` or the CLI), full history on pushes.
2. **`scripts/check-size.mjs`:**
   - args: file path and max bytes
   - gzips with `node:zlib` at level 9
   - prints raw and gzip sizes
   - exits 1 if gzip size > max
   - clear message if the file is missing
3. **`.github/dependabot.yml`:**
   - ecosystems `npm` (root directory) and `github-actions`
   - weekly
   - groups: one group for minor and patch npm updates, separate PRs for majors
4. **`.github/pull_request_template.md`**, sections:
   - Task IDs
   - What changed
   - How tested
   - Screenshots (UI)
   - Checklist: env example updated / tests added / task file ticked / no secrets
5. Write `docs/runbooks/github-setup.md` with the exact clicks for branch protection on `main`:
   - PR required
   - required checks `checks` and `secrets-scan`
   - no force push
   - Dependabot alerts and secret scanning on

## FND-10, code part (plan FND-10 Steps 4, 5, 8)
1. **`apps/api/Dockerfile`**, multi-stage:
   1. `turbo prune @adspherio/api --docker`
   2. install with the frozen lockfile using the pruned `json/` + lockfile
   3. copy the `full/` sources and build
   4. final stage `node:24-slim`:
      - production dependencies only
      - copy `dist`
      - `NODE_ENV=production`
      - non-root `USER node`
      - `EXPOSE 4000`
      - default `CMD ["node","--enable-source-maps","dist/server.js"]`
   - the worker runs the same image with the command overridden to `dist/worker.js`
   - `ARG GIT_SHA` → `ENV GIT_SHA`
   - add a root `.dockerignore`
   - build it locally with `docker build -f apps/api/Dockerfile .` and run it against the local infra (`--network host`, or the compose network) to prove `/ready` = 200 and the worker command starts
2. `src/migrate.ts` placeholder entry (tsup entry, logs "no migrations yet", exits 0) with `TODO(DB-03)`, so the Render pre-deploy command exists.
3. **`apps/web/public/_headers`:**
   - `/index.html` → `Cache-Control: no-cache`
   - `/assets/*` → `Cache-Control: public, max-age=31536000, immutable`
   - SPA fallback for Cloudflare Pages: `public/_redirects` with `/* /index.html 200`, if Pages needs it for this setup (check current Pages behaviour; explain your choice)
4. **`.github/workflows/deploy.yml`:**
   - **staging:** triggered by `workflow_run` of CI completed successfully on `main` → calls Render deploy hooks for api and worker (`secrets.RENDER_DEPLOY_HOOK_API_STAGING`, `..._WORKER_STAGING`), passing the commit SHA
   - **production:** `workflow_dispatch` (input: git SHA, default the latest main) and tags `v*`, using GitHub environment `production` (approval is configured in 5B) → calls the production deploy hooks
   - also uploads source maps to Sentry when `SENTRY_AUTH_TOKEN` is set (skip cleanly when not)
   - comment in the workflow that Cloudflare Pages deploys the web app from its own Git integration
5. Write `docs/runbooks/deploy-and-rollback.md`:
   - how a deploy flows
   - how to promote to production
   - how to roll back on Render and on Cloudflare Pages
   - where env variables live

## FND-11, code part (plan FND-11 Steps 1, 4, 5)
1. **API Sentry** (`src/lib/sentry.ts`), initialised FIRST in `server.ts` and `worker.ts` (follow the current `@sentry/node` ESM setup docs):
   - when `SENTRY_DSN` is empty: no-op
   - `environment = APP_ENV`, `release = GIT_SHA`
   - `sendDefaultPii: false`
   - `beforeSend` removes cookies, authorization headers and request bodies
   - `tracesSampleRate 0.1`
   - Express error handler integration placed correctly relative to our own error handler (our handler still sends the response)
   - tag `service=api` or `service=worker`
   - in the worker: report FINAL job failures with tags queue, job name, job ID (never job data); remove the `TODO(FND-11)`
2. **Web Sentry:**
   - `@sentry/react` init in `main.tsx` when `VITE_SENTRY_DSN` is set
   - React error boundary with a simple branded "Something went wrong, reload" screen
   - Sentry Vite plugin for source maps, active only when `SENTRY_AUTH_TOKEN` is present at build time
   - source maps NOT deployed publicly (delete `.map` files after upload, or use `hidden` source maps)
3. **Metrics** (`src/lib/metrics.ts`, prom-client):
   - `http_request_duration_seconds` histogram, labels method, route (the route pattern, NOT the raw URL), status
   - `http_requests_total`
   - `queue_jobs_waiting` and `queue_jobs_failed` gauges per queue, refreshed every 30 s
   - default Node metrics
   - `GET /metrics` protected by `Authorization: Bearer <METRICS_TOKEN>`, compared in constant time; 401 otherwise; when `METRICS_TOKEN` is empty locally, allow only from localhost
4. **Heartbeat:** the `system.heartbeat` processor pings `HEARTBEAT_URL` with a GET and a 5 s timeout when it is set; errors are logged, never thrown. Remove the `TODO(FND-11)`.
5. **Debug error endpoint:** `POST /api/v1/system/debug-error`:
   - available when `APP_ENV` is local or staging
   - requires the `METRICS_TOKEN` bearer
   - throws a test error so Sentry and alerts can be tested
   - make sure the system module mounting rules allow this route on staging while `echo` and the other dev routes stay local and test only
6. **Tests:**
   - [ ] `/metrics` 401 without a token and 200 with one
   - [ ] the route label is the pattern
   - [ ] Sentry `beforeSend` removes cookie, authorization and body
   - [ ] the heartbeat ping is called when `HEARTBEAT_URL` is set and skipped when not
   - [ ] debug-error not mounted in production

## Verify (include key output)
1. `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` are green.
2. `node scripts/check-size.mjs packages/ad-tag/dist/tag.js 15360` passes, and fails with a max of 10.
3. Docker image builds; the container's `/ready` = 200 against local infra; the worker command starts and logs a heartbeat registration.
4. `actionlint` (if available, else `npx`) passes on both workflows.
5. Push the branch and open a PR: CI runs on GitHub; report the result. If CI fails, fix it until green.

## Finish
1. Tick the FND-09 boxes. For FND-10 and FND-11, tick only the code-related boxes and list what remains for 5B.
2. Branch `batch-5a-ci-deploy-monitoring`, commit:
   ```
   ci: github actions, docker image, deploy workflow, sentry and metrics (FND-09, FND-10/11 code)
   ```
   Push, open a PR with `gh`.
3. Report:
   - what was built
   - CI result link
   - Docker check output
   - assumptions and deviations
   - the exact list of secrets and env variables I will need in 5B, per environment
````

---

## Prompt 5B: Cloud setup, staging and production (FND-10 + FND-11, guided)

This prompt is **guided**: Claude tells you what to click and asks you for values. You create the accounts.

**Have these ready first:**

- the domain name
- logins for Cloudflare, MongoDB Atlas, Render, Resend, Sentry, Better Stack and Grafana Cloud
- GitHub admin access to the repo

```text
You are helping me with Batch 5B of the Adspherio project: connecting cloud accounts and bringing staging and production online. All code and config were finished in Batch 5A (Dockerfile, deploy workflow, Sentry, metrics, runbooks).

## Read first (fully)
1. docs/plans/01-foundation-and-shared-plan.md: Part A (D10–D13), and "BATCH 5" FND-10 Steps 1–9 and FND-11 Steps 1–6.
2. docs/runbooks/github-setup.md and docs/runbooks/deploy-and-rollback.md.
3. The env variable and secret list from the Batch 5A report (re-derive it from the env schemas if you do not have it).

## How we work
- I create the accounts and click in the dashboards. You give me exact, numbered instructions ONE SECTION AT A TIME, wait for me to say "done" or to paste values, then verify what you can from the terminal (curl, dig, gh) before moving on.
- Never ask me to paste secret values into this chat. For secrets, tell me exactly where to paste them (Render env, GitHub secrets, Cloudflare Pages env). Use `gh secret set` only if I choose to run it myself.
- Staging first. Do production only after every staging check passes and I say "go production".
- Keep a checklist file `docs/runbooks/environments.md` updated as we go. It lists, per environment:
  - URLs
  - which service hosts what
  - regions
  - which env variables are set where (names only, never values)
  - the date set up

## Sections (in this order)
1. **GitHub:**
   - branch protection and security settings exactly as `docs/runbooks/github-setup.md`
   - environments `staging` and `production`; `production` gets me as a required reviewer
   - verify with `gh api`
2. **Cloudflare DNS:**
   - add the domain
   - SSL mode Full (strict), Always Use HTTPS
   - plan the records for `staging-app`, `staging-api`, `staging-cdn`, `staging-ads` (reserved), and `app`, `api`, `cdn`, `ads` (reserved)
   - explain why staging uses `staging-*` (free SSL covers one subdomain level)
3. **MongoDB Atlas:**
   - staging cluster and production cluster (M10+ with continuous backups), both in AWS Mumbai `ap-south-1`
   - a separate DB user per environment with readWrite on its own database only
   - network access limited to Render's outbound IPs (not 0.0.0.0/0 in production)
   - connection strings go into Render env (I paste them there)
4. **Render:**
   - Key Value (Redis) per environment, same region as the API, `maxmemory-policy` = `noeviction`, internal URL only
   - per environment a Web Service `api`:
     - Docker, `apps/api/Dockerfile`
     - health check `/ready`
     - pre-deploy `node dist/migrate.js`
     - auto-deploy OFF (deploy hooks only)
   - per environment a Background Worker `worker`: same Dockerfile, command `node --enable-source-maps dist/worker.js`
   - all env variables set (`APP_ENV`, `TRUST_PROXY=1`, `CORS_ORIGINS` = that environment's web URL, etc.)
   - custom domains `staging-api` / `api`
   - deploy hook URLs go into GitHub secrets
5. **Cloudflare R2:**
   - four buckets: `adspherio-{staging,prod}-{public,private}`
   - public buckets connected to `staging-cdn` / `cdn`
   - private buckets with no public access
   - lifecycle rule: delete `tmp/` after 1 day
   - CORS: PUT and GET from that environment's web URL, header Content-Type
   - API token limited to that environment's buckets
   - upload `assets/brand/adspherio-logo-email@2x.png` to each public bucket at `brand/`
6. **Cloudflare Pages:**
   - connect the GitHub repo
   - build `pnpm turbo run build --filter=@adspherio/web`, output `apps/web/dist`
   - production branch `main` → staging site at `staging-app`
   - production site setup at `app`, using the method we agree on, so production web deploys only on promotion
   - env variables `VITE_API_URL`, `VITE_APP_ENV`, `VITE_SENTRY_DSN`, `VITE_GIT_SHA`
7. **Resend:**
   - verify the sending domain (or `mail.` subdomain): SPF and DKIM records in Cloudflare
   - DMARC `p=none` with a report address
   - staging limited to an allow-list of team emails (implement the allow-list in the email provider layer if Resend has no setting for it: add `EMAIL_ALLOWLIST` env, used only when `APP_ENV=staging`, with a test; this is the ONLY code change allowed in 5B, on its own branch and PR)
8. **Sentry:**
   - projects `adspherio-api` and `adspherio-web`
   - DSNs into the right env variables
   - `SENTRY_AUTH_TOKEN`, org and project names into GitHub secrets for source maps
   - alert rules: new issue, and more than N events in 5 minutes → email
9. **Better Stack:**
   - Render log streams for api and worker
   - saved searches: errors, by requestId, by service
   - uptime monitors every 1 minute for `staging-api/ready`, `api/ready`, `staging-app` and `app`, alert after 2 failures
   - heartbeat monitor (15 min) → its URL into `HEARTBEAT_URL`
10. **Grafana Cloud:**
    - scrape `https://<api>/metrics` with the bearer token
    - dashboard: request rate, p95 latency, 5xx rate, queue waiting and failed
    - alert rules from plan FND-11 Step 5: 5xx > 2% for 5 min; p95 > 1 s for 10 min; email waiting > 500 or any failed jobs in 15 min

## Staging checks (all must pass before production; run what you can yourself)
- [ ] `curl -i https://staging-api.<domain>/ready` → 200 with mongo and redis up
- [ ] `https://staging-app.<domain>` loads and shows API health
- [ ] worker heartbeat logs appear in Render and Better Stack; the heartbeat monitor is green
- [ ] merging a PR to main → CI → deploy workflow → new release live (show me the SHA)
- [ ] upload test through `staging-cdn` works, if the dev upload page is enabled on staging only (decide with me)
- [ ] staging email to an allow-listed Gmail arrives with SPF, DKIM and DMARC = PASS (ask me to check "Show original")
- [ ] debug-error → Sentry issue with release and environment, plus an alert email
- [ ] forced frontend error → Sentry with readable source
- [ ] stop the staging API for 3 min → uptime alert, then recovery alert
- [ ] stop the staging worker → heartbeat alert
- [ ] Grafana shows live numbers
- [ ] one rollback tried on Render and on Pages, then rolled forward again

## Production
Only after I say "go production":
- repeat for production
- deploy via the production workflow with approval
- check `/ready`, the web app, Sentry environment, uptime and metrics
- do NOT run the debug-error or a rollback test in production unless I ask

## Finish
1. Tick the remaining FND-10 and FND-11 boxes in `docs/phase-1-tasks.md`.
2. Commit the updated `docs/runbooks/environments.md` and task file on branch `batch-5b-environments`, push, open a PR.
3. Report:
   - all URLs
   - what is live
   - any check that did not pass and why
   - the monthly cost estimate per service at current plan tiers (from the providers' pricing pages; say if you could not confirm)
```
