!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "Welcome to CineVault"
  !define MUI_WELCOMEPAGE_TEXT "Install CineVault, its film player, and local AI engine.$\r$\n$\r$\nWhen CineVault opens, choose your appearance and Films folder to start your first scan."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "CineVaultStreaming"
    ExecWait `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$task = 'CineVaultStreaming-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; Unregister-ScheduledTask -TaskName $$task -Confirm:$$false -ErrorAction SilentlyContinue; Get-NetFirewallRule -Name ($$task + '-TCP'),($$task + '-UDP') -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue"`
  ${endIf}
!macroend
