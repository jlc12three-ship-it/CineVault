CineVault 35MM Desktop 0.24.0

Windows x64 installation
Run the versioned CineVault setup file. The installer includes Electron, MPV
and the standalone Ollama runtime, including NVIDIA CUDA libraries. You do
not need to install Node.js, MPV or Ollama separately. CineVault downloads
Qwen 2.5 7B on the first AI request and stores it with app data. An internet
connection is needed for this download. GPU use depends on compatible
hardware and NVIDIA drivers.

Select your Films folder in Settings. TMDB requires your own API key.
Browser data is stored separately from the desktop app.

Updates
Install a newer setup file over the existing app to keep settings and data.
To use Updates > Check for Updates inside CineVault, start the app with a
read-only GitHub token for the private CineVault repository in GH_TOKEN.
Store the token outside the source and installer. In-app updates use the
installer, blockmap and latest.yml from GitHub Releases.

Windows builds
Run npm ci --ignore-scripts, then scripts/fetch-runtime.ps1 in PowerShell,
then npm run build. The build output is in dist. The Windows workflow builds and smoke-tests the installer. A new version
on main or a matching version tag publishes the installer and updater
metadata to the private GitHub Releases page.

Bundled software
Ollama v0.40.21: https://github.com/ollama/ollama/tree/v0.40.21
MPV Windows build: https://github.com/shinchiro/mpv-winbuild-cmake/tree/20261210
Electron: https://github.com/electron/electron/tree/v39.0.0
