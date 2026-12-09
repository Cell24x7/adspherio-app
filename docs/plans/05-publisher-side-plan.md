# Plan 05: Publisher side (milestone M4)

**Covers:** from [phase-1-tasks.md](../phase-1-tasks.md):

- PUB-01 to PUB-05
- ADM-03, ADM-06
- the in-panel install guide (TAG-08), which PUB-04 links to

FND-07 (uploads) was finished earlier.

**Result:**

1. A publisher adds a website and proves they own it (meta tag, HTML file or DNS TXT).
2. The site goes to the admin queue, and an admin approves, rejects or blocks it.
3. The publisher creates ad units and copies the tag code.
4. The publisher controls which ad categories and advertiser domains may appear on their site.
5. Admins manage all sites and the category list.

**Written:** 2026-12-08. The tag script itself (TAG-01) and ad serving come in M6. The code snippet, test link and tag health shown now work once the tag is live.

---

## Part A: Decisions

| #   | Decision                   | This plan uses                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Domain                     | The shared `domainSchema` normalises the domain (no scheme, path, port or leading `www.`). It is unique per publisher. The same domain under two publishers is allowed, but admins see a "also added by another publisher" warning                                                                                                                                                                                                           |
| P2  | Status flow                | `pending_verification` → (ownership proved) `verified` → straight to `pending_approval` (admin queue) → `approved` / `rejected`. `blocked` from any status. **Rejected:** the publisher fixes the site and asks for a new review (back to `pending_approval` if still verified). **Unblock** returns the site to `approved`                                                                                                                  |
| P3  | Proof of ownership         | A token per site (random, 22 characters). Three ways:<br>- `<meta name="adspherio-site-verification" content="TOKEN">` in the home page `<head>`<br>- a file `https://DOMAIN/adspherio-TOKEN.html` that contains the token<br>- a DNS TXT record `adspherio-site-verification=TOKEN` on the domain<br>Each try checks `https://` first, then `http://`, for both the bare domain and `www.`                                                  |
| P4  | SSRF protection            | `safeFetch()`, which:<br>- allows only http/https on ports 80 and 443<br>- resolves DNS itself and **refuses private, loopback, link-local, CGNAT, multicast and reserved IPv4/IPv6 addresses**<br>- connects to the IP it checked (so DNS rebinding cannot swap it)<br>- follows at most 3 redirects, checking every hop<br>- has a 10-second timeout and a 512 KB body limit<br>- sends no cookies or credentials, with a clear User-Agent |
| P5  | Weekly re-check            | A job every Monday 03:00 IST re-checks verified, pending and approved sites with the method that worked. A failure sets `failingSince` and notifies the publisher once (`publishing.verification_lost`). A later pass clears it. Sites are not auto-rejected: admins see the state                                                                                                                                                           |
| P6  | ads.txt                    | The line is `adspherio.com, <sellerId>, DIRECT`. Each publisher has a random `sellerId` (12 characters). The ad system domain comes from `ADS_TXT_DOMAIN`. Checked on verification, by the weekly job and with a "Check now" button. States: `found`, `missing` or `error`. A missing line is a warning only, never a block                                                                                                                  |
| P7  | Ad units                   | Allowed on sites that are pending approval or approved (code can be installed before approval; nothing is served until the site is approved).<br>- Banner: one standard size, or several (responsive)<br>- Video: no sizes; the player fills the slot<br>- No-fill behaviour: collapse, fallback HTML (max 10 KB, sandboxed by the tag) or blank<br>- Active, paused or archived                                                             |
| P8  | Tag code                   | `<script async src="AD_TAG_URL" data-site="SITE_PUBLIC_ID"></script>` once per page, plus `<div class="adspherio-unit" data-unit="UNIT_PUBLIC_ID"></div>` per unit. `AD_TAG_URL` comes from the env (default `https://cdn.adspherio.com/tag.js`). Test link: `https://DOMAIN/?adspherio_test=1` (test ads arrive with TAG-07)                                                                                                                |
| P9  | Tag health                 | `lastImpressionAt` on the site and each unit, updated by tracking (TRK). The UI shows "tag not detected yet" when it is empty, and "no impressions in 48 hours" when it is older                                                                                                                                                                                                                                                             |
| P10 | Category controls (PUB-05) | `categoryRules.blocked` (normal categories the publisher blocks) and `categoryRules.allowedSensitive` (sensitive categories the publisher allows). **Sensitive = blocked unless allowed.** Up to 500 blocked advertiser domains, normalised. The ad server reads these in SRV-01                                                                                                                                                             |
| P11 | Categories (ADM-06)        | Admins add (slug made from the name), edit the name, sensitive flag and order, and turn categories on or off. A category used by any site, ad, campaign or advertiser profile cannot be deleted (409: turn it off instead). A public `GET /categories` lists active ones for the forms                                                                                                                                                       |
| P12 | Notifications              | Publisher:<br>- site approved, rejected (reason) and blocked<br>- verification lost<br>Admins: a site waiting for approval                                                                                                                                                                                                                                                                                                                   |

