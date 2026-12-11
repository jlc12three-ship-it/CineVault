$ErrorActionPreference = 'Stop'
$exe = $env:CINEVAULT_UPDATE_EXE
$source = $env:CINEVAULT_UPDATE_SOURCE
$expected = $env:CINEVAULT_UPDATE_HASH
$target = Join-Path (Split-Path -Parent $exe) 'resources\app.asar'
$staging = "$target.update"
$backup = "$target.previous"
$dir = Split-Path -Parent $source
$failure = Join-Path $dir 'install-error.txt'
$log = Join-Path $dir 'install-log.txt'
function Log($message) { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $message" }
try {
    Log 'Update helper started'
    $parent = Get-Process -Id ([int]$env:CINEVAULT_UPDATE_PID) -ErrorAction SilentlyContinue
    if ($parent -and !$parent.WaitForExit(60000)) { throw 'CineVault took too long to exit.' }
    Copy-Item -LiteralPath $source -Destination $staging -Force
    if ((Get-FileHash -LiteralPath $staging -Algorithm SHA256).Hash -ne $expected) { throw 'Staged update hash mismatch.' }
    $applied = $false
    for ($attempt = 1; $attempt -le 30; $attempt++) {
        try {
            if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
            [IO.File]::Replace($staging, $target, $backup)
            $applied = $true
            break
        } catch {
            Log "Replacement attempt ${attempt}: $($_.Exception.Message)"
            Start-Sleep -Seconds 2
        }
    }
    if (!$applied) { throw 'Could not replace application archive after 30 attempts.' }
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $expected) {
        [IO.File]::Replace($backup, $target, $null)
        throw 'Installed archive hash mismatch; original restored.'
    }
    Log 'Replacement verified'
    Remove-Item -LiteralPath $source -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $failure -ErrorAction SilentlyContinue
} catch {
    Log "ERROR: $($_.Exception.Message)"
    Set-Content -LiteralPath $failure -Value $_.Exception.Message
} finally {
    Remove-Item -LiteralPath $staging -ErrorAction SilentlyContinue
    try { Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe); Log 'Relaunch requested' }
    catch { Log "Relaunch failed: $($_.Exception.Message)"; Set-Content -LiteralPath $failure -Value $_.Exception.Message }
}
