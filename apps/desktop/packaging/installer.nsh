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
; The installer notes this account's install folder before anything changes. Once the app there is
; gone, it removes the account's key only if the key still opens that app. A folder deleted by hand
; counts too, where no uninstaller is left to run. When the new install is in that same folder, the
; app there is already the new one.
!ifndef BUILD_UNINSTALLER
  Var clawtratePerUserDir
  Var clawtratePerUserLink
!endif

; Clawtrate's entry in this account's startup list (#5665), which the app itself writes
; (apps/desktop/src/main/sign-in-start.ts), always to HKCU. The macro takes it away only when it
; starts the app in DIR, and with it the app's own note that it added one, so a copy installed later
; may add it again. An entry that isn't there leaves the note: the person deleted it, and it stays
; deleted. Whether the person has it off in Windows is another value, under
; Explorer\StartupApproved\Run. Nothing here reads, writes or deletes that one.
!macro CLAWTRATE_REMOVE_SIGN_IN DIR
  Push $0
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  ${if} $0 == '"${DIR}\${APP_EXECUTABLE_FILENAME}" --at-login'
    ClearErrors
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${ifNot} ${Errors}
      SetShellVarContext current
      Delete "$APPDATA\${PRODUCT_NAME}\sign-in-start"
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endif}
    ${endif}
    ClearErrors
  ${endif}
  Pop $0
!macroend

!macro customInit
  ReadRegStr $clawtratePerUserDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\clawtrate" "" "URL:Clawtrate link"
  WriteRegStr SHELL_CONTEXT "Software\Classes\clawtrate" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\clawtrate\shell\open\command" "" '"$appExe" -- "%1"'
  ${if} $installMode == "all"
  ${andIf} $clawtratePerUserDir != ""
    ${if} $clawtratePerUserDir == $INSTDIR
    ${orIfNot} ${FileExists} "$clawtratePerUserDir\${APP_EXECUTABLE_FILENAME}"
      ReadRegStr $clawtratePerUserLink HKCU "Software\Classes\clawtrate\shell\open\command" ""
      ${if} $clawtratePerUserLink == '"$clawtratePerUserDir\${APP_EXECUTABLE_FILENAME}" -- "%1"'
        DeleteRegKey HKCU "Software\Classes\clawtrate"
      ${endif}
    ${endif}
  ${endif}
  ; An entry at sign-in goes with the app it starts: moved to another folder, or replaced by an
  ; install for everyone, which has none. The moved app adds its own at its first start.
  ${if} $clawtratePerUserDir != ""
    ${ifNot} ${FileExists} "$clawtratePerUserDir\${APP_EXECUTABLE_FILENAME}"
      !insertmacro CLAWTRATE_REMOVE_SIGN_IN "$clawtratePerUserDir"
    ${elseif} $installMode == "all"
    ${andIf} $clawtratePerUserDir == $INSTDIR
      !insertmacro CLAWTRATE_REMOVE_SIGN_IN "$clawtratePerUserDir"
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
    !insertmacro CLAWTRATE_REMOVE_SIGN_IN "$INSTDIR"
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

; electron-builder finds a running app with PowerShell before it replaces files
; (allowOnlyOneInstallerInstance.nsh in app-builder-lib 26.18.1). Its command holds the install
; folder between single quotes, so a straight or curly quote in the folder's name breaks it, and
; it counts the matches, which Windows PowerShell 5.1 gives no count for when there is one. So
; customCheckAppRunning, the template's hook, is its _CHECK_APP_RUNNING with only its two
; PowerShell steps replaced. The folder reaches PowerShell in an environment variable, never as
; part of the command. A program counts when it runs from inside that folder, not from one whose
; name only begins the same, unless Windows says it belongs to another account. If the search
; itself fails, the installer uses the template's own steps for when PowerShell can't be used:
; they find and end every Clawtrate.exe of this user, which can close another copy, but the
; installer never goes on as if nothing ran. test/update/windows-install.test.ts fails if the
; template changes.

; The template declares these only without the hook.
!include "getProcessInfo.nsh"
Var pid

