CineVault 35MM Desktop

Windows x64 installation
Run the versioned CineVault setup file. The installer includes Electron, MPV
and the standalone Ollama runtime, including NVIDIA CUDA libraries. You do
not need to install Node.js, MPV or Ollama separately. CineVault downloads
Qwen 2.5 7B on the first AI request and stores it with app data. An internet
connection is needed for this download. GPU use depends on compatible
hardware and NVIDIA drivers.

On first launch, choose a theme and Films folder. CineVault scans that folder
before opening your library. To match artwork and metadata, save your TMDB
credential under Settings > Advanced > Metadata connection. CineVault keeps
the connection in local app data across routine updates.
Browser data is stored separately from the desktop app.

Updates
Use Check for updates in CineVault or launch it through Astropatch.
Public releases are available without a GitHub token. Compatible releases
replace only the app archive and retain your local data and installed runtimes.
When a release needs a different runtime, CineVault offers the full installer.

Windows builds
The Windows workflow builds, tests and publishes the installer and update
archive. For a local build, install the locked dependencies and Electron,
generate the installer artwork, fetch the Windows runtimes and run npm run
build. The build output is in dist. The Windows workflow shows the commands.

Bundled software
Ollama v0.40.21: https://github.com/ollama/ollama/tree/v0.40.21
MPV Windows build: https://github.com/shinchiro/mpv-winbuild-cmake/tree/20261210
Electron: https://github.com/electron/electron/tree/v39.0.0

Watching on phones and TVs over Wi-Fi
------------------------------------
Streaming starts when CineVault opens. In Settings > Mobile Streaming, find the
address and pairing code. Open the address in Safari on iPhone, Chrome on Android,
or a compatible smart-TV browser. Enter the code once on each device. Add the
page to your phone's home screen or bookmark it on your TV for future use.
The QR code is also available in Settings. If Windows asks about firewall access,
allow Private networks. Stop streaming disables startup until you start it again.
Keep the PC awake. To stream before Windows sign-in, enable Stream before
Windows sign-in in Settings > Phone & TV streaming and approve Windows Setup's
prompt. Choose local drives that are unlocked and accessible at startup. The
normal tray mode still supports starting at sign-in. Stop streaming in Settings
to turn off the startup host.

CineVault plays compatible files directly and prepares an H.264/AAC stream for
other videos. Conversion runs on the PC for one title at a time. Your phone can
seek through the portion already prepared. The first mobile conversion update
requires the full Windows installer to add the FFmpeg runtime.

Windows runtime build: https://github.com/GyanD/codexffmpeg/releases/tag/9.1
FFmpeg upstream source: https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz


The Android TV, Google TV and LG webOS apps remember the paired PC when its
address changes. Open the current TV app once while connected to register the
TV. For LG, install the current IPK over the existing app while the old PC
address is still reachable. Older Android TV preview builds can have different
signatures. If Android requires a clean install, pair that new install once.
Plain TV browser bookmarks still point to a specific address.
