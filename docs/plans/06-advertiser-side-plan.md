# Plan 06: Advertiser side (milestone M5)

**Covers:** from [phase-1-tasks.md](../phase-1-tasks.md):

- CRE-01 to CRE-03 (banner ads, video ads, ads inside a campaign)
- GEO-01 to GEO-03 (location data, IP lookup, location targeting screen)
- TGT-01 to TGT-04 (device and OS, language, days and hours, frequency cap)
- CMP-01, CMP-02, CMP-04, CMP-06, CMP-07 (statuses, wizard, changes, jobs, site directory)
- REV-01 to REV-03 (ad review queue, ad content policy, brand safety rules)
- ADM-04 (admin oversight of campaigns and ads)

**Result:**

1. An advertiser creates a full campaign in the wizard. Every step is saved as a draft and can be resumed.
2. The advertiser uploads banner ads (one image per size) and video ads. A background job checks each video and makes its poster.
3. Targeting covers location (country, state, city, pincode, radius, with excludes), device and OS, language, days and hours, and a frequency cap.
4. An admin reviews ads in a queue with real previews, and approves or rejects them with a reason. A campaign goes live by itself once an ad is approved.
5. The advertiser can pause, resume, stop, edit and duplicate a campaign. Admins can pause or stop any campaign or ad.

**Written:** 2026-12-08.

**Comes later:** real ad serving is M6. In M5 the targeting, frequency cap and brand safety rules are built as tested functions; the ad server (SRV-01) calls them in M6. Campaign KPIs and charts (CMP-03) and estimated reach (CMP-05) come in M7, so for now the list and detail pages show the setup without numbers, and the review step says "Estimate available once there is traffic data".

---

## Part A: Decisions

