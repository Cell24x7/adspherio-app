# Plan 18 — Placement rules (super admin decides where ads show and how much)

Decision (owner, 26 Dec 2026): keep the automatic auction, and let the super admin add rules on
top. Publishers add the ad unit code once; every later choice of which ad fills it is ours.

## What the super admin can do (per campaign)

1. **Sites** — `all` (default), `only` the chosen sites, or `except` them. Narrows the advertiser's
   own site choice (both must allow the site); never widens it.
2. **Fixed share** — "on site S (or only its unit U), this campaign takes P% of ad requests first".
   Shares of one site/unit add up to at most 100% across all campaigns; the rest is the auction.
   A share is "up to": when the campaign cannot show on that request (targeting, budget, wallet,
   pacing, frequency cap, size), the request goes to the auction as before.
3. **Daily cap per site** — at most N impressions a day (IST) of this campaign on site S.

Read: every admin. Change: super admin only. Every change is audited (`placement.update`,
`placement.remove`).

## Contract

`packages/shared/src/schemas/placement.ts` (already written): `placementRequestSchema`,
`placementInfoSchema`, `sitePlacementsSchema`, `placementListQuerySchema`.

API (under `/api/v1/admin`, admin router):

| Method | Path                       | Who         | Body / answer                                                                                              |
| ------ | -------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------- |
| GET    | `/placements?siteId=`      | admin       | `PlacementInfo[]`, campaigns that have rules (optionally only those with a share or site rule on `siteId`) |
| GET    | `/campaigns/:id/placement` | admin       | `PlacementInfo` (defaults when none: mode `all`, no shares, no caps, `hasRules: false`)                    |
| PUT    | `/campaigns/:id/placement` | super admin | `placementRequestSchema` → `PlacementInfo`                                                                 |
| DELETE | `/campaigns/:id/placement` | super admin | 204, back to automatic                                                                                     |
| GET    | `/sites/:id/placements`    | admin       | `SitePlacements`                                                                                           |

PUT validation (400 with field paths): campaign exists and is not social; every site exists and
is a website/app of ours (not blocked/rejected); a unit belongs to its site; no duplicate
(site, unit) share or duplicate cap site in one request; for every (site, unit) the new share
plus other campaigns' shares on the same site/unit ≤ 100, and for unit shares also the site-wide
shares + that unit's shares ≤ 100 (`shares.N.percent`: "Only X% of this website is left").

## Serving (apps/api/src/modules/serving)

- Model `CampaignPlacement` (collection `campaignPlacements`, unique `campaignId`), registered in
  `ALL_MODELS`, `publishOnWrite` so the snapshot rebuilds.
- Snapshot: per campaign `placement: { mode, siteIds:Set, caps: Map<siteId, n> } | null`; per site
  `shares: { campaignId, unitId|null, percent }[]`.
- Eligibility (shared by banner, native, video/VAST and apps — check `appDecide.ts` and `vast.ts`
  use the same rule): site mode check, and the daily cap (Redis counter per campaign+site+IST day,
  incremented where impressions are counted, expiring after 2 days).
- `pickAds`: only when the site has shares, draw once (`random() * 100`), find the share it lands
  in (unit shares of this unit first, then site-wide), and if that campaign is in the open list
  (after budget checks) and passes the frequency cap, put it first; the rest ranks as before.
  Sites without shares must call `random()` exactly as today (existing serving tests rely on it).
- Billing, pricing and publisher earnings do not change: the campaign pays its own bid.

## Web (apps/web)

- Admin menu: **Placement rules** (all admins; editing only for the super admin) — table of
  campaigns with rules (campaign, advertiser, sites rule, shares, caps), "Add rule" (pick a
  campaign) → editor.
- Editor (dialog or page) reused on the admin campaign detail: sites mode + site picker; shares
  rows (site, unit "All units"/one unit, %); caps rows (site, per day, "today N"); Save / Remove
  rules. Shows "X% of this website is still free" from `/sites/:id/placements`.
- Admin site review page: card "Fixed shares on this website" with the shares and free %.

## Tests

API: rules CRUD + permissions + audit, 100% check, serving (only/except, cap reached, share
forces a lower bid campaign first ~P% of the time with a seeded random, falls back when not
eligible, sites without shares unchanged). Web: editor saves the right body, read-only for other
admins, menu item.

## Known limits

- The daily cap is approximate: it counts rendered impressions, which reach the counter after
  serving, so a busy site can go a little over before the count catches up. Those impressions
  are valid and billed at the campaign's own bid.
- The 100% check is not in a transaction: two saves at the same moment could pass 100% on one
  site. Serving stays safe (it draws in 0–100, so the later shares just get less).
- Rules of a deleted draft or an ended campaign no longer hold a share; a deleted draft's rules
  are removed with it.
