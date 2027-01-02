[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Start', 'Stop', 'WaitStopped', 'Remove', 'Run')][string]$Mode,
    [string]$InstallExe,
    [string]$DataDirectory
)
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$taskName = 'CineVaultStreaming-' + $sid
$runtime = Join-Path $PSScriptRoot 'runtime'
$hostExe = Join-Path $runtime 'CineVaultStreamingHost.exe'

function Quote-Argument([string]$value) { '"' + $value + '"' }

function Copy-RuntimeFile([string]$source, [string]$destination) {
    if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Force }
    try { $null = New-Item -ItemType HardLink -Path $destination -Target $source }
    catch { Copy-Item -LiteralPath $source -Destination $destination }
}

function Get-StreamingWorker {
    Get-Process -Name CineVaultStreamingHost -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $hostExe }
}

function Wait-StreamingWorker {
    $deadline = (Get-Date).AddSeconds(10)
    while (Get-StreamingWorker) {
        if ((Get-Date) -ge $deadline) { throw 'The previous CineVault streaming worker has not exited.' }
        Start-Sleep -Milliseconds 250
    }
}

switch ($Mode) {
    'Start' { Start-ScheduledTask -TaskName $taskName }
    'WaitStopped' {
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue).State -eq 'Running') {
            if ((Get-Date) -ge $deadline) { throw 'CineVault startup host has not exited.' }
            Start-Sleep -Milliseconds 250
        }
        Wait-StreamingWorker
    }
    { $_ -in @('Stop', 'Remove') } {
        if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
            if ($Mode -eq 'Remove') { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
        }
    }
    'Run' {
        $install = Split-Path -Parent $InstallExe
        $resources = Join-Path $install 'resources'
        $archive = Join-Path $resources 'app.asar'
        $ffmpeg = Join-Path $resources 'runtime\ffmpeg\ffmpeg.exe'
        $config = Join-Path $DataDirectory 'boot-streaming.json'
        $log = Join-Path $DataDirectory 'boot-streaming.log'
        $workerLog = Join-Path $DataDirectory 'boot-streaming-worker.log'
        $payload = Join-Path $runtime 'app.asar'
        $runner = Join-Path $runtime 'boot-runner.cjs'
        if (Test-Path -LiteralPath $log) {
            if ((Get-Item -LiteralPath $log).Length -gt 1MB) {
                Move-Item -LiteralPath $log -Destination ($log + '.previous') -Force
            }
        }
        try {
            if (!(Test-Path -LiteralPath $config -PathType Leaf)) { exit 0 }
            if (!(Get-Content -LiteralPath $config -Raw | ConvertFrom-Json).enabled) { exit 0 }
            Wait-StreamingWorker
            $null = New-Item -ItemType Directory -Path $runtime -Force
            $env:ELECTRON_RUN_AS_NODE = '1'
            $env:ELECTRON_NO_ATTACH_CONSOLE = '1'
            Remove-Item Env:\ELECTRON_NO_ASAR,Env:\NODE_OPTIONS,Env:\NODE_PATH -ErrorAction SilentlyContinue

            # Runtime files stay in place while the installed app archive updates.
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'boot-runner.cjs') -Destination $runner -Force
            Copy-RuntimeFile $InstallExe $hostExe
            Get-ChildItem -LiteralPath $install -File | Where-Object {
                $_.Extension -in '.dll', '.pak', '.dat', '.bin'
            } | ForEach-Object { Copy-RuntimeFile $_.FullName (Join-Path $runtime $_.Name) }
            $arguments = @((Quote-Argument $runner), (Quote-Argument $DataDirectory), (Quote-Argument $ffmpeg), "$PID")

            while ((Test-Path -LiteralPath $InstallExe -PathType Leaf) -and (Test-Path -LiteralPath $config -PathType Leaf)) {
                $updated = Get-Item -LiteralPath $archive
                $identity = "$($updated.Length):$($updated.LastWriteTimeUtc.Ticks)"
                Copy-Item -LiteralPath $archive -Destination $payload -Force
                $worker = Start-Process -FilePath $hostExe -ArgumentList $arguments -WorkingDirectory $runtime `
                    -WindowStyle Hidden -RedirectStandardError $workerLog -PassThru
                try {
                    while (!$worker.WaitForExit(2500)) {
                        if (!(Test-Path -LiteralPath $InstallExe -PathType Leaf)) { exit 0 }
                        $next = Get-Item -LiteralPath $archive -ErrorAction SilentlyContinue
                        if ($next -and "$($next.Length):$($next.LastWriteTimeUtc.Ticks)" -ne $identity) { break }
                    }
                    if ($worker.HasExited) {
                        $status = $worker.ExitCode
                        if ($status) { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) Streaming host exited with code $status." }
                        exit $status
                    }
                } finally {
                    if (!$worker.HasExited) { $worker.Kill() }
                    $worker.WaitForExit()
                    $worker.Dispose()
                }
            }
        } catch {
            Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $($_.Exception.Message)"
            throw
        }
    }
}
