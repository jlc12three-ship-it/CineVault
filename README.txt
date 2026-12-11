CineVault 35MM Desktop

Windows x64 installation
Run the versioned CineVault setup file. The installer includes Electron, MPV
and the standalone Ollama runtime, including NVIDIA CUDA libraries. You do
not need to install Node.js, MPV or Ollama separately. CineVault downloads
Qwen 2.5 7B on the first AI request and stores it with app data. An internet
connection is needed for this download. GPU use depends on compatible
hardware and NVIDIA drivers.

On first launch, choose a theme and Films folder. CineVault scans that folder
before opening your library. Artwork loads as titles are matched with TMDB.
Release builds can bundle a default TMDB credential from the repository's
CINEVAULT_TMDB_KEY Actions secret. Only use an application credential intended
for distribution, since packaged desktop resources can be read by users.
Without that build setting, enter a TMDB credential in Settings.
Browser data is stored separately from the desktop app.

Updates
Install a newer setup file over the existing app to keep settings and data.
Open Updates > Check for Updates and connect once with a fine-grained GitHub
token scoped to the private CineVault repository with Contents: Read-only.
Windows encrypts the saved credential. Compatible releases replace only the
app archive and retain your installed Electron, MPV and Ollama runtimes.
A runtime change requires the full setup file. A read-only GH_TOKEN also works
for testing from a terminal.

Windows builds
Run npm ci --ignore-scripts, then scripts/fetch-runtime.ps1 in PowerShell,
then npm run build. The build output is in dist. A matching version tag
(such as v0.24.0) triggers the release workflow, which builds, smoke-tests
and publishes the installer and updater metadata.

Bundled software
Ollama v0.40.21: https://github.com/ollama/ollama/tree/v0.40.21
MPV Windows build: https://github.com/shinchiro/mpv-winbuild-cmake/tree/20261210
Electron: https://github.com/electron/electron/tree/v39.0.0
