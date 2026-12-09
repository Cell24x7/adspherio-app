# Plan 08: App changes for the public website (adspherio.com)

The public website is a separate project (`../adspherio-website`, Next.js static export on
Cloudflare Pages). It needs a few small changes in the app. Source: website plan
`docs/01-public-website-plan.md` A2, C2–C5, Part G, and build prompt 8.

Number 07 is used by the ads go-live plan (M6, in progress), so this plan is 08.

## 1. Signup role and marketing attribution (C3)

| Where  | Change                                                                                                                                                                                                           |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared | `signupAttributionSchema`: optional `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `ref` (trimmed, ≤ 200) and `landing` (≤ 500); strict. Optional `attribution` on `signupRequestSchema` |
| API    | `users.signupAttribution` (optional sub-document), saved at signup when at least one value is given. Admin user detail returns it                                                                                |
| Web    | `lib/attribution.ts`: on the first app page with any of the keys, keep them in `sessionStorage` (first touch wins, values cut to the limits). Signup sends them as `attribution`                                 |
| Web    | `/signup?role=advertiser\|publisher` preselects the role; other values are ignored                                                                                                                               |
| Web    | Admin user detail: "Signed up from" field                                                                                                                                                                        |

## 2. Contact endpoint (C2)

- `POST /api/v1/public/contact`, no login. Accepts JSON, and `application/x-www-form-urlencoded`
  for the website's no-JavaScript form (`cf-turnstile-response` and `consent=on` mapped to
  `turnstileToken` and `consent: true`).
- **Order of checks:**
  1. Rate limit `contactPerIp`: 5 per IP per hour.
  2. Honeypot `website` filled: same success answer, nothing stored or sent.
  3. Validation (shared `contactMessageRequestSchema`).
  4. Turnstile, when `TURNSTILE_SECRET_KEY` is set: POST to Cloudflare siteverify with the IP;
     a failure gives 400. Not set: the check is skipped (local, test).
- **Store:** collection `contactMessages` with name, email, phone, role, topic, message, ipHash,
  userAgent, status `new`/`handled`, handledAt/handledBy, and timestamps. Kept (no TTL); an admin
  can delete one.
- **Email:** template `contact_message` to `SUPPORT_EMAIL` through the email queue, with
  `replyTo` set to the sender. This adds an optional `replyTo` to `sendEmail` and the email job.
- **Reply:**
  - JSON → `201 { success: true }`
  - form post → `303` to `${PUBLIC_SITE_URL}/contact/thanks`
  - errors in the usual format
- **Admin:**
  - `GET /api/v1/admin/contact-messages?status=` (paginated, newest first)
  - `POST /:id/handled`
  - `DELETE /:id`
  - Every action is audit-logged. Web page `/admin/messages` "Messages" in the admin menu.

## 3. sellers.json (C4)

- `GET /api/v1/public/sellers.json` returns the raw IAB document (no `{ success, data }` wrapper),
  because the website's Pages Function passes it on as-is:
  - `version` "1.0"
  - `contact_email`: SUPPORT_EMAIL
  - `contact_address`: only when the company address is set
  - `sellers`
- **One seller per publisher** who has an active account, a `sellerId`, and at least one approved
  site:
  - `seller_type`: PUBLISHER
  - `domain`: the first approved site, by approval time
  - businesses: `name` is the display name
  - individuals: `is_confidential: 1`, with no name
- Sorted by `seller_id`. Kept in memory for 10 minutes; `Cache-Control: public, max-age=600`;
  `Access-Control-Allow-Origin: *`.

## 4. CORS, links, env, docs (C5)

- **CORS** is chosen per path:
  - `/api/v1/public/sellers.json`: `*`, without credentials
  - `/api/v1/public/contact`: `PUBLIC_SITE_URL`, plus `http://localhost:3000` and `:4700` locally, without credentials
  - everything else is unchanged
- **Env:**
  - API: `PUBLIC_SITE_URL` (default `https://adspherio.com`) and `TURNSTILE_SECRET_KEY` (optional)
  - Web: `VITE_PUBLIC_SITE_URL` (default `https://adspherio.com`)
- **Links:**
  - The app's `/legal/*` pages say "The current version is on adspherio.com" and link to `/legal/terms`, `/legal/privacy` and `/legal/ad-content-policy`.
  - The signup consent links point to the website.
  - The auth pages' logo links to the website.
  - The footer links to Terms and Privacy on the website.
- **Ad tag and house ads:** the info icon should go to `/about-ads` and the house-ad link to `/advertisers`. They do not exist yet (M6), so this is added to the M6 plan (07) as a to-do.
- **Docs:**
  - `.env.example` files
  - deploy runbook
  - a README section "Public website"

## 5. Tests

- **API:**
  - attribution stored
  - oversize or unknown attribution keys refused
  - contact:
    - JSON 201 and stored
    - honeypot
    - rate limit (6th → 429)
    - Turnstile on (pass and fail, fake fetch) and off
    - form post 303
    - email queued with `replyTo`
    - admin only
    - handled and delete with audit
  - sellers.json:
    - approved publishers only
    - suspended publishers removed
    - confidential individuals
    - valid JSON, sorted, headers
  - CORS headers
- **Web:**
  - role preselect (and ignored bad value)
  - attribution kept first-touch and sent with signup

## Changes found while building

| #   | Change                                                                                                      | Why                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | The email template is named `contact_message`, not `contact-message`                                        | Every template name in `emails/registry.ts` uses snake_case                                          |
| 2   | `sendEmail` and the email job gained an optional `replyTo` (kept only in the Redis job, like the props)     | The support inbox must be able to answer the sender with "Reply"; there was no Reply-To before       |
| 3   | Admins can also delete a message (`DELETE /admin/contact-messages/:id`, audit-logged)                       | The prompt says "admin can delete"; messages are otherwise kept forever                              |
| 4   | Turnstile fails closed: if Cloudflare cannot be reached while a secret is set, the message is refused (400) | A bot cannot get past the check by timing it out; people can send again or email support             |
| 5   | Honeypot is checked before validation; the rate limit is counted before both                                | Bots often send junk in every field; they still get a "success" answer and use up their limit        |
| 6   | CORS for the contact form allows `localhost:4700` too when `APP_ENV=local`                                  | The website's `pnpm start` serves the built site on 4700 (3000 is taken on the owner's machine)      |
| 7   | CORS is chosen per request path, in the one `cors()` call in `app.ts`                                       | A second `cors()` on the route would never see the preflight: the global one answers `OPTIONS` first |
| 8   | `contact_address` in sellers.json starts with the company's legal name                                      | IAB asks for the business address of the advertising system; the name makes it complete              |
| 9   | Individuals stay confidential but keep their `domain`                                                       | Buyers need the domain to match ads.txt; the site is public anyway, the person's name is not         |
| 10  | The app's legal pages no longer show "the full text is being prepared"                                      | The full drafts are now on adspherio.com, which the page links to                                    |
| 11  | The footer links to adspherio.com, Terms and Privacy                                                        | Website plan C5: "the app's legal pages and footer link to adspherio.com/legal/*"                    |
| 12  | Web: new `VITE_PUBLIC_SITE_URL` (default `https://adspherio.com`) and `lib/publicSite.ts`                   | One place for the website's address, so staging can point at a preview site                          |
| 13  | Ad tag info icon and house-ad links are not changed here                                                    | They do not exist yet; added as a to-do in the M6 plan (07)                                          |
