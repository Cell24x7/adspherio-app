# Plan 03: Login and accounts (milestone M2)

**Covers:** from [phase-1-tasks.md](../phase-1-tasks.md):

- AUTH-01 to AUTH-07
- UI-02 to UI-06
- ACC-01 to ACC-03
- ADM-02, ADM-08
- NTF-01, NTF-02

FND-06 and FND-08 (also in M2) were finished in plan 01.

**Result:** users sign up as advertiser or publisher, verify their email, log in (with 2FA), and fill in their profile. An admin approves or rejects them, and every step sends email and in-app notifications.

**Written:** 2026-12-07. MongoDB stays local until Batch 5B (cloud) is done.

---

## Part A: Decisions this plan uses

| #   | Decision                    | This plan uses                                                                                                                                                                                                                                                                                                                                                                                |
| --- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Access token                | **JWT (HS256, `jose`), 15 minutes**, signed with `JWT_ACCESS_SECRET`. The web app keeps it **in memory only** (never in localStorage) and sends it as `Authorization: Bearer`. Bearer headers are not sent automatically by the browser, so normal API calls need no CSRF token                                                                                                               |
| L2  | Refresh token               | 32 random bytes in an **httpOnly, Secure, SameSite=Strict cookie** `adsp_rt` with `Path=/api/v1/auth`. Only its SHA-256 hash is stored. It rotates on every refresh: the old session row is marked `rotated`, and a new row joins the same family. Reusing a rotated token (after a 20-second grace for two tabs) revokes the whole family. Sessions last 30 days                             |
| L3  | CSRF                        | Cookie endpoints (`/auth/refresh`, `/auth/logout`) require an allowed `Origin` header and the custom header `X-Requested-With: adspherio`. A cross-site form cannot send either. Together with SameSite=Strict this covers SEC-01's CSRF item                                                                                                                                                 |
| L4  | Account checks per request  | `requireAuth` loads the user (a few fields, by `_id`) on every request. Suspension, a password change (`passwordChangedAt` later than the token's `iat`) and role changes take effect at once, not after 15 minutes                                                                                                                                                                           |
| L5  | Status flow                 | `pending_email` → (verify) → `pending_profile` → (submit profile) → `pending_approval` → `active` / `rejected` (edit and resubmit → `pending_approval`). `suspended` from any status. Users can log in with any status; the web app shows the matching screen, and business endpoints need `active` (`requireActive`)                                                                         |
| L6  | Login protection            | Redis rate limits (`rate-limiter-flexible`): 20 attempts per IP per 15 minutes, 10 per email per 15 minutes. After 5 wrong passwords in a row, the account is locked for 15 minutes. The answer is always "Invalid email or password". Unknown emails still run a dummy argon2 check, so timing does not reveal accounts                                                                      |
| L7  | Email links                 | Hashed single-use `authTokens`. Verify email: 24 hours. Password reset: 1 hour. Email change: 24 hours. Admin invite: 7 days. Resending is limited (1 a minute, 5 an hour). Links open the web app (`WEB_APP_URL/verify-email?token=…`), which posts the token to the API                                                                                                                     |
| L8  | 2FA                         | TOTP (`otpauth`: SHA-1, 6 digits, 30 seconds, ±1 step, no reuse of a step). Secret encrypted with `lib/crypto`. 10 backup codes (10 characters, shown once, stored as keyed hashes). Login with 2FA returns a 5-minute `challengeToken`, and the code is sent with it. **Admins:** until 2FA is on, every endpoint except 2FA setup, `/me` and logout answers `403 TWO_FACTOR_SETUP_REQUIRED` |
| L9  | New-device alert            | Device = browser + OS from the user agent (`ua-parser-js`). If no earlier session of the user had the same device label, a "new login" email is sent. The first login ever sends nothing                                                                                                                                                                                                      |
| L10 | Notifications (NTF-01)      | `notify(userId, type, data)` writes the in-app row and queues the email. A type registry gives each type a title, body, link, email template and category. **Security and money types always email**; the others follow the user's preferences                                                                                                                                                |
| L11 | Audit (ADM-08)              | `audit(ctx, action, target, before, after)` stores only the changed fields. Secret-looking keys (password, token, secret, hash, Enc) are replaced with `[redacted]`. The IP is stored as a hash                                                                                                                                                                                               |
| L12 | Suspension effects (ADM-02) | **Advertiser:** running campaigns become `paused_by_admin` (reason `account_suspended`) and go back to their old status on reactivation. **Publisher:** earnings hold set (reason `account_suspended`). Ad serving (SRV-01) also refuses suspended accounts. Sessions are revoked                                                                                                             |
| L13 | Admin notes                 | New collection `adminNotes` (userId, author, text). Notes are never edited; a mistake is fixed with a new note                                                                                                                                                                                                                                                                                |
| L14 | Shared schemas              | Request and response schemas in `packages/shared/src/schemas/{auth,account,admin,notification}.ts`. The API validates with them and the web forms use the same ones                                                                                                                                                                                                                           |
| L15 | Web data and forms          | TanStack Query for server data. `react-hook-form` + Zod resolver for forms. Server field errors (`details[].path`) are put on the matching field; other errors become toasts (`sonner`)                                                                                                                                                                                                       |
| L16 | Web components (UI-04)      | Built in the shadcn style on Radix primitives:<br>- `@tanstack/react-table` for the DataTable<br>- `react-day-picker` + `date-fns` for the date pickers<br>- `cmdk` for the combobox<br>- `recharts` for charts (brand order)<br>- `leaflet` + `react-leaflet` for the map picker, with OpenStreetMap tiles and Nominatim place search                                                        |
| L17 | Logos (UI-06)               | White and icon-only SVGs drawn from the full logo. PNG 16/32/192/512, the favicon set and the web manifest are made by `pnpm brand:export-icons` (sharp)                                                                                                                                                                                                                                      |
| L18 | Terms versions              | `TERMS_VERSION` and `PRIVACY_VERSION` constants in shared (`2026-12-01`). Signup stores the versions accepted and the time. The legal pages themselves come in SEC-03                                                                                                                                                                                                                         |

## Part B: Batches

### Batch 1: API, accounts core

AUTH-01, 02, 03, 05, 07, plus the services NTF-01 and ADM-08 need. The pieces:

1. Env:
   - `JWT_ACCESS_SECRET`, at least 32 characters
   - `AUTH_COOKIE_SECURE`, default true; false only locally on http
2. Shared schemas `auth.ts` and `account.ts`, plus terms versions.
3. `lib/tokens.ts`:
   - access JWT sign and verify
   - random token plus hash
   - the 2FA challenge token
4. `lib/rateLimit.ts`: Redis limiter helpers and the `rateLimit()` middleware.
5. Middleware:
   - `requireAuth`, `requireRole`, `requireActive`, `requireOwner` helper
   - every router declares its roles (AUTH-05)
6. `modules/auth`:
   - signup, verify email, resend
   - login, refresh, logout, logout-all
   - forgot and reset password
   - change password
7. `modules/me`:
   - get and update profile (name, phone)
   - change email, confirm email change
   - sessions list, revoke one
   - notification preferences
8. `modules/notifications` (NTF-01, NTF-02):
   - `notify()`, the type registry and preferences
   - list, unread count, mark read, mark all read
9. `modules/audit`: the `audit()` service.
10. Email templates:
    - verify email, password reset, password changed, new login
    - email change (to the new address), email changed (to the old address)
    - a generic notification
11. Tests (Supertest + in-memory Mongo):
    - every flow
    - the role matrix (advertiser ↛ publisher/admin endpoints and the other way)
    - lockout and rate limits
    - refresh rotation and reuse detection
    - CSRF header checks

### Batch 2: API, 2FA, admins, profiles, approvals

AUTH-04, AUTH-06, ACC-01..03, ADM-02, ADM-08. The pieces:

1. 2FA:
   - setup (QR code as a data URL), confirm, disable, regenerate backup codes
   - login challenge
   - admin reset
2. Admin invites (super admin):
   - invite, resend, accept invite
   - disable and enable an admin
3. Advertiser and publisher profile (get, save draft, submit); resubmit after rejection.
4. Admin users:
   - lists by role (search, filters, CSV export)
   - user detail: profile, wallet and ledger, campaigns, sites and earnings, KYC, login history, notes
   - approve, reject, suspend, reactivate
   - resend verification, reset 2FA
   - add a note
5. Audit log list with filters (admins only).
6. Notifications (ACC-03):
   - account approved, rejected, suspended and reactivated
   - 2FA turned on, turned off and reset
   - admin invite

### Batch 3: Web foundation

UI-02, UI-04, UI-05, UI-06. The pieces:

1. API client:
   - base URL, cookies, in-memory access token
   - one shared refresh at a time, also across tabs (`navigator.locks`)
   - errors in one format, shown as toasts
2. `useMe`, route guards by role and status, a home page per role.
3. The UI-04 component library (every item in the task file) and a `/dev/components` gallery.
4. Form standards: `Form` components, server errors on the right field, a warning before leaving unsaved changes, submit disabled while saving.
5. Logos, favicons, the manifest, and a page title for every route.

### Batch 4: Web pages

UI-03, AUTH screens, ACC screens, ADM-02/08 screens, NTF-02. The pieces:

1. Layouts:
   - auth layout
   - panel layout: navy sidebar, top bar with wallet or earnings, bell and profile menu, breadcrumbs, mobile drawer, footer
2. System pages: pending, rejected, suspended, 403, 404, 500.
3. Auth pages:
   - signup, verify email, login, 2FA code
   - forgot and reset password
   - accept admin invite
   - set up 2FA (forced for admins)
4. Onboarding: advertiser profile form, publisher profile form, and the pending and rejected screens with "edit and resubmit".
5. Account settings: profile, email, password, 2FA, sessions, notification preferences.
6. Admin:
   - user lists (advertisers, publishers, admins)
   - user detail with actions and notes
   - admin team (invite, disable)
   - audit log screen
7. Notification bell with unread count, a list, mark one or all as read, and a click that opens the related page.

## Part C: Done checks

- A new advertiser signs up, gets the verification email in Mailpit, verifies, fills in the profile, and waits for approval. An admin logs in with 2FA and approves them. The advertiser gets the email and in-app notification and lands on their home page.
- The same flow works for a publisher. A rejection shows the reason, and resubmitting works.
- An advertiser token gets 403 on publisher and admin endpoints, and the other way round (tests).
- Five wrong passwords lock the account. A stolen, rotated refresh token logs out every device in its family.
- CI is green on `main`.

---

## Changes found while building (2026-12-07/08)

| Planned                                     | Actual                                                                                                             | Why                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `requireAuth` loads the user                | **Also checks the session row** (not revoked, not expired)                                                         | "Log out this device", logout-all and suspension end an access token at once instead of after up to 15 minutes                                                            |
| Email preferences as a map                  | **`emailOptOuts` list** on the user                                                                                | Notification types have dots (`security.new_login`), which Mongoose map keys cannot contain                                                                               |
| `@tanstack/react-table` for the DataTable   | **Own server-side table** (columns, sort, paging, row actions)                                                     | react-table v9 has a new API; our tables are fully server-side and need none of its client features                                                                       |
| Wrong current password → 401                | **400 with a field error**                                                                                         | A 401 would make the web app try to refresh the session                                                                                                                   |
| Signup with a used email → "already exists" | **Same 202 answer; the owner gets an "account exists" email**                                                      | The signup form must not reveal which emails have accounts                                                                                                                |
| —                                           | **`GET /me/summary`** (wallet or earnings for the top bar)                                                         | UI-03's top bar needs it before the WAL and PAY modules exist                                                                                                             |
| Uploads open locally only (`TODO(AUTH-05)`) | **Mounted everywhere with login, a role per purpose, and an owner check** (owner of each upload key kept in Redis) | AUTH-05 now exists; only the user who asked for an upload can confirm it, and modules can check `wasUploadedBy` before saving a key                                       |
| `useOutletContext` for the current user     | **`useCurrentUser()` reads the cached `/me` query**                                                                | Layouts in between do not have to forward the context                                                                                                                     |
| One bundle                                  | **Pages load on demand** (route `lazy`)                                                                            | The first download stays small; the main chunk is mostly React, Sentry and Radix                                                                                          |
| Fast-refresh lint rule everywhere           | **Off for shared UI folders**                                                                                      | shadcn-style modules export hooks next to components on purpose                                                                                                           |
| Legal pages (SEC-03)                        | **Placeholders at `/legal/terms` and `/legal/privacy`** showing the version signup records                         | The signup checkbox links to them; SEC-03 adds the reviewed texts                                                                                                         |
| Place search                                | **OpenStreetMap Nominatim** from the browser (debounced, India only), tiles from tile.openstreetmap.org            | No key needed. For production traffic, move tiles and search to a paid or self-hosted provider (OSM usage policy); the map is only used by advertisers creating campaigns |

## Verified on the local stack (2026-12-08)

- Signup → verification email in Mailpit → verify → profile → submit → admin logs in, sets up 2FA, logs in with a code, approves → approval email in Mailpit → advertiser active, with in-app notifications and the full audit trail (`user.signup`, `user.verify_email`, `profile.create`, `user.submit`, `user.approve`).
- Screenshots in a real browser: login, signup, admin dashboard, advertiser list, user detail, audit log, advertiser home with the bell open, security settings, pending page on a phone.
