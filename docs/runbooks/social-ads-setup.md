# Instagram, Facebook and Google ads: owner set-up (M15)

What the owner sets up outside the code before Adspherio can run Instagram, Facebook (Meta) and Google campaigns for advertisers ([plan 17](../plans/17-social-ads-plan.md)). Until every step here is done, keep `SOCIAL_PROVIDER_MODE=fake` and `SOCIAL_ADS_ENABLED=false`.

API versions the code is pinned to (checked 2026-12-15):

| Channel                    | Version                          | Released   | Ends              |
| -------------------------- | -------------------------------- | ---------- | ----------------- |
| Meta Graph / Marketing API | `v27.0` (`META_API_VERSION`)     | 2026-11-04 | not announced yet |
| Google Ads API             | `v26` (`GOOGLE_ADS_API_VERSION`) | 2026-10-14 | November 2027     |

Change a version only after reading the channel's changelog, then run the contract tests (`npx vitest run test/socialProviders.test.ts` in `apps/api`) and the test-connection script.

---

## 1. Meta (Instagram and Facebook)

Adspherio works as an agency: one Meta business portfolio (Business Manager) owned by Adspherio, one child ad account per advertiser under it, all ads shown under Adspherio's Facebook Page (and Instagram account).

### 1.1 Business portfolio and verification

