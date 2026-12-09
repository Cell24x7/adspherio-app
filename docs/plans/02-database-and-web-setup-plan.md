# Plan 02: Data model (DB) + Web app setup (UI-01)

**Covers:** DB-01, DB-02, DB-03 and UI-01 from [phase-1-tasks.md](../phase-1-tasks.md). These finish milestone **M1 (Foundation)**.
**Result:**

- every collection has a typed Mongoose model, and its relations are documented in [data-model.md](../data-model.md)
- indexes and data retention are set up
- migrations and seed data run with one command
- the web app has the brand theme, fonts, TanStack Query and shadcn/ui

**Written:** 2026-12-07. Batch 5B (cloud setup) waits for the accounts. Until then the user asked to keep MongoDB local and to choose the other env values.

---

## Part A: Decisions this plan uses

| #   | Decision                 | This plan uses                                                                                                                                                                                                                                                     | Other option                                                    |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| E1  | Where models live        | `apps/api/src/modules/<module>/<name>.model.ts`, plus `src/models.ts`, which imports every model, so migrations and tests see all of them                                                                                                                          | One `models/` folder                                            |
| E2  | Money fields             | Whole numbers, with the unit in the field name: `…Paise`, `…Micros` and `…Bps`. A shared Mongoose validator rejects fractions                                                                                                                                      | Decimal128                                                      |
| E3  | Sensitive KYC fields     | **AES-256-GCM** field encryption in the app (`lib/crypto.ts`). Key from `DATA_ENCRYPTION_KEY`, versioned (`v1:`) so the key can be rotated. PAN also gets an HMAC "blind index", to find duplicates without decrypting. Only the last 4 digits are stored in clear | MongoDB Queryable Encryption (Atlas only, and no local support) |
| E4  | Never-edited collections | `ledgerEntries` and `auditLogs` block every update and delete in schema middleware                                                                                                                                                                                 | Only a code-review rule                                         |
| E5  | Raw event retention      | Each event stores its own `expiresAt`, and a TTL index uses `expireAfterSeconds: 0`. If the retention setting changes, new events follow it without rebuilding the index                                                                                           | A TTL on `createdAt` (fixed days)                               |
| E6  | IP addresses in events   | Only a keyed hash of the IP is stored (privacy, SEC-02). Raw IPs exist only in memory and in Redis counters                                                                                                                                                        | Raw IPs                                                         |
| E7  | Migration tool           | **A small runner of our own** in the style of migrate-mongo (see Part C). It uses a `migrations` changelog, a lock, and `up` / `down` / `status` / `create` commands. Migrations are TypeScript and listed in one file                                             | migrate-mongo                                                   |
| E8  | Index creation           | Locally and in tests: Mongoose `autoIndex`. Staging and production: `migrate` creates any missing index before running migrations, and only logs indexes that are no longer declared (it never drops them)                                                         | `syncIndexes()` (drops indexes)                                 |
| E9  | Base data                | Categories, default settings, countries and Indian states are added by **migrations**, so they run once in every environment and never overwrite later admin edits                                                                                                 | A seed script run by hand                                       |
| E10 | Super admin              | CLI `db:seed:admin`: email from `--email` or `SEED_ADMIN_EMAIL`, password from `SEED_ADMIN_PASSWORD` or a hidden prompt. Refuses if a super admin already exists. 2FA is forced at first login (AUTH-04)                                                           | An env var read at boot                                         |
| E11 | Password hashing         | **argon2id** with `@node-rs/argon2` (prebuilt binaries, no build step). OWASP settings: 19 MiB memory, 2 passes, 1 lane                                                                                                                                            | bcrypt                                                          |
| E12 | Demo data                | `db:seed:demo`, local only. It adds 2 advertisers, 2 publishers, sites, ad units, campaigns, ads, wallet entries and 7 days of events with matching hourly and daily stats. `db:reset` drops the local database and runs everything again                          | Fixtures in JSON                                                |
| E13 | Geo master data          | Now: countries and Indian states with GST codes. **GEO-01** adds the full city and pincode import (India Post data). The demo seed adds 8 metro cities for demo campaigns                                                                                          | The full import now                                             |
| E14 | Tailwind                 | **Tailwind CSS v4** with the Vite plugin. Theme tokens live in CSS (`@theme`)                                                                                                                                                                                      | Tailwind v3 with a JS config                                    |
| E15 | Fonts                    | Self-hosted with Fontsource (`@fontsource-variable/inter` and `plus-jakarta-sans`). No requests go to Google Fonts (privacy, speed)                                                                                                                                | Google Fonts link                                               |
| E16 | shadcn/ui                | `components.json` set up for Tailwind v4, with `cn()` and the brand tokens mapped to shadcn's variables. Base components: Button, Card, Badge, Input, Label                                                                                                        | A different UI kit                                              |

