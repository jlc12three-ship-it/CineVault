$ErrorActionPreference = 'Stop'
$exe = $env:CINEVAULT_UPDATE_EXE
$source = $env:CINEVAULT_UPDATE_SOURCE
$expected = $env:CINEVAULT_UPDATE_HASH
$target = Join-Path (Split-Path -Parent $exe) 'resources\app.asar'
$staging = "$target.update"
$failure = Join-Path (Split-Path -Parent $source) 'install-error.txt'
try {
    $parent = Get-Process -Id ([int]$env:CINEVAULT_UPDATE_PID) -ErrorAction SilentlyContinue
    if ($parent -and !$parent.WaitForExit(30000)) { throw 'CineVault took too long to exit.' }
    Copy-Item -LiteralPath $source -Destination $staging -Force
    $actual = (Get-FileHash -LiteralPath $staging -Algorithm SHA256).Hash
    if ($actual -ne $expected) { throw 'The update failed its integrity check.' }
    $backup = "$target.previous"
    [IO.File]::Replace($staging, $target, $backup)
    Remove-Item -LiteralPath $backup -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $source -ErrorAction SilentlyContinue
} catch {
    Set-Content -LiteralPath $failure -Value $_.Exception.Message
} finally {
    Remove-Item -LiteralPath $staging -ErrorAction SilentlyContinue
    Start-Process -FilePath $exe
}
