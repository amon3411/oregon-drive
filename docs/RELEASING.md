# Releasing

Pushes to `main` build and sign an APK but **do not publish** anything. Each build is kept as a workflow artifact.

## Publish an update (what Obtainium installs)
1. GitHub repo > **Actions** > **Android APK** > **Run workflow**.
2. Tick **Publish a GitHub release**, then **Run workflow**.
3. A release `v0.2.<build number>` appears. Obtainium (and Android's version check) sees the higher build number.

## One-time setup
- Repository secret `KEYSTORE_PASSWORD` = the passphrase for `signing/release.jks.enc` (Settings > Secrets and variables > Actions).
- The encrypted key in `signing/` must never change. Every release must be signed with the same key or Android will refuse to update the installed app.
- Keep a private backup of the passphrase. If both it and the key are lost, you'd have to uninstall and reinstall the app once.

## Versions
`versionCode` = the workflow run number and `versionName` = `0.2.<run number>` (see `.github/workflows/android.yml`). Bump the `0.2` part there for bigger releases.