1. Create or open the business portfolio at **business.facebook.com** with the company's legal name, address and website.
2. **Business settings** → **Security centre** → **Start verification**. Upload the company documents (certificate of incorporation, GST certificate or a utility bill in the company's name). Verification takes days to weeks.
3. Add Adspherio's **Facebook Page** to the business (**Accounts** → **Pages**) and the **Instagram account** (**Accounts** → **Instagram accounts**).
4. Add a **payment method** for the business (**Billing and payments**). Ad accounts without one can be created but do not deliver. If Meta gives Adspherio a credit line, note its id.
5. Note: the business id (`META_BUSINESS_ID`), the Page id (`META_PAGE_ID`), the Instagram account id (`META_INSTAGRAM_USER_ID`) and, if used, the payment method id (`META_FUNDING_ID`).

New ad accounts can only be created while every ad account of the business is in good standing (Meta error 3980), and there is a limit per business (error 3979): ask Meta support to raise it when Adspherio grows.

### 1.2 Meta app

1. **developers.facebook.com** → **My apps** → **Create app** → use case **Create & manage ads with Marketing API**, business portfolio: Adspherio's.
2. **App settings** → **Basic**: note the **App ID** (`META_APP_ID`) and **App secret** (`META_APP_SECRET`). Add the privacy policy URL (`https://adspherio.com/privacy`), terms URL and app icon.
3. **App settings** → **Advanced** → turn on **Require app secret** (the adapter signs every call with `appsecret_proof`).
4. **Facebook Login for Business** → **Settings** → **Valid OAuth redirect URIs**: `https://app.adspherio.com/admin/social/callback/meta` (and the staging URL).
5. Recommended: **Facebook Login for Business** → **Configurations** → create a configuration with token type **System-user access token** and the assets/permissions below; note its id as `META_LOGIN_CONFIG_ID`. Its token does not expire. Without it, the classic login is used and the token lasts about 60 days (Adspherio renews it and warns admins 7 days before the end).

### 1.3 App Review (permissions)

Request **Advanced access** for:

| Permission            | Why Adspherio needs it                                                     |
| --------------------- | -------------------------------------------------------------------------- |
| `ads_management`      | Create and change child ad accounts, campaigns, ad sets, creatives and ads |
| `ads_read`            | Read status, review results and insights (spend, impressions, clicks)      |
| `business_management` | Create ad accounts under the business and assign them                      |

Also apply for **Ads Management Standard Access** (the Marketing API access tier; the development tier has low rate limits). For each permission, record a screen video of the admin connection page and of an advertiser creating an Instagram/Facebook campaign (use the fake mode for the video), and explain the agency model. Business verification (1.1) must be finished first.

### 1.4 Meta environment variables

```dotenv
META_APP_ID=…
META_APP_SECRET=…
META_API_VERSION=v27.0
META_BUSINESS_ID=…
META_PAGE_ID=…
META_INSTAGRAM_USER_ID=…      # optional, for Instagram placements
META_LOGIN_CONFIG_ID=…        # optional, Facebook Login for Business
META_PIXEL_ID=…               # optional, only the "leads" objective needs it
META_FUNDING_ID=…             # optional, payment method for new ad accounts
```

The "leads" objective is sent as `OUTCOME_LEADS` optimised for link clicks with the pixel's `LEAD` event, so it needs a pixel on the advertiser's site; without `META_PIXEL_ID` such campaigns fail with "not configured". Traffic (`OUTCOME_TRAFFIC`, landing page views) and awareness (`OUTCOME_AWARENESS`, reach) need nothing more.

---

## 2. Google Ads

### 2.1 Manager account (MCC)

1. Create a Google Ads **manager account** at **ads.google.com/home/tools/manager-accounts** with the company's details, currency **INR** and time zone **(GMT+05:30) India Standard Time**.
2. Note its customer id without dashes as `GOOGLE_ADS_LOGIN_CUSTOMER_ID` (10 digits).
3. Set up **consolidated billing** (monthly invoicing) for the manager if Google offers it, so new client accounts can run without a card each.
4. Creating client accounts through the API (CustomerService `CreateCustomerClient`) is only allowed for managers that have spent more than USD 1,000 and are in good standing. Until then, create client accounts by hand in the manager and link them in Adspherio (or run the first advertisers through accounts made by hand).

### 2.2 Google Cloud project and API access

Google stopped using developer tokens on 2026-09-09: API access now belongs to the Google Cloud project that owns the OAuth client.

1. **console.cloud.google.com** → create a project (e.g. `adspherio-ads`).
2. **APIs & Services** → **Library** → enable **Google Ads API**.
3. **Google Ads API** → **Overview**: apply for **Basic access** (needs brand verification of the project: **Google Auth Platform** → **Branding**, with the adspherio.com domain verified in Search Console). New projects start with **Test access**, which only works on test accounts (production calls fail with `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION`).
4. **Google Auth Platform** → **Audience**: user type **External**, publishing status **In production**; add the scope `https://www.googleapis.com/auth/adwords`.
5. **Clients** → **Create client** → **Web application**. Authorised redirect URI: `https://app.adspherio.com/admin/social/callback/google` (and staging). Note the client id and secret.
6. Give the developers and the owner **Owner** or **Editor** on the project, so they get Google's mandatory service announcements.

### 2.3 Google environment variables

```dotenv
GOOGLE_ADS_CLIENT_ID=…
GOOGLE_ADS_CLIENT_SECRET=…
GOOGLE_ADS_LOGIN_CUSTOMER_ID=1234567890
GOOGLE_ADS_API_VERSION=v26
GOOGLE_ADS_DEVELOPER_TOKEN=          # leave empty (legacy; sent only when set)
```

What Adspherio sends to Google: **Search** campaigns (keywords, responsive search ads) and **Display** campaigns (image ads from the advertiser's banners). **Video** campaigns cannot be created through the Google Ads API (v26), so the adapter refuses them; keep the video option off for Google until they are moved to Demand Gen.

---

## 3. Test the connection (owner's sandbox)

The script calls the real APIs, reads only, and prints no token or secret. It is not run in CI.

1. Put the variables above in `apps/api/.env`, plus the test credentials:

   ```dotenv
   # Meta: a system user token (Business settings → Users → System users → Generate token, with
   # ads_management, ads_read, business_management) or a Graph API Explorer user token.
   META_TEST_ACCESS_TOKEN=…
   META_TEST_AD_ACCOUNT_ID=act_…        # only for --create-test-campaign
   # Google: a refresh token for the OAuth client above (OAuth Playground with "Use your own
   # OAuth credentials", scope https://www.googleapis.com/auth/adwords).
   GOOGLE_ADS_TEST_REFRESH_TOKEN=…
   GOOGLE_ADS_TEST_CUSTOMER_ID=…        # a test client account; only for --create-test-campaign
   ```

2. Run the read-only check:

   ```bash
   pnpm --filter @adspherio/api social:test-connection -- --channel all
   ```

   Expect: Meta token valid for this app with the three permissions, business name and `verification: verified`, the owned ad accounts, the Page; Google token refreshed with the adwords scope, the reachable customers and the manager's client accounts.

3. Optional, creates one **PAUSED campaign without ads** (nothing can spend) and reads it back through the adapter:

   ```bash
   pnpm --filter @adspherio/api social:test-connection -- --channel meta --create-test-campaign
   pnpm --filter @adspherio/api social:test-connection -- --channel google --create-test-campaign
   ```

   Then delete the campaign in Ads Manager / remove it in Google Ads.

4. Delete the `*_TEST_*` lines from `.env` when done.

---

## 4. Before turning `SOCIAL_PROVIDER_MODE=live`

- [ ] Meta business verified; Page and Instagram account in the business; payment method or credit line on file.
- [ ] Meta app live (not in development mode), App Review approved for `ads_management`, `ads_read`, `business_management`; Ads Management Standard Access granted.
- [ ] Google manager account in good standing; Cloud project has **Basic** (or Standard) access; OAuth client published.
- [ ] Every variable in sections 1.4 and 2.3 set in the production secrets (never in git); `DATA_ENCRYPTION_KEY` set (tokens are stored encrypted).
- [ ] Redirect URIs match `WEB_APP_URL` + `/admin/social/callback/meta|google` exactly.
- [ ] `social:test-connection` passes for both channels, including `--create-test-campaign` once; test campaigns deleted.
- [ ] Contract tests pass: `npx vitest run test/socialProviders.test.ts` (apps/api).
- [ ] The first live campaign of each channel is created by an admin with a small budget and watched through one sync (15 minutes) and one spend pull (hourly): status, review result, spend and the wallet posting match the channel's own numbers.
- [ ] Location targeting checked on the first campaigns: places the channel could not match are listed as `unmapped` in the campaign's audit entry (`social.push`).
- [ ] Then: deploy with `SOCIAL_PROVIDER_MODE=live`, connect each channel from **Admin → Social** (OAuth), and only after that turn `SOCIAL_ADS_ENABLED=true` and the business setting `socialAdsEnabled`.

Rollback: first pause the running social campaigns (in Adspherio, or in Ads Manager / Google Ads), then set `SOCIAL_ADS_ENABLED=false`. With the switch off, advertiser routes and all social jobs stop, including the spend pull: a campaign still running on a channel would spend without wallet postings. `SOCIAL_PROVIDER_MODE=fake` must never be set while live campaigns exist (the fake does not know them).
