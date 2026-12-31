# P-Stream Android

P-Stream on phones, tablets, Android TV and Fire TV, with a native player,
offline downloads, Cast and Warp.

The app finds the current P-Stream address automatically. Changes to the site
appear without reinstalling the app.

## Install

Download the latest `.apk` from
[Releases](https://codeberg.org/pee/android/releases) and open it. Android asks
once to allow installs from your browser or file manager.

- **Phone or tablet**: Android 7.0 or newer.
- **Android TV and Fire TV**: Android 7.0 or Fire OS 6 or newer, with an Android
  System WebView newer than Chrome 90.

To update, open **Settings → Application** and press **Check for updates**. An
update installs only when it is signed with the same key as the app on your
device.

## Features

- **Player**: video plays natively under the site's own controls, with
  picture-in-picture, background playback and lock screen controls.
- **Downloads**: kept in the app and played without a connection.
- **Source checks**: a source's browser verification first runs quietly, then
  opens over the app if it needs input. Close it to cancel.
- **Cast**: on phones with Google Play services.
- **Warp**: sends only this app's traffic through Cloudflare when your provider
  blocks P-Stream. Android asks once to allow it, since it runs as a VPN.
  While active, it replaces any other Android VPN.
- **Television**: in **Settings → Application**, press **Pair** on the
  television and enter its code on your phone or in the desktop app. The
  television signs in with your account, and **Play on television** in
  the player sends what you are watching to it.

Remote and D-pad navigation are available only in P-Stream's TV interface,
not on phones or tablets.

Without a connection, the app opens your downloads. Saved audio and subtitles
remain available, including subtitle selection and delay. Uninstalling the
app removes its data and downloads.

## Build

Requires the Android SDK platform 36 and JDK 17 or newer. Set `ANDROID_HOME`,
or put `sdk.dir=/path/to/sdk` in `local.properties`.

```bash
./gradlew :app:assembleDebug      # debug build
./gradlew :app:assembleRelease    # minified release build
```

APKs land in `app/build/outputs/apk/`. They are signed with your debug key
unless `PSTREAM_SIGNING_KEYSTORE` and `PSTREAM_SIGNING_PASSWORD` name your own
key (alias `pstream`).

`gradle.properties` names the site (`pstream.site`) and the page that holds its
current address (`pstream.rentry`).

The interface and its logic are the site's, apart from the bundled offline
page. Source requests run from your device; providers can see your public IP.
The bridge accepts requests only from the site's origin. This repository
contains no scrapers.

## License

[GPL-3.0](https://codeberg.org/pee/android/src/branch/main/LICENSE)