| #   | Decision                              | This plan uses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Campaign statuses (CMP-01)            | One table in `campaign.status.ts` lists every allowed change. Any other change returns 409. Each change adds `{status, at, by, reason}` to the history.<br>- `draft` → `pending_review` (submit)<br>- `pending_review` → `scheduled` or `active` (first ad approved, depending on the start time) or `rejected` (all ads rejected)<br>- `rejected` → `pending_review` (ads fixed and sent again)<br>- `scheduled` → `active` (start time)<br>- `active` → `paused`, `paused_insufficient_funds` (M6), `daily_budget_reached` (M6), `completed`<br>- `paused` and `paused_by_admin` → back to `scheduled`, `active` or `completed`, decided by the dates (resume)<br>- `daily_budget_reached` → `active` (00:00 IST reset)<br>- Every status except `completed` → `stopped` (advertiser) and `paused_by_admin` (admin)<br>- `completed` and `stopped` are final; the advertiser duplicates the campaign to run it again |
| A2  | Review is per ad                      | Admins review **ads**, not campaigns. The campaign follows its ads: it starts when the first ad is approved and becomes `rejected` only if every ad was rejected. Placement, targeting, budget, bid and date changes never need review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| A3  | Drafts (CMP-02)                       | `POST /campaigns` creates a draft from step 1. `PATCH /campaigns/:id` saves one step and checks only that step; `wizardStep` remembers where the advertiser stopped. `POST /campaigns/:id/submit` checks everything:<br>- at least one ad<br>- each video processed<br>- the policy accepted on each ad<br>- bid at least the floor<br>- budgets within the settings limits<br>Budget, bid and schedule become optional in the model while the campaign is a draft. Drafts can be deleted, together with their ads                                                                                                                                                                                                                                                                                                                                                                                                     |
| A4  | Fixed after submit                    | Format and pricing model cannot change after submit (a duplicate is the way to change them).<br>Can change at any time:<br>- bid (at least the floor)<br>- budgets: total at least the amount already spent; daily not above total<br>- end date: later than now and later than the start<br>- placement and targeting<br>The start date can change only before the campaign starts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A5  | Banner ads (CRE-01)                   | One image for each chosen standard size. The server reads the stored file and checks:<br>- the **exact width and height** (with `image-size`, MIT licence)<br>- the type<br>- the size limit from settings (`bannerMaxBytes`, 150 KB by default)<br>Every file key must have been uploaded by the same advertiser (`wasUploadedBy`). The landing URL must be `https://`. **Add UTM tags** (on by default) adds `utm_source=adspherio`, `utm_medium=<format>` and `utm_campaign=<campaign id>`, but never replaces tags that are already there. Alt text is required for banners                                                                                                                                                                                                                                                                                                                                        |
| A6  | Video ads (CRE-02)                    | The video goes straight to storage with a progress bar (presigned PUT, already built). A new `media` queue runs job `media.processVideo`, which:<br>- downloads the file<br>- runs **ffprobe**: codec H.264, VP8 or VP9; length 5 s up to the settings limit (60 s); ratio 16:9, 9:16 or 1:1<br>- makes a **JPEG poster** at 1 s<br>- makes a **720p H.264 MP4** when the video is larger than 720p or is not H.264<br>`processing` moves `pending` → `ready` or `failed` (with the reason shown). An ad cannot be submitted until its video is `ready`.<br>Also: skippable (skip after N seconds from settings) or not; call-to-action text; optional companion banner (same checks as A5). ffmpeg path comes from `FFMPEG_PATH` and `FFPROBE_PATH` (default: on the PATH)                                                                                                                                            |
| A7  | Ad statuses (CRE-03)                  | `draft` → `pending_review` → `approved` or `rejected` (reason shown). `approved` ↔ `paused`. `archived` means removed and is final.<br>**Edits to an approved ad** (images, video or landing URL) go into `pendingChange`. The approved version keeps running. When the review is approved, the change is applied; when it is rejected, the change is dropped and the reason is shown.<br>Alt text, name and CTA text are applied at once.<br>An admin hold (`adminHold`: reason, by, at) pauses or archives an ad, and the advertiser cannot undo it                                                                                                                                                                                                                                                                                                                                                                  |
| A8  | Ad review (REV-01)                    | The queue holds ads in `pending_review` and ads with a `pendingChange`, oldest first, with how long each has waited. The detail page shows:<br>- every banner at its real size<br>- the video in a player with its poster<br>- the advertiser<br>- the category, which the admin can correct<br>Actions:<br>- **Link check:** uses `safeFetch` (https only, up to 3 redirects) and shows the status code and final URL<br>- approve<br>- reject with a reason code and an optional note<br>- **bulk approve** (up to 50)<br>The advertiser gets an email and every action goes to the audit log. Google Safe Browsing is **not used**: its free API is for non-commercial use only. The paid Web Risk API can be added later if wanted                                                                                                                                                                                 |
| A9  | Ad content policy (REV-02)            | A public page `/legal/ad-policy` lists:<br>- **Prohibited:** illegal products, adult content, weapons, drugs, hate, scams, fake claims<br>- **Restricted:** alcohol, gambling, dating, crypto, political, health<br>A required checkbox on every ad links to the page. The ad stores `policyAcceptedAt` and the policy version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A10 | Brand safety (REV-03)                 | The campaign adds `placement.excludedCategorySlugs` (site categories to skip). One pure function `brandSafetyAllows(site, campaign, ad)` combines three rules:<br>- the publisher's blocked categories and blocked advertiser domains (PUB-05)<br>- the advertiser's excluded site categories<br>- a sensitive ad category runs only on sites that allow it<br>Unit tests in M5; SRV-01 calls it in M6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| A11 | Placement and site directory (CMP-07) | Placement is all sites, chosen site categories, or chosen sites, plus excluded categories. `GET /directory/sites` (advertisers only) lists approved sites whose publisher is active: name, domain, category, language, and "approximate daily impressions" (`—` until M7 stats). Search, category filter and paging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A12 | Location data (GEO-01)                | Source: **GeoNames** (CC BY 4.0; attribution in the targeting screen and the docs). The script `pnpm --filter @adspherio/api geo:import` downloads, or reads with `--dir`:<br>- `admin1CodesASCII.txt` → states of every country. Indian states are matched by name, with aliases, to the existing `INDIAN_STATES` codes<br>- `cities15000` (whole world) and Indian places with 1,000 or more people from `cities1000` → cities. City `code` = `gn-<geonameid>`, which stays the same across imports<br>- the postal-code file `IN.zip` → about 19,000 pincodes, each with its centre (average of its offices), state, district and nearest city<br>Upserts, so it can run again. It is not part of tests or `db:reset`; tests use small sample files. The demo seed switches to `gn-` city codes                                                                                                                     |
| A13 | Location search (GEO-01)              | Typeahead endpoints, signed-in users only, rate limited:<br>- `GET /geo/countries`<br>- `GET /geo/states?country=`<br>- `GET /geo/cities?q=&state=`<br>- `GET /geo/pincodes?q=`<br>`POST /geo/pincodes/check` takes up to 1,000 pincodes and returns the valid and invalid ones. The radius map's place search uses our own cities and pincodes (no outside geocoder)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| A14 | IP to location (GEO-02)               | `lib/geoip.ts` uses the `maxmind` package (MIT) and the GeoLite2 City file at `GEOIP_DB_PATH`. It returns country, state, city code, pincode, latitude, longitude and accuracy radius, for IPv4 and IPv6.<br>- MaxMind's ISO state codes are mapped to ours (for example `UT` → `UK`, `CT` → `CG`, `OR` → `OD`)<br>- the city is matched by name within the state<br>- an in-memory cache holds 50,000 recent IPs<br>- the real client IP is taken through the existing trust-proxy setting<br>`geo:download-ip` and a weekly job (Wednesdays) refresh the file when `MAXMIND_LICENSE_KEY` is set. Without the file, every lookup returns "unknown", which is safe. Tests use a fake reader. Attribution text as the GeoLite2 licence requires                                                                                                                                                                         |
| A15 | Location targeting (GEO-03)           | Include and exclude lists at every level: country, state, city, pincode, and radius (1–50 km, one or more pins). Selections show as chips with a summary.<br>The server refuses a contradiction: an exclude that covers an include, for example "Include Pune, exclude Maharashtra" or "include India, exclude India". It checks this with the hierarchy country > state > city > pincode; radius rules are not checked.<br>The screen notes that IP-based pincode and radius targeting is approximate (usually city level)                                                                                                                                                                                                                                                                                                                                                                                            |
| A16 | Device, OS, language (TGT-01, TGT-02) | `parseDevice(userAgent, clientHints)` → device (mobile, tablet, desktop) and OS (Android, iOS, Windows, Mac, other). **`ua-parser-js` moves from 2.x to 1.x**, because 2.x is AGPL-3.0, which is risky for a closed ad server, while 1.x is MIT. It is also used today in `requestContext`. `parseLanguages(tagLanguage, acceptLanguage)` returns the visitor's language codes, checked against `TARGETING_LANGUAGES`. An empty choice means all                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A17 | Days and hours (TGT-03)               | A 7 × 24 grid in IST, with presets: all day, weekdays, weekends, 9 AM to 6 PM, 6 PM to 10 PM. It is stored as `dayParts`, one range per day. `isInDayParts(dayParts, now)` lives in shared, so the web summary and the server agree. An empty grid means always                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A18 | Frequency cap (TGT-04)                | N impressions per person per day (24 h) or per week (168 h), per campaign. The person is the first-party ID sent by the tag or, without one, `sha256(ip + userAgent)`. Redis counters `fc:<campaignId>:<personHash>` expire on their own after the period. The `frequencyCap` module has `allowed()` and `record()`; SRV and TRK call them in M6. The screen notes that the ID is approximate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A19 | Scheduled jobs (CMP-06)               | `campaigns.tick` runs every minute: `scheduled` campaigns whose start has come become `active`, and running or paused campaigns whose end has passed become `completed`. `campaigns.dailyReset` runs at 00:00 IST and moves `daily_budget_reached` back to `active`. The "daily budget reached" and "budget finished" notifications are defined now; WAL-05 sends them in M6                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A20 | Notifications                         | Category `campaigns`, for the advertiser:<br>- ad approved; ad rejected (with the reason)<br>- ad paused or removed by an admin<br>- campaign started; campaign completed<br>- campaign paused or stopped by an admin (with the reason)<br>- daily budget reached; budget finished<br>For admins: "ads waiting for review"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A21 | Admin oversight (ADM-04)              | `/admin/campaigns` lists every campaign, filtered by advertiser, status and format. Admins can open a campaign and its ads. They can pause or stop any campaign, and pause or remove any ad, each with a reason of at least 5 characters. Only an admin can resume a `paused_by_admin` campaign. The advertiser is notified, and every action goes to the audit log                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A22 | Wallet check (CMP-02 step 6)          | Not a block. The review step warns when the balance is below the daily budget, with an "Add funds" link. Charging for spend comes in M6 (WAL-05)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A23 | ffmpeg                                | Needed by the video job:<br>- Docker API image: `ffmpeg` added to the runner stage<br>- CI: `apt-get install ffmpeg` before the API tests<br>- locally: `brew install ffmpeg`<br>Tests make a tiny video with ffmpeg; a fake runner covers the error paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Part B: Steps

