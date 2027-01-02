[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^S-1-5-21-(\d+-){3}\d+$')][string]$OwnerSid,
    [Parameter(Mandatory)][string]$InstallExe,
    [Parameter(Mandatory)][string]$DataDirectory,
    [Parameter(Mandatory)][string]$RunnerScript
)
$ErrorActionPreference = 'Stop'
foreach ($file in $InstallExe, $DataDirectory, $RunnerScript) {
    if ($file -notmatch '^[A-Z]:\\[^"\r\n]+$' -or !(Test-Path -LiteralPath $file)) {
        throw 'CineVault startup streaming requires local Windows paths.'
    }
}
function Quote-Argument([string]$value) { '"' + $value + '"' }
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-WindowStyle', 'Hidden', '-File', (Quote-Argument $RunnerScript),
    '-Mode', 'Run', '-InstallExe', (Quote-Argument $InstallExe), '-DataDirectory', (Quote-Argument $DataDirectory))
$action = New-ScheduledTaskAction -Execute $ps -Argument ($arguments -join ' ') -WorkingDirectory (Split-Path -Parent $RunnerScript)
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId $OwnerSid -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
$taskName = 'CineVaultStreaming-' + $OwnerSid
$hostExe = Join-Path (Split-Path -Parent $RunnerScript) 'runtime\CineVaultStreamingHost.exe'
foreach ($protocol in 'TCP', 'UDP') {
    $name = "$taskName-$protocol"
    Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -Name $name -DisplayName "CineVault home streaming ($protocol)" -Direction Inbound `
        -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol $protocol -LocalPort 47831 -Program $hostExe | Out-Null
}
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description 'Start CineVault streaming before Windows sign-in.' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
