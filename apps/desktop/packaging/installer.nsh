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

; The pinned template's close and retry sequence, with a search limited to this account's
; Clawtrate.exe in this folder. Hold each process open while checking its path and owner and
; stopping it, so that a reused PID cannot select another process. Windows PowerShell 5.1 needs
; the array even for one match. The folder is data, never part of the command.
!include "getProcessInfo.nsh"
Var pid

!define CLAWTRATE_RUNNING "$$d = $$env:CLAWTRATE_INSTALL_DIR.TrimEnd('\') + '\Clawtrate.exe'; $$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $$found = @(Get-CimInstance Win32_Process -ErrorAction Stop | ? { [string]::Equals($$_.ExecutablePath, $$d, 'OrdinalIgnoreCase') } | % { $$p = [Diagnostics.Process]::GetProcessById($$_.ProcessId); if (-not $$p.Handle) { throw }; $$c = Get-CimInstance -InputObject $$_ -ErrorAction Stop; if (-not [string]::Equals($$c.ExecutablePath, $$d, 'OrdinalIgnoreCase')) { throw }; $$o = Invoke-CimMethod -InputObject $$c -MethodName GetOwnerSid -ErrorAction Stop; if ($$o.ReturnValue -ne 0 -or $$o.Sid -ne $$me) { throw }; $$p })"

; Leaves the exit code on the stack. A failed search must never mean the app is closed.
!macro CLAWTRATE_POWERSHELL COMMAND
  Push $0
  StrCpy $0 $INSTDIR
  System::Call 'kernel32::SetEnvironmentVariable(t "CLAWTRATE_INSTALL_DIR", t r0) i.r0'
  ${if} $0 == 0
    Pop $0
    Push 2
  ${else}
    Pop $0
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "try { ${CLAWTRATE_RUNNING}; ${COMMAND} } catch { exit 2 }"`
    System::Call 'kernel32::SetEnvironmentVariable(t "CLAWTRATE_INSTALL_DIR", p 0)'
  ${endIf}
!macroend

!macro CLAWTRATE_FIND_PROCESS _FILE _RETURN
  !insertmacro CLAWTRATE_POWERSHELL "if ($$found.Count -gt 0) { exit 0 } else { exit 3 }"
  Pop ${_RETURN}
  ${if} ${_RETURN} == 3
    StrCpy ${_RETURN} 1
  ${elseif} ${_RETURN} != 0
    Goto clawtrateAsk
  ${endIf}
!macroend

!macro CLAWTRATE_KILL_PROCESS _FILE _FORCE
  Push $0
  ${if} ${_FORCE} == 1
    StrCpy $0 "-Force"
  ${else}
    StrCpy $0 ""
  ${endIf}
  !insertmacro CLAWTRATE_POWERSHELL "$$found | % { if (-not $$_.HasExited) { Stop-Process -InputObject $$_ $0 -ErrorAction Stop } }"
  Pop $R0
  Pop $0
  StrCmp $R0 0 +2
    Goto clawtrateAsk
!macroend

; Copied from the template's _CHECK_APP_RUNNING, with the two steps above in place of its own.
!macro customCheckAppRunning
  ; An update runs the previous uninstaller silently, even after an interactive Retry.
  ; It checks its own file again without another search or closing any more processes.
  !ifdef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      Goto clawtrateCheckFile
    ${endIf}
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  StrCmp $IsPowerShellAvailable 0 +2
    Goto clawtrateAsk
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
          Goto clawtrateCancel
        ${else}
          Goto loop
        ${endIf}
      not_running:
    ${endIf}
  ${endIf}

  Goto clawtrateCheckFile

  clawtrateAsk:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY clawtrateCheckFile
  clawtrateCancel:
    SetErrorLevel 2
    Quit

  clawtrateCheckFile:
    ; GENERIC_WRITE, no sharing, OPEN_EXISTING. Never create or truncate the app.
    StrCpy $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    System::Call 'kernel32::CreateFileW(w r0, i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.r1 ?e'
    Pop $2
    ${if} $1 != -1
      System::Call 'kernel32::CloseHandle(p r1)'
    ${elseif} $2 != 2
    ${andIf} $2 != 3
      ; Only a missing file or folder also lets the install proceed.
      Goto clawtrateAsk
    ${endIf}
!macroend

; Distinguish the signed setup container from the app and its uninstaller.
!ifndef BUILD_UNINSTALLER
  VIAddVersionKey /LANG=1033 "OriginalFilename" "ClawtrateSetup.exe"
!endif
