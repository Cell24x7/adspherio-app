# Releasing the Android and iOS SDKs

How the SDKs are released (plan 15 D3–D8) and what the owner sets up once before the first
release. Building and testing need none of this: without the accounts below, the release workflow
builds everything and keeps it as a workflow artifact, but publishes nothing.

| SDK     | Published to                                                   | Installed with                                                                   |
| ------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Android | Maven Central, `com.adspherio:sdk`                             | `implementation("com.adspherio:sdk:1.0.0")`                                      |
| iOS     | The mirror repo `adspherio-ios` (SwiftPM and CocoaPods `:git`) | SwiftPM `https://github.com/adspherio/adspherio-ios`, or `pod 'Adspherio', :git` |

## One-time setup (owner)

Add secrets and variables in this repo under **Settings → Secrets and variables → Actions**. Never
put them in a file or a commit.

### The `sdk-release` environment (required reviewers)

Both release jobs run in the GitHub environment `sdk-release` and only from `main`. Set it up once:

1. **Settings → Environments → New environment** `sdk-release`.
2. Tick **Required reviewers** and add yourself (and anyone else allowed to release). Tick
   **Prevent self-review** if more than one person can approve.
3. Under **Deployment branches and tags** choose **Selected branches and tags** and add `main`.
4. Optional but safer: add the Maven Central, signing and mirror secrets below as **environment
   secrets** of `sdk-release` instead of repository secrets, so only an approved release run can
   read them.

Each run then waits for an approval in the run's page before it starts. The Maven Central and
signing secrets are given only to the steps that stage and upload the bundle, never to the tests.

### Android: Maven Central

1. Create an account at the [Sonatype Central Portal](https://central.sonatype.com).
2. **Namespaces → Add namespace** `com.adspherio`. The portal shows a verification key; add it as a
   DNS TXT record on `adspherio.com`, then press **Verify**. The record can be removed after.
3. **Account → Generate User Token**. Save the two values as the secrets
   `MAVEN_CENTRAL_USERNAME` (token username) and `MAVEN_CENTRAL_PASSWORD` (token password).
4. Make a signing key (Maven Central needs every file signed):

   ```sh
   gpg --full-generate-key                      # RSA 4096, name "Adspherio", a strong passphrase
   gpg --list-secret-keys --keyid-format long   # note the key id after "rsa4096/"
   gpg --keyserver keys.openpgp.org --send-keys <KEY_ID>
   gpg --export-secret-keys --armor <KEY_ID>    # the whole output, BEGIN to END lines
   ```

   Confirm the email that keys.openpgp.org sends (Central checks the public key there). Save the
   exported block as the secret `SIGNING_IN_MEMORY_KEY` and the passphrase as
   `SIGNING_IN_MEMORY_KEY_PASSWORD`. Keep a backup of the key somewhere safe and offline: later
   releases must be signed with a key that is published, and losing it means making a new one.

The workflow publishes only when all four secrets are set.

### iOS: the mirror repo

SwiftPM needs `Package.swift` at the root of a repository and plain semver tags, so the iOS SDK is
released into its own repo.

1. Create a **public, empty** repository `adspherio-ios` (no README, licence or `.gitignore`;
   default branch `main`). Put it under an `adspherio` organisation if possible: the SwiftPM URL
   is permanent once apps use it. If it lives elsewhere, change the URL in
   `SDK_DISTRIBUTION.swiftPackageUrl` (packages/shared), `sdks/ios/Adspherio.podspec` and
   `sdks/ios/README.md` before the first release.
2. Make a deploy key on your own computer:

   ```sh
   ssh-keygen -t ed25519 -C "adspherio-ios release" -N "" -f adspherio-ios-deploy
   ```

   In the mirror repo, **Settings → Deploy keys → Add deploy key**: paste
   `adspherio-ios-deploy.pub` and tick **Allow write access**.

3. In this repo add the secret `IOS_MIRROR_DEPLOY_KEY` (the content of `adspherio-ios-deploy`, the
   private file) and the **variable** `IOS_MIRROR_REPO`, for example `adspherio/adspherio-ios`.
   Then delete both key files from your computer.

The workflow pushes to the mirror only when the secret and the variable are both set.

### Optional

- **Google Play SDK Console** ([play.google.com/sdk-console](https://play.google.com/sdk-console)):
  register `com.adspherio:sdk` so it shows in the Google Play SDK Index and Play can show SDK
  warnings to publishers.
- **CocoaPods trunk**: trunk becomes read-only in December 2026. Only if it still accepts new pods,
  `pod trunk register` and `pod trunk push Adspherio.podspec` from the mirror after a release.
  Without it, apps use `pod 'Adspherio', :git => '…/adspherio-ios.git', :tag => '1.0.0'`.
- Play and Apple developer accounts are **not** needed: the sample apps are not published.

## Each release

1. On a branch: set the new version in `sdks/android/adspherio/build.gradle.kts` (`sdkVersion`),
   `sdks/ios/Adspherio.podspec` (`s.version`), `sdks/ios/Sources/Adspherio/Adspherio.swift`
   (`sdkVersion`) and `SDK_VERSIONS` in `packages/shared/src/constants/apps.ts` (both SDKs keep
   the same version, D3). Move the `Unreleased` notes in both `CHANGELOG.md` files under the new
   version with today's date. Merge to `main` with CI green.
2. **Actions → SDK release → Run workflow** on `main` (from another branch the jobs are skipped): pick `android`, `ios` or `both` and type the
   version (for example `1.0.1`). The workflow stops when the version differs from the code, or
   when the release tag exists already. Approve the run under **Review deployments** (environment
   `sdk-release`).
3. Android: the workflow runs the tests, the API check and the size check, stages the signed
   bundle as the artifact `android-sdk-<version>`, uploads it to the Central Portal and tags this
   repo `sdk-android-v<version>`. Open **Central Portal → Deployments**, check the deployment and
   press **Publish**. It shows on Maven Central within about 30 minutes.
4. iOS: the workflow splits `sdks/ios` (`git subtree split`), keeps the split as the artifact
   `ios-sdk-<version>` (a git bundle and a `.tar.gz`), pushes it to the mirror's `main`, tags the
   mirror `<version>` and tags this repo `sdk-ios-v<version>`.
5. Check from a new Android Studio and Xcode project with the install lines in
   `sdks/android/README.md` and `sdks/ios/README.md`: a test ad shows with the public test ids.

Without the secrets, steps 3 and 4 stop after the artifact: download it from the run's summary page
to look at exactly what would have been published.

A published version can never be changed or removed from Maven Central, and SwiftPM caches tags:
fix a bad release with a new patch version.

## Locally

```sh
cd sdks/android && ./gradlew :adspherio:publishToMavenLocal   # unsigned, into ~/.m2
```

The iOS SDK needs no local publishing step: an app can add `sdks/ios` as a local Swift package.
