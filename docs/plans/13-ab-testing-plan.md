# Plan 13: A/B testing (milestone M11)

**Covers:** from [phase-2-tasks.md](../phase-2-tasks.md):

- ABT-01 to ABT-04 (A/B testing)
- WEB-01 for this feature

**Result:** an advertiser picks 2 or 3 ads of a campaign and a goal (CTR, view rate or conversion rate). Adspherio splits the campaign's traffic evenly between them, tells the advertiser when one is better with 95% confidence, and (if allowed) pauses the others automatically.

**Written:** 2026-12-12.

---

## Part A: Decisions

| #   | Decision               | This plan uses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Model                  | `experiments` collection: advertiserId, campaignId, name, variants (2 or 3 ad ids, with a label A/B/C), goal (`ctr`, `view_rate`, `conversion_rate`), `conversionGoalId` (only for `conversion_rate`), `minImpressions` (default 1,000, 500–100,000), `autoApply` (default true), status, `epoch` (starts at 1), `epochStartedAt`, startedAt, endedAt, `result` (D8), `stopReason`. Indexes: (campaignId, status), (advertiserId, createdAt)                                                                                                        |
| D2  | Statuses               | `running`, `paused`, `winner_found`, `no_winner`, `stopped`. Only `running` and `paused` count as open; one open experiment per campaign (partial unique index on campaignId where status is open). Pause: the campaign serves all its ads as before and data stops counting; resume continues the same epoch                                                                                                                                                                                                                                       |
| D3  | Rules at start         | Variants are approved, active ads of the campaign, of the same format and the same size(s) (banners: the same set of sizes; video: both video). `view_rate` only for video campaigns. `conversion_rate` needs a conversion goal of the same advertiser, picked from the campaign's goals (`conversionGoalIds`). The campaign must not be `completed`, `stopped` or `rejected`                                                                                                                                                                       |
| D4  | Restart (epoch)        | Saving a change to a variant's creative, or a variant becoming servable again after review or a pause, increases `epoch` and sets `epochStartedAt`. Old numbers stay (stored per epoch) but are not compared. The winner check needs every variant servable                                                                                                                                                                                                                                                                                         |
| D5  | Ending                 | A variant rejected, archived or deleted, or the campaign `completed` or `stopped` → the experiment is `stopped` with a reason, and the advertiser is told. After 30 days running without a winner → `no_winner`, told, and all ads keep running normally                                                                                                                                                                                                                                                                                            |
| D6  | Split in the ad server | The serving snapshot gives each campaign its open experiment (`{ id, epoch, adIds }`, only while `running`). After the campaign has won the slot (budget, pacing, frequency cap and targeting unchanged), the ad is chosen as `variants[hash(experimentId, epoch, personKey) mod n]` among the servable variants, instead of the even random rotation. `personKey` is the existing frequency-cap key (first-party id, else IP + user agent), so a person keeps the same variant. Other ads of the campaign are not served while the experiment runs |
| D7  | Events                 | The signed ad token gets `x` (experiment id) and `e` (epoch); the event processor stores `experimentId` and `experimentEpoch` on every event of that impression. Conversions copy them from their click (like the other click dimensions). Sparse index (experimentId, experimentEpoch, type)                                                                                                                                                                                                                                                       |
| D8  | Numbers                | New rollup `experimentStatsDaily` keyed (date, experimentId, epoch, adId): impressions, viewable impressions, clicks, video starts, video views (completes), valid traffic only, filled by the same rollup run and rebuilt by `rebuildSiteStats`. Converted clicks (for `conversion_rate`) are counted from the raw conversion events: distinct click ids with a valid conversion of the chosen goal, so each click is one trial (an `every` goal cannot give a rate above 100%)                                                                    |
| D9  | Rates                  | CTR = clicks ÷ impressions; view rate = video views ÷ video starts; conversion rate = converted clicks ÷ clicks. Minimum sample: every variant has `minImpressions` impressions in the current epoch (and for `conversion_rate` also at least 100 clicks)                                                                                                                                                                                                                                                                                           |
| D10 | Winner test            | Hourly job. The variant with the best rate is compared with each other variant by a two-sided two-proportion z-test. Significance level 0.05, divided by the number of comparisons (Bonferroni: 1 for two variants, 2 for three). The leader wins when it beats every other variant. Because the job looks every hour, a winner is declared only when the same leader has been significant for **24 hours in a row** (stored `leaderSince`), which keeps chance winners out                                                                         |
| D11 | Applying the winner    | Winner found → status `winner_found`, `result` stores the numbers used (per variant: trials, successes, rate; per comparison: z, p-value, uplift; the time) so the screen can explain it. If `autoApply`: the losing ads are paused with `pausedBy: 'experiment'` and the audit log records it. Otherwise the advertiser gets an "Apply winner" button. The advertiser is notified either way (`experiment.winner_found`, `experiment.no_winner`, `experiment.stopped`)                                                                             |
| D12 | Screens                | Campaign → "A/B test" tab: start form (variants, goal, minimum sample, auto-apply), live table (impressions, goal events, rate, uplift against A, confidence), progress bar to the minimum sample, plain sentence ("Ad B gets 23% more clicks than Ad A. We are 97% sure this is not chance."), history of past experiments. Admin sees the same table read-only in the campaign detail                                                                                                                                                             |
| D13 | Confidence shown       | Shown as (1 − p) × 100 for the leader against each other ad, capped at 99.9%, and only after the minimum sample ("Not enough data yet" before). Uplift = (rate B − rate A) ÷ rate A                                                                                                                                                                                                                                                                                                                                                                 |
| D14 | Privacy                | No new personal data: the split uses the existing hashed person key, which is never stored                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Part B: Steps