**Batch 1: API, ads and campaigns**

1. Shared:
   - `campaign.ts` schemas: one per wizard step, the full submit check, edits, and admin actions
   - `ad.ts` schemas: banner, video, pendingChange, review actions
   - `isInDayParts`, `dayPartsFromGrid` and `gridFromDayParts`
   - `utm.ts`
   - the ad policy version in `legal.ts`
2. Models:
   - campaign: draft-optional fields, `wizardStep`, `placement.excludedCategorySlugs`
   - ad: `pendingChange`, `adminHold`, `policyVersion`
   - migration for the queue index
3. `campaign.status.ts` (A1), with a test that tries every pair of statuses.
4. `modules/campaigns`: create, step saves, submit, list and detail, pause, resume, stop, edits (A4), duplicate, delete draft.
5. `modules/ads`: create and edit banner and video ads (A5, A7), the `image-size` check, upload owner checks, UTM, pause, archive, resubmit.
6. Video processing:
   - `media` queue and `media.processVideo` processor (A6)
   - `lib/ffmpeg.ts` with an injectable runner
   - `FFMPEG_PATH` and `FFPROBE_PATH` in env
7. Ad review (A8):
   - admin queue
   - detail
   - link check
   - approve, reject, bulk approve
   - category correction
   - the campaign follows its ads (A2)
