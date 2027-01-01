# CineVault TV store release

The TV app connects to the desktop CineVault server on the viewer’s home network. Check installation and first pairing with a fresh profile, reopen the app, browse with a D-pad, play a local film and check reconnect behaviour when the PC goes offline and comes back.

## Android TV and Google TV

The existing Android TV launcher target, 320×180 banner and desktop-derived version code are shared by both builds. The GitHub preview APK remains a test build. Prepare the Play Console release as a signed app bundle.

In a build environment with Android SDK 35, Gradle and the four signing inputs supplied by secret storage, run:

```sh
gradle -p companion/android bundleRelease -PcinevaultStoreRelease
```

The output is `companion/android/app/build/outputs/bundle/release/app-release.aab`. The upload keystore belongs outside the repository. The build reads its path, password, alias and key password from `CINEVAULT_ANDROID_KEYSTORE`, `CINEVAULT_ANDROID_STORE_PASSWORD`, `CINEVAULT_ANDROID_KEY_ALIAS` and `CINEVAULT_ANDROID_KEY_PASSWORD`.

Use a TV virtual device in Android Studio for repeatable native-wrapper and D-pad tests. Submit the release bundle, TV screenshots, banner and listing through Play Console. Describe the companion’s local-PC requirement in the listing and document an accessible test path for reviewers.

[Google Play Android TV distribution](https://developer.android.com/training/tv/publishing/distribute)

## LG webOS

Build the IPK with `scripts/package-webos.sh`. The file includes the CineVault launcher and its local discovery service. The LG Simulator is useful for the launcher and remote control layout. Verify discovery, pairing, actual media formats and resume behaviour on an LG TV before submission.

Upload the reviewed IPK, 16:9 TV screenshots, the self-checklist and the UX scenario through LG Seller Lounge. Give reviewers a way to exercise the local-PC pairing and playback flow.

[LG webOS Simulator](https://webostv.developer.lge.com/develop/tools/simulator-introduction) · [LG app approval](https://webostv.developer.lge.com/distribute/app-approval-process)

## Fast layout checks

In Astropatch, open **CineVault → Preview** while CineVault’s desktop streaming server is running. Choose a phone layout or a 720p, 1080p or 4K TV viewport. The preview uses CineVault’s existing companion pages. Use arrow keys, Enter and Esc in TV mode.