**Batch 1: API (ABT-01, ABT-02, ABT-03)**

1. Shared: `ExperimentStatus`, `ExperimentGoal` enums; Zod schemas for create, update (name, minImpressions, autoApply), DTOs (experiment, results, comparison); notification types.
2. Models: `experiments`, `experimentStatsDaily`; event fields `experimentId`, `experimentEpoch`; ad field `pausedBy`; a migration for the indexes.
3. Service and routes:
   - `GET/POST /advertiser/campaigns/:id/experiments`, `GET /advertiser/experiments/:id`, `POST /advertiser/experiments/:id/{pause,resume,stop,apply}`, `PATCH /advertiser/experiments/:id`
   - `GET /admin/campaigns/:id/experiments` (read-only)
   - every rule in D3, D4 and D5; audit entries for start, pause, resume, stop and apply
   - hooks in ad update, ad review, ad pause and campaign completed/stopped (D4, D5)
4. Ad server: snapshot field, the hash split (D6), token fields `x` and `e`, event fields; serving-change triggers when an experiment starts, pauses, resumes or ends.
5. Rollup into `experimentStatsDaily`; `rebuildSiteStats` covers it.
6. Hourly winner job (D9–D11) and the 30-day `no_winner` rule, in the system queue with a job id per hour.
7. Tests:
   - all rules and status changes
   - 30,000 simulated requests: each variant gets its share ± 2%, and the same person always gets the same variant
   - budget, pacing, frequency cap and targeting behave as before with an experiment running
   - winner detection with known data (a clear winner, noise, three variants, the 24-hour rule, the 30-day rule)
   - auto-apply pauses the losers; a creative edit restarts the epoch

**Batch 2: web (ABT-04)**

1. Campaign → "A/B test" tab with the start form, live results, plain sentence, progress bar, pause/resume/stop/apply, history.
2. Admin campaign detail shows the experiments.
3. Paused-by-experiment ads are labelled so in the ads list.
4. Web tests.

**Batch 3: website, docs, QA**

1. Website (WEB-01): A/B testing on the advertisers page and its FAQ, removed from "Coming soon", site facts (minimum sample, confidence).
2. `docs/data-model.md`, `docs/phase-2-tasks.md` ticks.
3. Security review (security-reviewer) and an e2e test (qa-engineer): start a test with demo traffic, see the winner applied.

## Changes made while building (2026-12-12)

- `experimentStatsDaily` is keyed by site too (date, experimentId, epoch, adId, siteId), so `rebuildSiteStats` can rebuild one site after a reversal.
- An edit to an approved ad waits for review while the old creative keeps serving, so a creative change starts a new epoch both when it is saved and when it is approved.
- When a person's variant cannot show on a unit (brand safety or slot size), the campaign is skipped for that request rather than showing another variant, so the split stays even. While no variant is servable the campaign serves nothing; pausing or stopping the test brings normal rotation back.
- View rate uses `video_view` events (the CPV "view") over starts; completes are stored too.
- Paused time does not count towards the 30 days.
- The hourly check is a BullMQ job scheduler (`20 * * * *` IST); it is safe to repeat.
- Ads get `pausedBy` (`advertiser`, `admin`, `experiment`); a migration backfills ads already paused.
- Stopping a test yourself sends no notification; automatic stops do. An admin hold on a variant only stops counting, and its release starts a new epoch.
- Notification types are `experiment.*` in the existing `campaigns` category.

Security review fixes (2026-12-13):

- The winner is checked hourly, so the "24 hours in a row" counts only hours with new evidence: when no variant got a new trial since the last check (campaign paused, out of budget, rollup behind), that hour does not count and `leaderSince` moves forward by it. A winner is declared only at a check with new data.
- The job reads each experiment fresh just before checking it; the winner update only matches while epoch, leader, `leaderSince`, `autoApply` and `minImpressions` are what the decision used. Auto-apply follows from the stored document.
- No variant servable for 24 hours in a row (`noServableSince`) → `stopped` with `no_servable_variant`, audited, `experiment.stopped` sent.
- Applying the winner needs the winning ad approved and not held (`409` for the button; the job stores `applySkipReason: winner_not_running`). Losers are paused first, then `appliedAt` is set, so an interrupted apply can run again. Decisions and automatic stops set `pendingFollowUp`; the hourly job finishes auto-apply and the notification if a crash left them.
- An invalid-traffic reversal that touches an experiment's current (or decided) epoch sets `trafficReversedAt`: a running test restarts its leader streak, a decided one sends `experiment.traffic_reversed`. Auto-apply waits while a reversal is less than 24 hours old (`applySkipReason: traffic_reversed`).
- At most 50 experiments per campaign; lists show the newest 50; start, edit, pause, resume, stop and apply share a limit of 60 per hour per user.
- The events indexes for experiments, click ids and invalid reasons are partial (`$exists: true`), not sparse (migration 20261212-003).

## Part C: Out of scope here

- Uneven splits, more than 3 variants, multi-armed bandits.
- Experiments across campaigns or on targeting, bids or landing pages.
- Testing in mobile apps (comes with the SDK in M13; the split works there too once apps send the same person key).
