# CineVault Windows infrastructure audit

## Baseline and preservation

The latest published Windows release is [0.24.97](https://github.com/jlc12three-ship-it/CineVault/releases/tag/v0.24.97). Its tag and the checkpoint branch `oddworks/cinevault-v0.24.97-checkpoint` point to commit `7599b9ed60dca888b341c92c2920b2a5a49099e1`. Release 0.24.96 and its tagged source remain available as a fallback. Both versions have a successful Windows workflow recorded. Make infrastructure changes on the reset branch and keep the published versions available throughout validation.

CineVault's standard Windows installation is per-user under `%LOCALAPPDATA%\Programs\CineVault`. The NSIS setup supports a custom destination. The installed app uses Electron's user-data directory, normally `%APPDATA%\CineVault` on Windows. The specific installation path and active profile on the end-user PC still need to be checked.

Keep the app closed while backing up the complete user-data directory. This preserves the Chromium Local Storage and IndexedDB alongside CineVault's own files. The in-app library export covers the catalogue, metadata and its default viewer collections but does not replace this complete backup. Preserve the existing executable and release while preparing an upgrade, and never use the media folder as an installation or repair target.

| Data | Location or owner |
| --- | --- |
| Media | Original user-selected movie, TV and miscellaneous folders |
| Library roots | `film-folder.json` and desktop browser storage |
| Desktop library, metadata, artwork, preferences and collections | Electron Local Storage and IndexedDB under user data |
| Household profiles and viewing history | `household-profiles.json`, `viewing-state.json`, and `viewing-state-<profile>.json` |
| LAN device pairing | `mobile-stream-key` under user data and browser-side client state on each device |
| AI model | `models` under user data |
| Legacy GitHub update token | Windows-encrypted `updates/github-token.dat`; keep with the same Windows profile |
| Update logs | `updates/install-log.txt`, `updates/helper-launch.log`, `updates/install-error.txt` |
| Previous application archive | `resources/app.asar.previous` after a successful small update |

Retain the install path and the user-data directory when testing a rollback. Restore a matching app/runtime version together. A copy of user data captured before a release is the recovery source if a subsequent version migrates that data. Avoid restoring over a newer profile before retaining both copies.

## Existing architecture

- Electron 39 on Windows x64 hosts the catalogue, profile and settings UI. The Electron main process owns file access, MPV playback, FFmpeg conversion and dialogue indexing, the local Ollama process and the built-in LAN streaming server. The Android and webOS packages are separate companions.
- Electron Builder 26 generates a single graphical NSIS setup, shortcuts, a blockmap and `latest.yml`. The Windows shortcut starts CineVault itself. The Threshold-style launcher and a standalone recovery entry point are pending.
- The packaged runtime includes MPV, FFmpeg and Ollama with GPU libraries. Electron is included in the installer. The build script pins the three external runtime archives and checks their SHA-256 values before unpacking. NVIDIA acceleration depends on suitable Windows drivers. The optional Qwen 2.5 7B model is downloaded on first AI use and persists under user data. Local media playback and local search must remain available without it.
- TMDB supports metadata and artwork via a user-supplied credential. The repository includes a legacy build-time TMDB configuration script. The inspected release workflow does not run it, and its output is absent from the Electron packaging allow-list. Keep private secrets outside the installer. The app also uses public artwork and trailer endpoints, and serves local companion playback using a pairing code.
- The lockfile includes Electron Updater, while the desktop application uses its own update handlers. Its runtime compatibility ID is derived from the Electron version and runtime and install scripts. Builder's generic updater metadata is also published. Establish which legacy installs actually use it before removing either dependency or release assets.

## Update findings

The public GitHub release publishes a versioned setup, matching differential blockmap, `latest.yml`, an application archive and `cinevault-app-update.json`. GitHub records a 1,723,332,833-byte setup and a 37,793,658-byte application archive for 0.24.97. A compatible application-only update uses the smaller archive. A changed runtime signature or missing FFmpeg can still require the full setup. The compatibility bridge for 0.24.82 documents a historical runtime transition.

The current updater starts discovery about three seconds after the desktop renderer initialises, downloads a suitable asset, and prompts for installation. This accounts for seeing a downloaded update without an automatic restart. The installed helper checks the staged and installed archive digests and can restore a damaged replacement. Its final launch is a process-start request, so a valid archive that crashes or hangs after launch does not trigger health-based rollback. Install failures require an explicit retry and leave a diagnostic marker. No unified startup/crash diagnostics or UI for independent repair was found in the inspected startup and installer paths.

The reset branch contains an initial updater change. It uses the public route first, retries with an existing credential only for GitHub rate limiting, verifies a cached update before reuse and verifies a full installer again before execution. Six regression tests cover these paths, corrupted downloads and offline discovery. The candidate workflow runs Windows QA on the reset branch and limits release publication to a pushed version tag.

## Windows validation

[0.24.97 Windows run](https://github.com/jlc12three-ship-it/CineVault/actions/runs/52448638638) records a successful default-path silent installation, visible app window, runtime smoke tests, rejection of a deliberately invalid staged archive, update/relaunch and preservation of a seeded Electron library. The archive-swap test uses a 0.24.37 fixture and calls the helper directly. It does not establish the graphical installer path, the user's launcher/shortcut flow, or update discovery and download against the live manifest. Existing tests also exercise search, playback, large-library navigation, profiles, media relocation, LAN streaming and subtitle search.

Remaining release checks include a clean interactive install, a custom path containing spaces, both shortcuts, normal exit, repeat launches, online and offline automatic update paths, interrupted and corrupted downloads, launch-health rollback, repair, uninstall/reinstall, an upgrade from the immediately preceding stable release and preservation of an actual Windows user profile. Validate the published manifests and whole-file checksums through the same public URLs used by an existing installation. The Windows runner and the end-user PC provide different coverage for graphics drivers, mapped media folders and existing installations.

## Reset-branch verification

The [reset-branch Windows run](https://github.com/jlc12three-ship-it/CineVault/actions/runs/52487673566) passed six new updater tests, the packaged runtime checks, installer startup and the successful and invalid archive update scenarios. The release job was skipped for this branch. These tests used a Windows CI runner and a seeded test profile.

The [live GitHub audit](https://github.com/jlc12three-ship-it/CineVault/actions/runs/52488939355) downloaded both 0.24.97 manifests and the 37,793,658-byte application archive and verified their published digests. It checked the setup URL and reported size using an HTTP HEAD request. It also exercised the published 0.24.96 updater with a temporary profile and the real public feed. The updater selected the 0.24.97 small update. This checks discovery independently of the Windows helper install/relaunch test.

## Next infrastructure changes

Use an independent branded launcher with a verified release manifest and a separate recovery path. Keep version and health state with installed binaries and keep user media, preferences, profiles and models in their existing directories. Stage and verify changes before switching versions. Keep the previous working app and launcher until the candidate records a healthy launch. Retain a working offline launch path when GitHub is unavailable. Make logs and repair available even when Electron cannot start. Validate using a Windows candidate build before promoting a release.