8. ADM-04 admin campaign and ad actions.
9. CMP-06 jobs, and the notifications and emails (A20).
10. `GET /directory/sites` (CMP-07).
11. Tests:
    - status table
    - wizard drafts and submit checks
    - budget and date edits
    - duplicate
    - banner size, type and owner checks
    - video job: real ffmpeg on a 6-second test video, and a fake runner for the errors
    - pendingChange flow
    - review and bulk approve
    - admin holds
    - jobs at start and end times and the IST reset
    - directory
    - access: other advertisers get 404, publishers get 403

**Batch 2: API, location and targeting**

1. `geo:import` script (A12), with small sample files for tests.
2. Geo search and pincode check endpoints (A13).
3. `lib/geoip.ts`, `geo:download-ip` and the weekly job (A14).
4. Contradiction check for geo rules (A15), used by the step 5 save and by submit.
5. `modules/targeting`:
   - `parseDevice` (ua-parser-js 1.x; `requestContext` changed to match)
   - `parseLanguages`
   - `frequencyCap`
   - `brandSafetyAllows` (A10)
6. Demo seed: `gn-` city codes, excluded categories, and ads with policy acceptance.
7. Tests:
   - import upsert and state-name aliases
   - search
   - pincode check
   - geoip mapping with a fake reader
   - contradictions
   - device parsing on real user-agent strings, and languages
   - dayParts in IST across midnight
   - frequency cap with Redis
   - brand-safety matrix

**Batch 3: Web**

1. Advertiser:
   - campaigns list (status, budget, dates, format; search, filters)
   - campaign detail (setup summary, ads with review status, history; pause, resume, stop, edit, duplicate)
