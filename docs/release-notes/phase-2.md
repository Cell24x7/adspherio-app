# What's new in Adspherio: Phase 2

Release notes for advertisers and publishers (QA2-03). Each part goes live when its switch is turned
on in Admin → Settings; the switch for each part is named in brackets, for the team.

## For advertisers

**See which ads bring sales (conversion tracking).** Add our small script to your website, or send
conversions from your server, and your reports show sign-ups, sales, cost per conversion and
return on ad spend for each campaign and ad. "Test my setup" shows the last conversions we
received. We never receive your customers' names, email addresses or what they bought.

**Reports by email.** Have any report sent daily or weekly, as a PDF, CSV or Excel file, to up to 5 email addresses.
Addresses other than your own get reports only after they confirm by a link, and every email has
an unsubscribe link.

**A/B tests.** Test 2 or 3 ads against each other in a campaign. Adspherio splits the traffic
evenly, shows how sure it is that one ad wins, and can pause the other ads once a winner is
found.

**Native ads** (`nativeAdsEnabled`). Ads that look like the publisher's own content: an image, a
headline, a short text and your brand, marked "Sponsored".

**Interest targeting** (`interestTargetingEnabled`). Reach people reading about sports, food,
travel, finance, technology and 21 more topics. Interests come from the topic of the page, not from following people.

**In-stream video** (`instreamVideoEnabled`). Your video ads can now play before and during the
videos on publishers' players.

**Ads in mobile apps** (`appsEnabled`). Your banner, video and native ads can show in Android and
iOS apps as well as on websites. Choose websites, apps or both in your campaign's placement step.

**AI assistant** (`aiEnabled`). Get suggestions for your ad text and your targeting from a short
description of your product. You choose which suggestions to use; nothing changes until you save.

**Coming soon: Instagram, Facebook and Google** (`socialAdsEnabled`). Run Instagram, Facebook and
Google ads from your Adspherio wallet, with all your numbers in one report. We will announce the
date.

## For publishers

**Earn from your apps** (`appsEnabled`). Add your Android or iOS app, put in our small SDK, and
show banner, interstitial, video and native ads. Install guides are on the help pages for
Android and iOS, with test ids to try it before you go live.

**Native ad spaces** (`nativeAdsEnabled`). Ads that match your site's look, with a higher minimum
price than banners.

**In-stream video** (`instreamVideoEnabled`). Earn from your own video player: give it our VAST ad
tag (works with Video.js with Google IMA, JW Player and the Google IMA SDK).

**Better-matched ads** (`interestTargetingEnabled`). Advertisers can now choose readers by the topic of
each page, so your pages can get ads for their subject. Nothing changes in your ad code.

## For the team: before announcing

- Run the migrations on staging, then on production (`pnpm --filter @adspherio/api db:migrate`),
  and check the switches in Admin → Settings: apps and social ads start off; the others start on.
- Social ads stay off until Meta App Review and the Google Ads developer token are approved, the
  terms in `docs/legal-drafts/social-ads-terms.md` are published, and the CA has answered on the tax
  line (`docs/runbooks/social-ads-setup.md`).
- The AI assistant needs `ANTHROPIC_API_KEY` and the monthly budget in Admin → Settings.
