# Adspherio SDK privacy (plan 15 C12, F7, F11, P8)

What the Android and iOS SDKs collect, why, and how app developers fill in the store forms.
Publishers must name Adspherio in their app's privacy policy and store data forms, and must have
the person's location consent before turning on location sharing.

## What the SDK sends

| Data                                                                                                        | Why                                      | Kept                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Random install id (UUID v4)                                                                                 | Frequency caps, A/B splits, fraud limits | On the phone in a file excluded from backup; the server keeps only a hash in signed tokens and Redis keys with a TTL. Reinstalling the app gives a new id |
| OS and OS version                                                                                           | Targeting, reports                       | Events store the OS                                                                                                                                       |
| Phone or tablet, screen size, orientation                                                                   | Ad sizes, targeting                      | Events store phone/tablet                                                                                                                                 |
| Languages                                                                                                   | Language targeting                       | Not stored                                                                                                                                                |
| Connection type (Wi-Fi, mobile)                                                                             | Choosing a smaller video on mobile data  | Not stored                                                                                                                                                |
| Emulator, root/jailbreak signals                                                                            | Fraud prevention                         | A `rooted` flag on events                                                                                                                                 |
| Approximate location (only when the publisher turned it on **and** the app already has location permission) | Location targeting                       | Rounded to 2 decimals (about 1 km) by phone and server; point and fix time kept 24 h in Redis (jump check); events store only the nearest pincode         |
| Ad events (shown, viewable, video progress, closed)                                                         | Billing, reports, fraud                  | Raw events for the retention period, then totals                                                                                                          |
| IP address (from the connection)                                                                            | Fraud prevention, coarse location        | Never stored raw: a keyed hash                                                                                                                            |

Never collected: advertising id (GAID, IDFA), IDFV, device model or maker, contacts, files,
photos, the list of installed apps, precise location. The SDK never asks for a permission and
never shows a tracking (ATT) prompt. Apps made for children are not accepted (under the DPDP Act a
child is anyone under 18).

## iOS: `PrivacyInfo.xcprivacy` (shipped in the package)

- `NSPrivacyTracking`: false; no tracking domains.
- Collected data types, all **not linked** to the user and **not used for tracking**:
  - Advertising Data (purpose: Third-Party Advertising)
  - Product Interaction (purpose: Third-Party Advertising)
  - Device ID, for the random install id (purposes: App Functionality (fraud prevention),
    Third-Party Advertising)
  - Coarse Location, only when turned on (purpose: Third-Party Advertising)
- Required-reason API: System Boot Time `35F9.1` (viewability timers). The install id is in a file
  excluded from backup, not `UserDefaults`, so no `UserDefaults` reason is needed.

## Google Play Data safety (guidance for the publisher's own form)

- Data types: **Device or other IDs** (the random install id), **Approximate location** (only when
  turned on), **App interactions** (ad events).
- Purposes: **Advertising or marketing**, **Fraud prevention, security and compliance**.
- Encrypted in transit: yes. Used for tracking: no. Deletion: the install id is deleted when the
  app is uninstalled.
- Whether the data is "shared": Adspherio processes it to serve and measure ads in the app; check
  the answer with your adviser.

## Location

Used only when `shareLocation` is on for the app **and** the app already holds
`ACCESS_COARSE_LOCATION`/`ACCESS_FINE_LOCATION` (Android) or location authorisation (iOS). The SDK
reads the last known location (never requests one, never prompts), drops fixes older than 30
minutes, and rounds to 2 decimals. The server rounds again and ignores impossible jumps. For that
jump check it keeps the last rounded point (about 1 km) and the time of the fix in Redis under
`al:<site>:<person>` (the person is a keyed hash of the install id, never the id itself), with a
24-hour expiry; events and the database store only the nearest pincode.