2. **Create campaign wizard** with the existing `Stepper`, saving on every step:
   - Basics: name, format, pricing, bid with the floor and a suggested bid
   - Ads: banner uploads per size with real-size preview; video upload with progress and processing state; landing URL, UTM, alt text, CTA, skippable, companion banner, category, policy checkbox
   - Budget and schedule: total and daily, start and end in IST, pacing
   - Placement: all, categories or sites (from the directory), excluded categories
   - Targeting:
     - location: include and exclude, typeahead, pasting pincodes, and a map with radius pins
     - device and OS
     - languages
     - the 7 × 24 grid with presets
     - frequency cap
   - Review: full summary, the estimate note, the wallet warning, submit
3. Edit dialogs for budget and dates, placement and targeting, and ads (with the re-review warning).
4. Admin:
   - ad review queue, ad detail with previews and actions, bulk approve
   - all campaigns, campaign detail with pause and stop
5. Public ad policy page; navigation; advertiser home "next steps"; admin home card "Ads waiting for review".

## Part C: Done checks

- `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass; `prettier --check` is clean.
- Locally, end to end:
  - an advertiser builds a banner campaign (300×250 and 728×90) and a video campaign
  - leaves the wizard halfway and resumes it
  - submits
  - the video becomes ready with a poster
  - an admin rejects one ad (email in Mailpit) and approves the other
  - the campaign moves to `active` (or `scheduled` with a future start)
  - the advertiser edits an approved ad's landing URL; the ad appears in the queue while the old version stays approved
  - an admin pauses the campaign with a reason and the advertiser is notified
- `geo:import` loads GeoNames India data locally; Pune, Maharashtra and the pincode 411001 are found by search.
- A wrong banner size (for example 300×251) and someone else's upload key are refused (tests).
- Screenshots of the wizard steps (desktop and mobile), the review queue and the admin campaign page.
- CI on `main` is green.

## Part D: Notes for the user

- **ffmpeg:** I will install it locally with `brew install ffmpeg` for video tests (A23).
- **MaxMind:** needs a free GeoLite2 account and licence key. IP lookup is built and tested without it, and returns "unknown" until `MAXMIND_LICENSE_KEY` is added to `apps/api/.env` (with 5B or whenever you like). Nothing in M5 is blocked by it.
- **ua-parser-js:** moves to the MIT version 1.x because 2.x is AGPL (A16).

## Changes found while building (2026-12-08)

| Planned                                          | Actual                                                                         | Why                                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Indian states matched by name with aliases (A12) | **Fixed map from the GeoNames admin1 code to our code** (`GEONAMES_IN_ADMIN1`) | The GeoNames postal file carries the same admin1 code, so a code map is exact and needs no name guessing       |
| Pincode centre = average of its offices          | Same, but **points outside India's bounding box are ignored**                  | A few GeoNames postal rows have latitude and longitude swapped (found by the first local import)               |
| City `code` `IN-MH-pune` in the demo seed        | **`gn-<geonameid>`** everywhere; state rules store `IN-MH`                     | One code scheme for imported and seeded cities; state codes are only unique within a country                   |
| Day parts under `schedule`                       | **`targeting.dayParts`**                                                       | Days and hours are targeting, edited in step 5 with the other rules                                            |
| Category changes of an approved ad               | **Go into `pendingChange` too**                                                | The category decides brand safety on publisher sites, so it needs review like the creative                     |
| —                                                | `GET /advertiser/campaigns/limits`                                             | The wizard shows floors, minimum budgets and file limits before the API checks them                            |
| —                                                | `MAXMIND_ACCOUNT_ID` (optional)                                                | MaxMind's newer download URL uses the account id with basic auth; without it the older licence-key URL is used |
| Map place search via OpenStreetMap Nominatim     | **The radius map searches our own cities and pincodes** (`searchPlaces` prop)  | Plan A13: no outside geocoder for campaign targeting; other uses keep Nominatim                                |
| —                                                | Small ZIP and tar.gz readers in `lib/archive.ts`                               | GeoNames and MaxMind files are archives; no new package needed for two simple formats                          |