### Collections added that the task list does not name

| Collection        | Why                                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `authTokens`      | Email verification, password reset, email change and admin invite links (AUTH-01, AUTH-03, AUTH-06): hashed, single use, expiring |
| `settingsHistory` | "Settings with change history": one row per change, so the `settings` document stays small                                        |
| `counters`        | Invoice and credit note numbers with no gaps, per financial year (WAL-04)                                                         |
| `webhookEvents`   | Razorpay webhooks are processed once, even if they arrive twice (WAL-02)                                                          |
| `migrations`      | The migration changelog (DB-03)                                                                                                   |

---

## Part B: DB-01 and DB-02 steps

1. `DATA_ENCRYPTION_KEY` goes into the env schema (required everywhere, at least 32 characters, created with `pnpm gen:secret`). Add it to `.env.example`, `.env.test` (a fixed test value) and the local `.env`.
2. `lib/crypto.ts`:
   - `encryptField` / `decryptField` use AES-256-GCM with a random 12-byte IV. The output is `v1:<iv>:<tag>:<ciphertext>` (base64url)
   - `blindIndex(purpose, value)` uses HMAC-SHA256 with a separate key
   - both keys come from `DATA_ENCRYPTION_KEY` through HKDF
   - `hashIp` uses HMAC as well
3. `lib/password.ts`: `hashPassword` and `verifyPassword` (argon2id).
4. `lib/mongoose.ts` helpers:
   - `paiseField`, `microsField` and `bpsField` (safe-integer validators)
   - `statusHistorySchema`
   - `addressSchema`
   - `geoPointSchema`
   - `immutable(schema)`, which blocks updates and deletes
5. One model file per collection (list in [data-model.md](../data-model.md)). Each model:
   - exports `<Name>Model` and the `<Name>` type
   - uses enum values from `@adspherio/shared`
   - names its collection explicitly
   - declares the indexes its queries need (DB-02), next to the schema
6. `src/models.ts` imports every model and exports `ALL_MODELS`.
7. Tests (MongoDB in memory):
   - every model creates its indexes
   - the required unique and TTL indexes exist
   - ledger and audit rows cannot be changed
   - money validators reject fractions
   - encryption round trip, and tampered text is refused
   - password hash and verify

## Part C: DB-03 steps

1. `src/db/migrator.ts`:
   - `migrations` changelog `{ _id: name, appliedAt, durationMs }`
   - a lock document in `migrationLocks`, with a TTL of 10 minutes
   - `up()` runs pending migrations in order and stops on the first error
   - `down(steps)` rolls back
   - `status()` lists each migration as applied or pending
   - `ensureIndexes(models)` creates missing indexes and logs ones that are no longer declared
2. `src/migrations/index.ts` lists the migrations in order:
   - `20261207-001-seed-categories`: inserts `CATEGORY_SEED` if missing (never overwrites)
   - `20261207-002-seed-settings`: business rules from `DEFAULT_SETTINGS`, company details for invoices (placeholders marked "confirm with your CA"), fraud rules
   - `20261207-003-seed-geo`: about 250 countries (ISO codes, names from `Intl.DisplayNames`) and the 36 Indian states and UTs
