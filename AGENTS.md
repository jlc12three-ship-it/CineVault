# Desktop engineering standard

Install once. Update automatically thereafter. Follow this project's release checks, access controls, signing requirements and promotion process throughout.

## Windows installation and launcher

- Offer one graphical Setup.exe with destination selection, desktop shortcuts and clear progress and recovery options. Keep command windows and manual file operations out of normal use.
- Use the approved universal launcher design. Give cinematic product artwork 40% of the window and a dark, branded control area the other 60%. Use sharp typography, restrained accents, clear status and controls that work across display sizes and DPI settings.
- Keep startup responsive. Preserve the product's identity and measure launch time, resource use and responsiveness as the product grows.

## Updates and recovery

- On launch, automatically check the authorised GitHub channel, download, verify and safely apply updates to the product and launcher. Provide a visible Check for updates action and an offline path to the last working version.
- Prefer incremental patches and reuse validated local assets. Never require a fresh install for a routine update. Check the package identity, version, compatibility, size and integrity before activation. Preserve established signature checks.
- Stage changes separately. Keep the previous working release for rollback, recover from interrupted updates and verify a successful start before accepting the new version. Protect saves, preferences, projects, recovery files and other user data through upgrade and rollback.

## Verification and publication

- Test a clean Windows install, desktop shortcut, startup and manual checks, upgrade from a supported prior build, launcher replacement, offline startup, interrupted and corrupt transfers, rollback, data preservation and core functionality. Check scaling, input and visual quality. Report simulated checks separately from actual Windows and engine tests.
- Increment the version for releases. Publish completed, tested patches through the existing authorised GitHub update channel after the project's release checks pass. Preserve public and private boundaries. Keep secrets and private assets out of public commits, logs and packages.
- Read back the live version, manifest and package, verify their agreement and confirm an existing installation can discover the update. Retain the previous working version. State what is untested and what failed. Never call an unpublished patch complete.

## Games only

Follow the approved studio developer panel reference. Use a native, high-definition right sidebar with the game visible behind it, fixed header and footer, scrollable categories, live diagnostics and product-specific controls. F1 opens and closes it, F2 toggles compact diagnostics and Escape resumes play. Support mouse and keyboard, restore gameplay input on close, persist tuning and provide safe reset. Keep developer features out of public shipping builds.
