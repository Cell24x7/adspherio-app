# Plan 19: Auto ads

## Goal

A publisher adds their website, verifies it and pastes **one line** (the site script) inside
`<head>`, once. After that the script places the ad spaces itself. The Adspherio super admin
decides where they go on each website; the auction and the placement rules (plan 18) decide which
ad fills them. Publishers no longer create ad units or paste a div per space.

## How it works

- **Spaces are ad units.** Each auto space is an ordinary `adUnits` document with
  `auto: {position, paragraph?, selector?}`, format banner, no-fill collapse. Serving, events,
  reports, earnings, placement rules and shares work for them unchanged.
- **Positions:** `in_content` (after paragraph N of `article`, `main`, `[role=main]` or the body;
  skipped on a page with fewer paragraphs), `end_of_content` (end of the main content, or above the
  body's footer), `anchor_bottom` (fixed bar at the bottom with a close button, remembered for the
  browser session; shown only once an ad is in it), `before_selector` / `after_selector` (first
  element matching a plain CSS selector).
- **Defaults, made once** (`sites.autoAds.setupAt` claims it): inside the content after paragraph 2
  (300×250, 336×280), end of the content (300×250, 728×90), bottom anchor (320×50, 728×90). Made
  when a website is first verified, when it is approved, on the first admin or publisher read, and
  by migration `20261226-001-auto-ads` for websites already verified. Apps never get them.
- **Super admin:** `GET /admin/sites/:id/auto-ads` (every admin), `PUT` (super admin only): the
  whole setup (on/off, spaces). Spaces left out are archived; audited as `site.auto_ads`.
- **Publisher:** `GET /publisher/sites/:siteId/auto-ads` (own website, read only). The site page's
  **Ads** tab shows the site script, the test link and the spaces. The publisher's unit list and
  unit endpoints leave auto spaces out; units placed by hand before keep working.
- **Ad server:** `GET /ad/v1/auto?s=<site public id>` answers `{slots: [{u, p, n?, sel?}]}` from
  the serving snapshot (`SnapSite.autoSlots`); empty for apps, unknown sites and websites with auto
  ads off. Cached 60 seconds.
- **Tag 1.1.0 (`packages/ad-tag/src/auto.ts`):** after `load` + 800 ms (so frameworks such as
  Next.js have hydrated), fetches the spaces, inserts `<div class="adspherio-unit adspherio-auto">`
  for each one not on the page yet, and places them again (debounced) when the page changes, as
  single-page apps swap content. `<meta name="adspherio-auto" content="off">` opts a page out.

## Known limits

- Placement is by page structure; a theme with unusual markup may need a selector space instead.
- The anchor can cover a site's own fixed bottom bar; the super admin can remove it per website.
- A change reaches pages within about a minute (snapshot refresh plus the 60-second cache).
