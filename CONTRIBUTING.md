# Contributing to corisco-android-app

## Building and checking

See [README.md](README.md) for the Android/Expo setup, then:

```bash
npm ci
npx tsc --noEmit
```

CI runs the same typecheck on every PR.

## Relationship to the firmware

The app talks to the device over a BLE protocol defined in
[corisco-firmware](https://github.com/corisco-wallet/corisco-firmware)
(`corisco-protocol`). `src/postcard.ts` and `src/ble-uuids.ts` are
hand-written mirrors of it; postcard encodes enum variants by declaration
order, so a mismatch fails silently on the wire.

The app and the firmware are merged and released separately, and users update
them at different times, so every app version has to work with every firmware
version. The firmware only appends messages and never changes one. When the app
uses a new message, it needs a fallback for devices that answer `Error`.

`tests/firmware-vectors.json` is a copy of the firmware's
`protocol/vectors.json`: the exact bytes for every `Request`/`Response`
variant, generated from the real Rust types. The contract tests
(`tests/contract.test.ts`) check `postcard.ts` and the UUIDs against it, and CI
runs them on every PR.

Update the copy when the app starts using a new message. It only has to be on
the firmware's `main`, not in a release:

```bash
curl -fsSL -o tests/firmware-vectors.json https://raw.githubusercontent.com/corisco-wallet/corisco-firmware/main/protocol/vectors.json
npm test
```

Append new variants in the same relative position in `postcard.ts` until the
tests pass.

Settings and About offer a firmware update when the device is older than the
firmware's latest GitHub release. The app asks GitHub when Settings opens, so a
firmware release needs no change here. A release with a newer `PROTOCOL_VERSION`
than the app supports isn't offered, because the app would refuse the device.

## Releases

Automated by [release-please](https://github.com/googleapis/release-please)
(release-plz only supports Rust). On every push to `main` it opens/updates a
release PR that bumps `version` in `package.json` and `app.json` and updates
`CHANGELOG.md`, from the commit messages below. Merging it tags `vX.Y.Z` and
creates the GitHub Release. Uses the `RELEASE_PLZ_TOKEN` secret so the PR
and tag trigger CI. After the tag is created, a second job builds a release
APK (`expo prebuild` + Gradle on the runner), signs it with the release
keystore and attaches `corisco-android-app-vX.Y.Z.apk` to the GitHub
Release. It needs these repo secrets: `ANDROID_KEYSTORE_BASE64` (the
keystore, base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD`. To create the keystore:

```bash
keytool -genkeypair -v -keystore release.keystore -alias corisco \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.keystore   # -> ANDROID_KEYSTORE_BASE64
```

Keep the keystore and passwords backed up: losing them means installed apps
can't be updated by a build signed with a new key.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `feat:`,
`fix:`, `docs:`, `ci:`, `chore:`, ... (`feat` bumps minor, `fix` patch). No `Co-Authored-By` trailers.