3. `src/migrate.ts`: CLI (`up`, the default, then `down [n]`, `status` and `create <name>`). Built to `dist/migrate.js` for Render's pre-deploy command.
4. Scripts:
   - `db:seed:admin`
   - `db:seed:demo`
   - `db:reset`: local only, and refuses unless the database host is `localhost`
5. Tests: migrations run on an empty database, a second run changes nothing, the lock blocks a parallel run, `down` works, and the seeds stay idempotent.

## Part D: UI-01 steps

1. Install:
   - `tailwindcss` and `@tailwindcss/vite`
   - `@tanstack/react-query` and its devtools (devtools in dev only)
   - `class-variance-authority`, `clsx` and `tailwind-merge`
   - `lucide-react`
   - `tw-animate-css`
   - the Fontsource fonts
   - `prettier-plugin-tailwindcss`
2. `src/styles/globals.css`:
   - brand tokens (`brand-blue`, `brand-navy`, `brand-orange`, light blue, background, border, muted text, success, warning, error, info)
   - corner radius: 8px for controls, 12px for cards
   - fonts: Plus Jakarta Sans for headings, Inter for body text
   - a `tabular-nums` default for numbers
   - shadcn variables mapped to these tokens
3. `components.json`, `src/lib/utils.ts` (`cn`) and `src/components/ui/*`, with the `@/` path alias.
4. `src/lib/queryClient.ts`: retry rules (none for 4xx), stale time, and a `QueryClientProvider` in `main.tsx`.
5. Home page restyled with the theme. A `/dev/theme` page (dev only) shows the colours, type, radius and components.
6. Tests: `cn` merging, query client retry rules, and the theme page renders.

## Part E: Done checks

- `pnpm lint typecheck test build` passes, and so does CI on `main`.
- `pnpm --filter @adspherio/api db:reset` on local Docker gives: migrations applied, an admin, and demo data. The second `db:migrate` says "nothing to migrate".
- In MongoDB, `events` has a TTL index on `expiresAt`, and the unique indexes exist.
- `localhost:5173` uses the brand fonts and colours. `/dev/theme` shows every token.

---

## Changes found while building (2026-12-07)

| Planned                          | Actual                                                                                                | Why                                                                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| migrate-mongo                    | **Own runner** (`src/db/migrator.ts`), same model                                                     | migrate-mongo loads migration files by path at runtime. That breaks with the bundled TypeScript build (tsup) and the `@/` path aliases. A static, type-checked list is bundled into `dist/migrate.js` |
| Super admin script only locally  | **Also built:** `dist/seed-admin.js`                                                                  | Production needs a way to create the first admin from the Render shell                                                                                                                                |
| Generic money field helpers      | **Overloaded** `paiseField` / `microsField` / `bpsField`                                              | With a generic, TypeScript inferred `required` from the schema's context and typed every optional money field as required                                                                             |
| Query operators in filters       | **`trusted({ $in: … })`**                                                                             | `sanitizeFilter` (FND-05) turns any `$` operator in a filter into a plain value, so trusted code must mark its operators                                                                              |
| `ensureIndexes` diffs right away | **Waits for `model.init()` first**                                                                    | Locally Mongoose builds indexes in the background; diffing at the same time gave random results in tests                                                                                              |
| Muted text token `muted`         | **`muted-text`** (`text-muted-foreground` in components)                                              | shadcn uses `bg-muted` for a light grey surface; the brand's muted text colour would have made those surfaces dark                                                                                    |
| shadcn CLI                       | Base components written by hand in shadcn's style, with `components.json` so `shadcn add` works later | Faster and no interactive prompts; same file layout as the CLI                                                                                                                                        |