## Part B: Steps

**Batch 1: API**

1. Env:
   - `AD_TAG_URL`
   - `ADS_TXT_DOMAIN`
2. Shared `site.ts` schemas: site request and response, verification, ad unit, category rules, admin site actions and categories.
3. `lib/safeFetch.ts` (P4), with an injectable DNS resolver so tests can use a local server.
4. `modules/sites`:
   - service: create, list, get, update; verify now; ads.txt check; request review; category rules
   - ad units: create, update, pause, archive, snippet
   - admin: queue and list, detail, approve, reject, block, unblock, change category
   - weekly job
5. `modules/categories`: public list and admin CRUD.
6. Publisher `sellerId` (added to existing profiles by a migration).
7. Tests:
   - SSRF: blocked IP ranges, redirects re-checked, size and time limits
   - verification by meta tag, HTML file and DNS (fake fetch and resolver)
   - the status flow, admin actions and notifications
   - units and snippets
   - category rules
   - category delete protection
   - ownership: other publishers get 404

**Batch 2: Web**

1. Publisher:
   - Sites list
   - Add site
   - Site page, with tabs for overview and verification, ad units, brand safety and ads.txt
   - Ad unit dialog, with code snippets and copy buttons
   - Install guide page (HTML, WordPress, single-page apps, CSP, common problems)
2. Admin:
   - Sites (queue and all sites)
   - Site detail with actions
   - Categories page
3. Navigation and home "next steps" links.

## Part C: Done checks

- Locally:
  - a publisher adds a site
  - meta-tag verification is checked against a page the test server serves
  - an admin approves the site
  - the publisher creates a 300×250 unit and copies the code
- SSRF: requests to 127.0.0.1, 10.x, 169.254.169.254, `::1` and a redirect to them are refused (tests).
- CI on `main` (if GitHub Actions runs again).

## Changes found while building (2026-12-08)

| Planned                                      | Actual                                                                                                                         | Why                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Block private ranges with Node's `BlockList` | **IPv4-mapped IPv6 (`::ffff:…`, dotted and hex) is unpacked and checked as IPv4**; the `::ffff:0:0/96` rule is not in the list | Node's `BlockList` matches every IPv4 address against `::ffff:0:0/96`, so 8.8.8.8 counted as private (found by a test)                 |
| Local check against a test server            | **`SITE_CHECK_DEV_ORIGIN`** (only with `APP_ENV=local`): website checks fetch the same path from that origin                   | `safeFetch` rightly refuses 127.0.0.1 and other ports, so a local E2E run had no way to answer. The env check refuses it anywhere else |
| Unit format chosen at creation               | **The format cannot change later** (400 on update)                                                                             | Code already on publishers' pages expects the same format; a new unit is cleaner                                                       |
| Seller IDs from the migration                | **Also set by the demo seed and on profile creation**                                                                          | Seeded and new publishers need a `sellerId` for their ads.txt line                                                                     |
| —                                            | Admin home shows "Websites waiting for approval"; the publisher home "next steps" follow the real site state                   | Quick way into the new queue and pages                                                                                                 |
| —                                            | Status history shows the verification method on the "verified" entry                                                           | Admins see how ownership was proved                                                                                                    |