; Every step's start: the running programs from inside the folder, for this user as far as
; Windows shows the owner.
!define CLAWTRATE_RUNNING "$$d = $$env:CLAWTRATE_INSTALL_DIR.TrimEnd('\') + '\'; $$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $$found = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | ? { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, 'CurrentCultureIgnoreCase') -and (-not ($$o = Invoke-CimMethod -InputObject $$_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue) -or $$o.ReturnValue -ne 0 -or $$o.Sid -eq $$me) })"

; Runs COMMAND after that start, with the folder in CLAWTRATE_INSTALL_DIR only while it runs, and
; leaves PowerShell's exit code on the stack: 2 when the search failed.
!macro CLAWTRATE_POWERSHELL COMMAND
  Push $0
  StrCpy $0 $INSTDIR
  System::Call 'kernel32::SetEnvironmentVariable(t "CLAWTRATE_INSTALL_DIR", t r0)'
  Pop $0
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "try { ${CLAWTRATE_RUNNING}; ${COMMAND} } catch { exit 2 }"`
  System::Call 'kernel32::SetEnvironmentVariable(t "CLAWTRATE_INSTALL_DIR", p 0)'
!macroend

; The template's FIND_PROCESS: 0 in _RETURN when the app runs.
!macro CLAWTRATE_FIND_PROCESS _FILE _RETURN
  ${if} $IsPowerShellAvailable == 0
    !insertmacro CLAWTRATE_POWERSHELL "if ($$found.Count -gt 0) { exit 0 } else { exit 3 }"
    Pop ${_RETURN}
    ${if} ${_RETURN} == 3
      StrCpy ${_RETURN} 1
    ${elseif} ${_RETURN} != 0
      StrCpy $IsPowerShellAvailable 1
    ${endIf}
  ${endIf}
  ${if} $IsPowerShellAvailable != 0
    !insertmacro FIND_PROCESS "${_FILE}" ${_RETURN}
  ${endIf}
!macroend

; The template's KILL_PROCESS: Stop-Process for each, with -Force when _FORCE is 1, as it does.
!macro CLAWTRATE_KILL_PROCESS _FILE _FORCE
  ${if} $IsPowerShellAvailable == 0
    Push $0
    ${if} ${_FORCE} == 1
      StrCpy $0 "-Force"
    ${else}
      StrCpy $0 ""
    ${endIf}
    !insertmacro CLAWTRATE_POWERSHELL "$$found | % { Stop-Process -Id $$_.ProcessId $0 }"
    Pop $0
    Pop $0
  ${else}
    !insertmacro KILL_PROCESS "${_FILE}" ${_FORCE}
  ${endIf}
!macroend

; Copied from the template's _CHECK_APP_RUNNING, with the two steps above in place of its own.
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  ${if} $3 != "${APP_EXECUTABLE_FILENAME}"
    ${if} ${isUpdated}
      # allow app to exit without explicit kill
      Sleep 300
    ${endIf}

    !insertmacro CLAWTRATE_FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 == 0
      ${if} ${isUpdated}
        # allow app to exit without explicit kill
        Sleep 1000
        Goto doStopProcess
      ${endIf}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK doStopProcess
      Quit

      doStopProcess:

      DetailPrint "$(appClosing)"

      !insertmacro CLAWTRATE_KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 0
      # to ensure that files are not "in-use"
      Sleep 300

      # Retry counter
      StrCpy $R1 0

      loop:
        IntOp $R1 $R1 + 1

        !insertmacro CLAWTRATE_FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 == 0
          # wait to give a chance to exit gracefully
          Sleep 1000
          !insertmacro CLAWTRATE_KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1 # 1 = force kill
          !insertmacro CLAWTRATE_FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
          ${if} $R0 == 0
            DetailPrint `Waiting for "${PRODUCT_NAME}" to close.`
            Sleep 2000
          ${else}
            Goto not_running
          ${endIf}
        ${else}
          Goto not_running
        ${endIf}

        # App likely running with elevated permissions.
        # Ask user to close it manually
        ${if} $R1 > 1
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY loop
          Quit
        ${else}
          Goto loop
        ${endIf}
      not_running:
    ${endIf}
  ${endIf}
!macroend

; Distinguish the signed setup container from the app and its uninstaller.
!ifndef BUILD_UNINSTALLER
  VIAddVersionKey /LANG=1033 "OriginalFilename" "ClawtrateSetup.exe"
!endif
