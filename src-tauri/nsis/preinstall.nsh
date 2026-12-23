!macro NSIS_HOOK_PREINSTALL
  ; Remove the previous all2uri installation before installing NodeSift.
  ; Tauri's silent uninstaller leaves the old app data directory in place;
  ; the application migrates its contents on first launch.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\all2uri" "UninstallString"
  ${If} $0 == ""
    ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\all2uri" "UninstallString"
  ${EndIf}
  ${If} $0 != ""
    ExecWait '$0 /S'
  ${EndIf}
!macroend
