!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "Welcome to CineVault 35MM"
  !define MUI_WELCOMEPAGE_TEXT "Install CineVault, its film player, and local AI engine.$\r$\n$\r$\nWhen CineVault opens, choose your appearance and Films folder to start your first scan."
  !insertmacro MUI_PAGE_WELCOME
!macroend
