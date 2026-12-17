# Adspherio: Phase 2 (Growth) Task Breakdown

**Source:** `Adspherio Product Overview.pdf`, page 5 roadmap. **Phase 2: Growth** is "Mobile app SDK,
Instagram/Facebook/Google ads, AI assistant, advanced reports, A/B testing". The file also covers
the items Phase 1 placed in Phase 2 (`docs/phase-1-tasks.md` 0.1):

- interest targeting
- conversion tracking
- native ads
- interstitial ads
- publisher mobile apps
- pre-roll and mid-roll video
- PDF reports and daily or weekly email reports

## How to use this file

Same as Phase 1:

1. Pick one task by its ID.
2. Write a detailed plan in `docs/plans/`.
3. Build it, test it and tick the boxes.

A task is finished only when its **Done when** line is true.

**Size** is a rough estimate for one developer: **S** = up to 1 day, **M** = 2–3 days, **L** = 4+ days.
**Needs** lists the tasks that must be finished first.

## Contents

0. [Scope and decisions](#0-scope-and-decisions)
1. [CNV: Conversion tracking](#1-cnv-conversion-tracking)
2. [RPX: Advanced reports](#2-rpx-advanced-reports)
3. [ABT: A/B testing](#3-abt-ab-testing)
4. [NAT: Native ads](#4-nat-native-ads)
5. [INT: Interest targeting](#5-int-interest-targeting)
6. [VST: Video before and during content (VAST)](#6-vst-video-before-and-during-content-vast)
7. [APP: Publisher mobile apps](#7-app-publisher-mobile-apps)
8. [SDK: Mobile SDKs (Android and iOS)](#8-sdk-mobile-sdks-android-and-ios)
9. [AIA: AI assistant](#9-aia-ai-assistant)
10. [SOC: Instagram, Facebook and Google ads](#10-soc-instagram-facebook-and-google-ads)
11. [WEB: Website and help updates](#11-web-website-and-help-updates)
12. [QA2: Testing, security and release](#12-qa2-testing-security-and-release)
13. [Build order (milestones)](#13-build-order-milestones)
14. [PDF coverage check](#14-pdf-coverage-check)

---

## 0. Scope and decisions

### 0.1 Decisions made by the owner (2026-12-11)

| Topic                              | Decision                                                                                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mobile SDK platforms               | **Native Android (Kotlin) and iOS (Swift).** Flutter and React Native wrappers later                                                                                                   |
| AI service                         | **Claude API** (Anthropic). The owner adds the key to `.env`; without a key the assistant runs in test mode with fixed sample answers                                                  |
| Instagram, Facebook and Google ads | **Build now against test accounts, behind a feature flag, last in Phase 2.** The owner applies for Meta App Review, business verification and a Google Ads developer token in parallel |

### 0.2 Recommended placement (change here before starting a task)

| Topic                        | Recommendation                                                                                                                                                                                                         | Reason                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Interest targeting           | **Contextual:** interests come from the site or app category and the page's topic, never from a profile of the person                                                                                                  | No personal data to collect or protect (DPDP Act); works from day one                                             |
| Conversions                  | **Report only.** Conversions are counted and shown (count, rate, cost per conversion). No CPA pricing                                                                                                                  | The PDF's pricing models are CPM, CPC and CPV. CPA billing can come later once conversion data is trusted         |
| Conversion attribution       | **Last click within 7 days.** No view-through (see CNV-03)                                                                                                                                                             | Common, easy to explain, no cross-site tracking                                                                   |
| A/B testing                  | Inside one campaign: 2 or 3 ads split evenly, one goal (CTR, view rate or conversion rate), winner chosen only at **95% confidence** with a minimum sample size, then pushed automatically if the advertiser allows it | Matches the PDF ("automatically push the best one") without picking a winner from noise                           |
| PDF reports                  | The same data as the report page, rendered server-side with pdfkit (already used for invoices)                                                                                                                         | No headless browser to run                                                                                        |
| Email reports                | Daily (08:00 IST) or weekly (Monday 08:00 IST), with a CSV/Excel attachment and a link to the PDF                                                                                                                      | Uses the existing email and export jobs                                                                           |
| Pincode breakdown            | **Added now**, labelled "approximate" for web traffic (from IP) and exact only when an app shares location                                                                                                             | Phase 1 left it out on purpose; the PDF lists it                                                                  |
| Native ads                   | Web: rendered by the ad tag in a template that copies the host page's fonts and colours. Apps: the SDK hands title, text, image and button to the app                                                                  | "Blend with the content of the page" (PDF page 4)                                                                 |
| Interstitial ads             | **Apps only**, through the SDK, with frequency limits                                                                                                                                                                  | PDF: "Full-screen ads in apps at natural breaks". Web interstitials hurt Google ranking                           |
| Pre-roll and mid-roll video  | **VAST 4.2** response from the ad server, so publishers' own players (Video.js, JW Player, Google IMA) can play Adspherio video ads                                                                                    | The standard way to put ads before or inside a publisher's video                                                  |
| App location                 | The SDK sends precise location **only** if the host app already has the person's permission **and** the publisher turns it on; it is rounded to about 1 km before it leaves the phone                                  | Exact pincode and radius targeting for apps, without collecting more than needed                                  |
| Advertising ID (GAID / IDFA) | **Not used in Phase 2.** Frequency caps in apps use a random ID the SDK makes per app install                                                                                                                          | Avoids iOS App Tracking Transparency prompts and DPDP consent flows; retargeting (Phase 3) can revisit this       |
| SDK distribution             | Android: Maven Central (`com.adspherio:sdk`). iOS: Swift Package Manager (git tag) and CocoaPods                                                                                                                       | The usual places app developers look. Publishing needs accounts the owner creates (Sonatype, CocoaPods trunk)     |
| Social ads business model    | **Adspherio-managed ad accounts** (agency model): Adspherio runs the ads in its own Meta Business and Google Ads manager accounts and charges the advertiser's wallet for spend plus a service fee set in admin        | "Use the same wallet and budget for all channels" (PDF page 4) is only possible if Adspherio pays Meta and Google |
| AI usage limits              | Per account per day (default 50 requests), switched on or off in admin, every request logged with its token count and cost                                                                                             | Keeps the bill predictable                                                                                        |
| Still later (not Phase 2)    | Admin team roles (Finance, Support, Reviewer), support tickets, referral program, multi-language panel, retargeting, programmatic buying, more payment options                                                         | Not in the Phase 2 roadmap row; retargeting and programmatic are Phase 3                                          |

### 0.3 Things only the owner can do (start early: some take weeks)

- [ ] Meta: Business Manager, business verification, an app in Meta for Developers, App Review for `ads_management` and `ads_read`
- [ ] Google: a Google Ads manager (MCC) account, an API developer token (apply for Basic access), an OAuth client in Google Cloud
- [ ] Anthropic: API key for the Claude API, with a monthly spend limit set in the console
- [ ] Sonatype Central account and a GPG key (Android SDK on Maven Central); CocoaPods trunk account (iOS)
- [ ] Google Play and Apple developer accounts, only if the sample apps should be published (not required)
- [ ] Ask the CA about GST on the service fee for Meta/Google ads (SOC-06)

---

## 1. CNV: Conversion tracking

### CNV-01 · Conversion data model and settings · S

- [x] `ConversionGoal` per advertiser: name, type (`purchase`, `signup`, `lead`, `other`), counting (`every` or `one_per_click`), default value in paise (optional), status
- [x] `Conversion` records: goal, campaign, ad, site/app, click id, value, order id (to drop duplicates), time; indexes for reports (stored as `conversion` events that copy the click's dimensions, with a unique dedupe key)
- [x] Click window (7 days) and largest value (₹10,00,000) in platform settings
- [x] Shared enums and Zod schemas

**Done when:** goals can be created, listed and archived through the API, with tests.

### CNV-02 · Click id and conversion pixel · M · Needs: CNV-01

- [x] Every billed click gets a click id (`adsp_cid`) added to the landing URL (the advertiser can turn this off per ad if their site breaks on extra query parameters)
- [x] First-party script `conv.js` (under 3 KB) stores the click id in a first-party cookie on the advertiser's own domain (no third-party cookies)
- [x] `adsp('convert', { goal, value, orderId })` call and a no-JavaScript image pixel
- [x] Server-to-server postback endpoint with a per-advertiser secret, for shops that send conversions from their backend
- [x] Checks: goal belongs to the advertiser, click id valid and inside the window, the same order id is counted once, rate limits
- [x] Clicks that the fraud filters marked invalid never get a conversion

**Done when:** a click on the demo site followed by a purchase on a demo shop page records exactly one conversion, also when the pixel fires twice.

### CNV-03 · View-through conversions · Not built (decision 2026-12-11)

Linking a conversion to an ad that was only seen (not clicked) needs either a third-party cookie
from the ad server, which Safari and Firefox block and Chrome is phasing out, or matching people by
IP address and browser, which is fingerprinting. Neither fits the privacy rules in 0.2, and the PDF
asks only for "conversions on the advertiser's website". Adspherio counts click conversions only.
Revisit with the mobile SDK (M13), where an app can report its own installs and events.

### CNV-04 · Conversion setup screens · M · Needs: CNV-02

- [x] Advertiser → Conversions: goals list, create/edit, install code with copy buttons (script, pixel, postback with secret shown once)
- [x] "Test my setup": shows the last 20 conversion hits with their result (counted, duplicate, no click, outside window)
- [x] Campaign wizard: pick the goals the campaign should report on

**Done when:** an advertiser can set up a goal and see a test conversion arrive within a minute.

### CNV-05 · Conversions in reports · M · Needs: CNV-02, RPX-01

- [x] Rollups get `conversions` and `conversionValue` (no `viewConversions`: CNV-03 is not built)
- [x] Report columns: conversions, conversion rate (per click), cost per conversion, value, ROAS (value ÷ spend)
- [x] Report summary cards (conversions, cost per conversion, value, ROAS); CSV/Excel/PDF include the new columns
- [x] Conversions card on the advertiser home dashboard
- [x] Publisher reports do not show advertisers' conversions or values (admins see them, as they see spend)

**Done when:** report totals match the conversion records exactly in tests.

---

## 2. RPX: Advanced reports

### RPX-01 · Pincode breakdown · M

- [x] Rollups keep the pincode (from IP for web, labelled "approximate"); the SDK source comes with M11
- [x] "Pincode" in the report breakdown list for advertisers and admin, top 500 with the rest grouped as "Other"
- [x] Rows with fewer than 10 impressions are grouped, so no single person can be singled out

**Done when:** the breakdown sums to the campaign totals and the approximate label shows.

### RPX-02 · Compare periods and saved views · S

- [x] "Compare to previous period" adds change columns (▲/▼ %) to the table and a dotted line to charts
- [x] Save a report view (filters, breakdown, columns) by name; list and delete saved views

**Done when:** a saved view reopens with the same filters and numbers.

### RPX-03 · PDF reports · M

- [x] "Download PDF" on every report page: logo, account, date range, filters, totals, a chart and the table (first 1,000 rows)
- [x] Built with pdfkit and returned at once (the 1,000-row cap keeps it quick), so no stored file or link is needed
- [x] Indian number format and IST dates, like the screens

**Done when:** a PDF of a 30-day report opens correctly and its totals match the screen.

### RPX-04 · Scheduled email reports · M · Needs: RPX-03

- [x] Advertiser and publisher set up schedules: a saved view, daily or weekly, format (CSV, Excel, PDF), up to 5 recipients (the account email plus team addresses, each confirmed by email first)
- [x] BullMQ repeat jobs at 08:00 IST; after 3 failed sends in a row the schedule pauses and its owner is notified
- [x] Unsubscribe link in every email; nothing is sent while the account is not active (for example suspended)

**Done when:** a daily schedule sends one email at 08:00 IST in a test with a fake clock, and no email after unsubscribe.

### RPX-05 · Video funnel and engagement report · S

- [x] Funnel chart: starts → 25% → 50% → 75% → complete, skips, mute/unmute, per ad and per site
- [x] Average watch time

**Done when:** the funnel numbers match the stored video events.

---

## 3. ABT: A/B testing

### ABT-01 · Experiment model and rules · M

- [x] `Experiment` on a campaign: 2 or 3 ad variants, goal (`ctr`, `view_rate`, `conversion_rate`), split (even), start/stop, minimum impressions per variant (default 1,000), confidence 95%, auto-apply winner yes/no, status (`running`, `paused`, `winner_found`, `no_winner`, `stopped`)
- [x] One running experiment per campaign; variants must have the same format and size
- [x] Editing a variant's creative restarts the experiment (old data kept but not compared)

**Done when:** the API creates, pauses and stops experiments with all rules tested.

### ABT-02 · Even split in the ad server · M · Needs: ABT-01

- [x] While an experiment runs, the ad server picks among its variants by a hash of the visitor id, not by eCPM, so each person keeps seeing the same variant
- [x] Budget, pacing, frequency cap and targeting work exactly as before
- [x] The served variant is stored on every event

**Done when:** across 30,000 simulated requests each variant gets its share ± 2%.

### ABT-03 · Winner detection · M · Needs: ABT-02

- [x] Hourly job: two-proportion z-test (with Bonferroni correction for 3 variants) once every variant has the minimum sample
- [x] Winner found → notify the advertiser; if auto-apply is on, pause the losing ads and keep the winner
- [x] After 30 days without a winner → `no_winner`, notify, all variants keep running normally
- [x] Results stored with the numbers used, so the advertiser can see why

**Done when:** tests with known data pick the right winner, and pick none when the difference is noise.

### ABT-04 · Experiment screens · M · Needs: ABT-03

- [x] Campaign → "A/B test": choose variants and goal, see a live table (impressions, goal events, rate, uplift, confidence) and a progress bar to the minimum sample
- [x] Plain words: "Ad B gets 23% more clicks than Ad A. We are 97% sure this is not chance."
- [x] Admin sees experiments in the campaign detail

**Done when:** an advertiser can start a test, watch it, and see the winner applied.

---

## 4. NAT: Native ads

### NAT-01 · Native creative · M

- [x] `AdFormat.Native`: headline (≤ 50 characters), body (≤ 120), brand name, image 1200×628 (and optional 1:1), logo, call-to-action label from a fixed list
- [x] Pricing models CPM and CPC; floor prices in settings
- [x] Review screen shows the native preview; brand safety and policy checks as for banners

**Done when:** an advertiser can upload a native ad and an admin can approve it.

### NAT-02 · Native ad units and rendering on websites · M · Needs: NAT-01

- [x] Publisher creates a native unit: layout (`in_feed`, `content_recommendation`, `side_card`), number of ads (1–4), optional CSS overrides (sanitised)
- [x] The tag reads the host page's font, text colour and link colour and renders the ad with a clear "Ad" / "Sponsored" label (required)
- [x] Viewability, click and fraud rules as for banners

**Done when:** a native unit on the demo site blends in, shows the label, and counts views and clicks.

---

## 5. INT: Interest targeting

### INT-01 · Interest list and page topics · M

- [x] Fixed interest list in shared code (from the PDF: sports, fashion, tech, food and more; about 25 in total), mapped from site categories
- [x] Page topic: the tag sends the page's title, meta description and keywords; the ad server maps them to interests with a keyword dictionary (English and Hindi), cached per URL for 24 hours
- [x] Publishers can set interests per site or ad unit by hand, which wins over the automatic match
- [x] No profile of the person is ever built or stored

**Done when:** a cricket article on the demo site is matched to "Sports" and a recipe page to "Food".

### INT-02 · Interest targeting in campaigns · S · Needs: INT-01

- [x] Wizard step "Interests" (optional, include only); estimated reach takes it into account
- [x] Ad server eligibility check; reports break down by interest

**Done when:** a campaign targeting Sports shows only on pages matched to Sports.

---

## 6. VST: Video before and during content (VAST)

### VST-01 · VAST endpoint · M

- [x] `GET /ad-server/vast?unit=…` returns VAST 4.2 XML (and VAST 3 on request) with the media file, impression, quartile, click and skip tracking URLs
- [x] New ad unit type `video_instream` with position (`pre_roll`, `mid_roll`), skippable after N seconds, max duration
- [x] Same targeting, budget, frequency cap and fraud checks; viewable impression = the VAST impression plus 2 seconds of play
- [x] Empty VAST when there is no ad

**Done when:** the IAB VAST validator accepts the response and a Video.js + IMA test page plays the ad and counts the events.

### VST-02 · Instream setup and help · S · Needs: VST-01

- [x] Publisher screen shows the VAST tag URL and copy-paste examples for Video.js, JW Player and Google IMA
- [x] Reports split instream from outstream video

**Done when:** following the help page, a new player plays Adspherio ads.

---

## 7. APP: Publisher mobile apps

### APP-01 · Apps in the publisher panel · M

- [x] `App` model: platform (Android/iOS), store id (package name or App Store id), name, category, status like sites (a `Site` with `kind: 'app'` and an `app` block, plan 15 P1)
- [x] Store lookup fills in the name, icon and category from Google Play / App Store pages
- [x] Ownership: `app-ads.txt` on the developer website listed in the store, checked like `ads.txt`
- [x] Admin approves apps like sites; categories and brand safety per app

**Done when:** a publisher adds an app, verifies it and an admin approves it.

### APP-02 · App ad units · S · Needs: APP-01

- [x] Unit types: banner (sizes 320×50, 320×100, 300×250, 728×90 tablet), interstitial, native, rewarded later
- [x] Unit id and code snippet for Android (Kotlin) and iOS (Swift)
- [x] Interstitial frequency: at most one every N seconds (default 60), set by the publisher

**Done when:** app units can be created and their snippets copied.

### APP-03 · Ad server and events for apps · M · Needs: APP-02

- [x] `POST /ad-server/request` accepts app context: app id, SDK version, OS and version, device type, install id, connection type, rounded location if shared (`POST /ad/v1/app/request`, plan 15 R2)
- [x] Signed request token and app attestation-lite (the SDK signs requests with a per-app key; the server checks the app id and bundle)
- [x] Fraud rules for apps: emulators, rooted/jailbroken flags, install id rate limits, impossible location jumps
- [x] Campaign placement "apps" / "websites" / both; reports by app

**Done when:** API tests cover an app request end to end: request, render, viewable, click, billed.

---

## 8. SDK: Mobile SDKs (Android and iOS)

### SDK-01 · SDK design and shared contract · S · Needs: APP-03

- [x] One API shape for both: `Adspherio.initialize(appId)`, `BannerView`, `InterstitialAd.load/show`, `NativeAdLoader`, listener callbacks (`onLoaded`, `onFailed`, `onShown`, `onClicked`, `onClosed`)
- [x] Privacy: no advertising ID, no contact or file access; location only through the host app's existing permission and the publisher's switch
- [x] Size budget: Android AAR under 150 KB, iOS framework under 300 KB, no third-party dependencies
- [x] JSON contract tests shared with the API (`packages/shared` schemas exported as JSON Schema)

**Done when:** the design doc in `docs/sdk/` is agreed and the contract tests run in CI.

### SDK-02 · Android SDK (Kotlin) · L · Needs: SDK-01

- [x] `sdks/android`: Gradle library, minSdk 21, Kotlin, coroutines-free (callbacks)
- [x] Banner view, interstitial activity, native ad loader, video player on `MediaPlayer`/`VideoView` (not ExoPlayer, to keep the SDK free of third-party dependencies)
- [x] Viewability: 50% on screen for 1 s (banner) / 2 s play (video), measured with view tree observers
- [x] Clicks open Custom Tabs; events sent in batches with retry and offline queue
- [x] Sample app `sdks/android/sample` with every format
- [x] Unit tests (JUnit) and instrumented tests on an emulator in CI

**Done when:** the sample app shows real ads from the local API on an emulator and the events are billed.

### SDK-03 · iOS SDK (Swift) · L · Needs: SDK-01

- [x] `sdks/ios`: Swift package, iOS 13+, UIKit views with SwiftUI wrappers (iOS 15+, plan 15 S1)
- [x] Banner, interstitial, native, video (AVPlayer), viewability, SFSafariViewController for clicks, batched events
- [x] Privacy manifest (`PrivacyInfo.xcprivacy`) declaring no tracking
- [x] Sample app with every format; XCTest unit and UI tests in CI (macOS runner)

**Done when:** the sample app shows real ads from the local API on the simulator and the events are billed.

### SDK-04 · Release and docs · M · Needs: SDK-02, SDK-03

- [x] Versioning (semver), changelog, release workflow that builds, signs and publishes when the owner's accounts exist
- [x] Install guides: Gradle, Swift Package Manager, CocoaPods; troubleshooting; test ad unit ids that always fill (website `/help/android-sdk`, `/help/ios-sdk`, `/help/app-ads-txt`)
- [x] The publisher panel shows the SDK version of each app's traffic and warns about old versions

**Done when:** a developer can follow the guide and get a test ad in a new app in under 15 minutes.

---

## 9. AIA: AI assistant

### AIA-01 · Claude API client and safety · M

- [x] Server-side only client (key never reaches the browser), latest suitable Claude model from config, timeouts and retries
- [x] Test mode without a key: fixed sample answers, so the screens and tests work
- [x] Limits: per-account daily cap, admin on/off switch, platform monthly budget; usage log (account, feature, tokens, cost, time)
- [x] Inputs are treated as data: the advertiser's text and landing page content never become instructions; structured output validated with Zod; any invalid answer is dropped
- [x] No personal data in prompts beyond what the feature needs (no email, phone, KYC)

**Done when:** the client works with a real key and in test mode, limits are enforced, and usage is logged.

### AIA-02 · Ad text writer · M · Needs: AIA-01

- [x] In the ad editor: "Write with AI" for banner and native text and video titles: from the product, offer and landing page (fetched and summarised server-side), gives 3–5 options in English, Hindi or Hinglish
- [x] Respects field limits and the ad policy (no false claims, no prohibited categories); the advertiser picks and edits, nothing is published without them
- [x] Optional: banner image text suggestions (no image generation in Phase 2)

**Done when:** an advertiser can generate, edit and save ad text, and the policy check rejects a risky option in tests.

### AIA-03 · Targeting and budget suggestions · M · Needs: AIA-01

- [x] From the business type, location and goal, suggests locations, radius, devices, hours, interests and a daily budget with the expected views/clicks from real platform averages (the numbers come from Adspherio's data, the AI only explains and picks)
- [x] "Apply" fills the wizard; the advertiser can change anything

**Done when:** suggestions for a Pune bakery fill the wizard with sensible values and the reach estimate matches.

### AIA-04 · Review helper for admins · S · Needs: AIA-01

- [x] In ad review, an AI note flags likely policy problems (misleading claims, sensitive categories) with the reason; the reviewer still decides
- [x] Tracks how often reviewers agree, to judge if the helper is useful

**Done when:** the note appears on pending ads and the agreement rate shows in admin.

---

## 10. SOC: Instagram, Facebook and Google ads

Behind the feature flag `SOCIAL_ADS_ENABLED` until Meta and Google approve the app (0.3).

### SOC-01 · Channel accounts and connection · M

- [x] Admin connects Adspherio's Meta Business and Google Ads manager accounts (OAuth); tokens encrypted with `DATA_ENCRYPTION_KEY`, refreshed by a job
- [x] One child ad account per advertiser created under Adspherio's manager accounts
- [x] Health page: token expiry, API errors, rate-limit use

**Done when:** in test/sandbox accounts, the connection works and child accounts are created.

### SOC-02 · Meta (Instagram and Facebook) campaigns · L · Needs: SOC-01

- [x] Create campaign → ad set → ad through the Marketing API from Adspherio's wizard: objective (traffic, awareness, leads), placements (Instagram feed/stories/reels, Facebook feed), location (country/state/city/pincode/radius), age, gender, budget and dates
- [x] Creative upload (image, video) reusing Adspherio creatives; Meta's own review status shown
- [x] Pause, resume, stop and budget edits sync both ways (security fixes H1/M2: from the channel only less spend is taken over; a resume or higher budget there is pushed back)

**Done when:** a campaign created in Adspherio appears correctly in the Meta test account and status changes sync.

### SOC-03 · Google Ads campaigns · L · Needs: SOC-01

- [x] Search (keywords, text ads) and Display/YouTube (image, video) campaigns through the Google Ads API
- [x] Location, language, schedule, budget; Google's policy status shown
- [x] Same sync rules as Meta

**Done when:** a campaign created in Adspherio appears correctly in a Google Ads test account.

### SOC-04 · One wallet for all channels · M · Needs: SOC-02, SOC-03

- [x] Daily budget for a social campaign is reserved from the wallet; spend is pulled hourly and charged from the wallet with the service fee from settings
- [x] Wallet runs low → social campaigns pause like Adspherio campaigns
- [x] Daily reconciliation of pulled spend vs Meta/Google invoices; differences go to the admin finance report

**Done when:** spend in the test accounts is charged to the wallet with the fee and reconciles.

### SOC-05 · Combined report · M · Needs: SOC-04

- [x] Report "All channels": Adspherio, Instagram, Facebook, Google side by side and in total (spend, impressions, clicks, CTR, conversions where available)
- [x] Dashboard card per channel

**Done when:** combined totals equal the sum of the channel reports.

### SOC-06 · Invoices and terms for social ads · S · Needs: SOC-04

- [x] Service fee and spend shown separately on invoices (per CA advice, 0.3) (tax wording of the spend line still waits for the CA: `socialSpendTaxMode`)
- [ ] Terms and ad policy updated for social channels (Meta and Google policies apply too) (draft in `docs/legal-drafts/social-ads-terms.md`; published the day `socialAdsEnabled` is turned on in production)

**Done when:** a test invoice shows spend and fee correctly and the legal pages are updated.

---

## 11. WEB: Website and help updates

### WEB-01 · Ship features on the public site · S (per feature)

- [x] Move each shipped feature from "Coming soon" to its page (formats, targeting, reports, publishers → apps, advertisers → AI and A/B). M10: reports page, conversions and email reports; M11: A/B testing on the advertisers page; M12: native, in-stream video and interests on the formats and targeting pages; M13: apps on the publishers and formats pages; M14: AI assistant on the advertisers page; M15: Instagram, Facebook and Google section on the advertisers page, marked coming soon until the switch is on in production
- [x] New help pages: conversion setup, VAST setup, Android and iOS install guides. `/help/conversion-tracking` (M10), `/help/vast-setup` and `/help/native-ads` (M12), `/help/android-sdk`, `/help/ios-sdk` and `/help/app-ads-txt` (M13)
- [x] Site facts updated (new floors, formats, SDK sizes); website quality checks stay green. `content/site-facts.ts` has the native floors, the app formats and the SDK sizes; 127 website tests and 33 accessibility checks pass (2026-12-17)

**Done when:** every shipped Phase 2 feature is described on the site and nothing unshipped is shown as available.

---

## 12. QA2: Testing, security and release

### QA2-01 · Tests per milestone · ongoing

- [x] API and web tests for every task; e2e specs for conversions, A/B tests, native and VAST. e2e: `conversions`, `report-emails`, `ab-testing`, `native`, `interests`, `vast`, `apps`; the M15 `social` spec waits for a run with `SOCIAL_ADS_ENABLED=true`
- [x] k6 load test with app traffic added (SDK request mix). `load/ad-server.js` sends signed SDK calls next to website traffic; local run 2026-12-17: 200/s websites and 80/s app, p95 6.1 ms and 5.8 ms, no errors (`load/README.md`)

### QA2-02 · Security review per milestone · ongoing

- [x] `security-reviewer` agent on: the conversion endpoints (spoofing, replay), SDK request signing, OAuth token storage, AI prompt injection, scheduled email recipients. Reviewed and fixed per milestone: M10 (conversions, email recipients), M13 (SDK signing), M14 (prompt injection, `aiSecurity.test.ts`), M15 (OAuth tokens encrypted, L1–L5 in plan 17)
- [x] Privacy notice and data retention updated for conversions, app data and AI logs. Privacy version 2026-12-17 (apps section, AI usage log 180 days) in the website and `PRIVACY_VERSION`; `docs/data-retention.md` lists app and AI data

### QA2-03 · Phase 2 release · S

- [ ] Migrations run on staging; feature flags per area; release notes for advertisers and publishers. Done: a switch per area in Admin → Settings (native, interests, in-stream video, apps, AI, social ads), release notes in `docs/release-notes/phase-2.md`. Left: the staging run, after the cloud setup (5B)

**Done when:** every Phase 2 milestone is live behind flags with green CI and the checklist ticked.

---

## 13. Build order (milestones)

Ordered so that the milestones that need no outside approval come first.

| #   | Milestone                   | Tasks                                | Result                                                                                |
| --- | --------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------- |
| M10 | Conversions and reports     | CNV-01–05, RPX-01–05                 | Advertisers see conversions and ROAS; pincode, PDF and scheduled email reports        |
| M11 | A/B testing                 | ABT-01–04                            | Advertisers test 2–3 ads and the winner is pushed automatically                       |
| M12 | Native, interests and VAST  | NAT-01–02, INT-01–02, VST-01–02      | Native ads on websites, interest targeting, pre/mid-roll in publishers' players       |
| M13 | Mobile apps and SDKs        | APP-01–03, SDK-01–04                 | Publishers add apps; banner, interstitial, native and video in Android and iOS apps   |
| M14 | AI assistant                | AIA-01–04                            | AI writes ad text, suggests targeting and budget, helps reviewers                     |
| M15 | Instagram, Facebook, Google | SOC-01–06                            | Social and search campaigns from Adspherio, one wallet, combined report (behind flag) |
| —   | Every milestone             | WEB-01, QA2-01–02; QA2-03 at the end | Site and help updated, tested, reviewed                                               |

---

## 14. PDF coverage check

| PDF item                                                            | Task                      |
| ------------------------------------------------------------------- | ------------------------- |
| Mobile app SDK; publishers add mobile apps; SDK (app) in step 3     | APP-01–03, SDK-01–04      |
| Instagram, Facebook and Google ads; same wallet; combined report    | SOC-01–06                 |
| AI assistant: ad text, targeting and budget suggestions             | AIA-01–03 (AIA-04 extra)  |
| Advanced reports: PDF/Excel download, daily or weekly email         | RPX-03, RPX-04            |
| Breakdown by pincode, website/app                                   | RPX-01, APP-03            |
| Conversions on the advertiser's website                             | CNV-01–05                 |
| A/B testing: 2–3 designs, push the best one automatically           | ABT-01–04                 |
| Native ads                                                          | NAT-01–02, SDK-02–03      |
| Interstitial ads in apps                                            | APP-02, SDK-02–03         |
| Video before or during content                                      | VST-01–02                 |
| Interests targeting                                                 | INT-01–02                 |
| Choose specific websites/apps                                       | APP-03 (placement "apps") |
| Retargeting, programmatic, more payment options, global expansion   | Phase 3                   |
| Team roles, support tickets, referral program, multi-language panel | Later (0.2)               |
