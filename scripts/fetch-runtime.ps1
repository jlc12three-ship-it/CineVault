$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$root = (Get-Location).Path
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ('cinevault-' + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $temp | Out-Null
function Get-VerifiedAsset($url, $file, $sha256) {
    curl.exe --fail --location --silent --show-error --retry 2 --output $file $url
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $url" }
    if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $sha256) {
        throw "SHA-256 mismatch: $file"
    }
}
try {
    Push-Location $temp
    try {
        Get-VerifiedAsset 'https://github.com/ollama/ollama/releases/download/v0.40.21/ollama-windows-amd64.zip' 'ollama.zip' 'fa72024c5efea1161a595d09838e045f2a100feb8ab0c01f4d5b3c9d92c64130'
        Get-VerifiedAsset 'https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261210/mpv-x86_64-20261210-git-afd386480c.7z' 'mpv.7z' 'f91b579ecbbf620c7dcd4de100e5a79589fb5ea224e9d2e95c78c792d5eea63a'
        Expand-Archive 'ollama.zip' 'runtime/ollama'
        & (Join-Path $root 'node_modules/7zip-bin/win/x64/7za.exe') x 'mpv.7z' '-oruntime/mpv' -y
        if ($LASTEXITCODE -ne 0) { throw 'MPV extraction failed.' }
        if (!(Test-Path 'runtime/ollama/ollama.exe') -or !(Test-Path 'runtime/mpv/mpv.exe')) {
            throw 'Bundled executables are missing.'
        }
    } finally {
        Pop-Location
    }
    if (Test-Path 'runtime') { Remove-Item 'runtime' -Recurse -Force }
    Move-Item (Join-Path $temp 'runtime') (Join-Path $root 'runtime')
} finally {
    Remove-Item $temp -Recurse -Force
}
