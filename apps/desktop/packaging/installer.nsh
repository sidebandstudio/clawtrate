; Added to electron-builder's NSIS installer through `nsis.include` (config.ts).
;
; The installer keeps a copy of itself for an updater, at
; $LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}: installer.exe in a folder named
; after the package with "-updater". electron-builder's uninstaller removes the
; app, its shortcuts and its registry keys but not that copy. The app has no
; updater, so an uninstall that is not part of an update removes the copy and
; then its folder, if nothing else is in it.

; The folder, from the file's path; the build fails if electron-builder ever names the file otherwise.
!searchparse "${APP_INSTALLER_STORE_FILE}" "" CLAWTRATE_UPDATER_DIR "\installer.exe"

; Clawtrate's links: the scheme, CHAT_LINK_SCHEME in packages/core/src/chat-link.ts, opens the app
; with the command apps/desktop/src/main/links.ts reads, "<app>" -- "<link>": after `--` no part
; of a link is a switch. electron-builder registers protocols only in macOS's Info.plist, so the
; installer writes the key, for this user or for every user as the install is; an update writes it
; again.
;
; An install for every user first removes this account's own install, with its uninstaller in
; update mode, which leaves that install's key (customUnInstall below; uninstallers already out do
; the same). The account's key wins over the machine's, so it would keep links on the removed copy.
; The installer notes this account's install folder before anything changes and, once that install
; is gone, removes the account's key only if it still opens the app in that folder. When the new
; install is in that same folder, the app there is already the new one.
!ifndef BUILD_UNINSTALLER
  Var clawtratePerUserDir
  Var clawtratePerUserLink
!endif

!macro customInit
  ReadRegStr $clawtratePerUserDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\clawtrate" "" "URL:Clawtrate link"
  WriteRegStr SHELL_CONTEXT "Software\Classes\clawtrate" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\clawtrate\shell\open\command" "" '"$appExe" -- "%1"'
  ${if} $installMode == "all"
  ${andIf} $clawtratePerUserDir != ""
    ReadRegStr $clawtratePerUserLink HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $clawtratePerUserLink == ""
      ${if} $clawtratePerUserDir == $INSTDIR
      ${orIfNot} ${FileExists} "$clawtratePerUserDir\${APP_EXECUTABLE_FILENAME}"
        ReadRegStr $clawtratePerUserLink HKCU "Software\Classes\clawtrate\shell\open\command" ""
        ${if} $clawtratePerUserLink == '"$clawtratePerUserDir\${APP_EXECUTABLE_FILENAME}" -- "%1"'
          DeleteRegKey HKCU "Software\Classes\clawtrate"
        ${endif}
      ${endif}
    ${endif}
  ${endif}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; The scheme goes while it still opens this install's app; another app's is left alone.
    Var /GLOBAL clawtrateLinkCommand
    ReadRegStr $clawtrateLinkCommand SHELL_CONTEXT "Software\Classes\clawtrate\shell\open\command" ""
    ${if} $clawtrateLinkCommand == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'
      DeleteRegKey SHELL_CONTEXT "Software\Classes\clawtrate"
    ${endif}
    ; The installer wrote it to the current user's folder whatever the install mode.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    RMDir "$LOCALAPPDATA\${CLAWTRATE_UPDATER_DIR}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend

; Distinguish the signed setup container from the app and its uninstaller.
!ifndef BUILD_UNINSTALLER
  VIAddVersionKey /LANG=1033 "OriginalFilename" "ClawtrateSetup.exe"
!endif
