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

; What an update or an uninstall takes out of the install folder: the files this version's installer
; put there, by name, and a folder only once it is empty (#8653). The template removes the whole
; folder with everything in it, which can be a folder of the person's own. The names come from the
; packaged app (packaging/installed-files.ts); the uninstaller adds itself. A file of the person's
; with one of these names counts as Clawtrate's, as the installer has already written over it.
; Clawtrate installs no link, so a file or folder that is one is somebody else's: it stays, and
; nothing is reached through it. The install folder itself may be a link, or be behind one.
!ifdef BUILD_UNINSTALLER
  !include "LogicLib.nsh"
  !include "$%CLAWTRATE_INSTALLED_FILES%"
  !define CLAWTRATE_UNINSTALLER "Uninstall ${PRODUCT_FILENAME}.exe"
  ; The first file an update couldn't move away.
  Var clawtrateBusy

  ; A name in the install folder on the stack becomes what is there: "file", "folder", "link" for a
  ; link or anything behind one, "nothing", or "unknown" when Windows doesn't say.
  Function un.clawtrateLook
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $1 0
    ${do}
      StrCpy $2 $0 1 $1
      ${if} $2 == "\"
      ${orIf} $2 == ""
        StrCpy $4 $0 $1
        StrCpy $4 "$INSTDIR\$4"
        System::Call 'kernel32::GetFileAttributesW(w r4) i.r3 ?e'
        Pop $4
        ${if} $3 = -1
          StrCpy $3 "unknown"
          ; No such file, no such path.
          ${if} $4 = 2
          ${orIf} $4 = 3
            StrCpy $3 "nothing"
          ${endIf}
          ${exitDo}
        ${endIf}
        IntOp $4 $3 & 0x400
        ${if} $4 <> 0
          StrCpy $3 "link"
          ${exitDo}
        ${endIf}
        IntOp $4 $3 & 0x10
        ${if} $2 == ""
          StrCpy $3 "folder"
          ${if} $4 = 0
            StrCpy $3 "file"
          ${endIf}
          ${exitDo}
        ${endIf}
        ${if} $4 = 0
          StrCpy $3 "nothing"
          ${exitDo}
        ${endIf}
      ${endIf}
      IntOp $1 $1 + 1
    ${loop}
    StrCpy $0 $3
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd

  Function un.clawtrateDelete
    Exch $0
    Push $1
    Push $0
    Call un.clawtrateLook
    Pop $1
    ${if} $1 == "file"
      Delete "$INSTDIR\$0"
    ${endIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Moving to another drive can copy a file that is in use and leave it, without an error, so it
  ; counts as moved only once it is gone. A file Windows says nothing about counts as in use.
  Function un.clawtrateMoveAway
    Exch $0
    Push $1
    ${if} $clawtrateBusy == ""
      Push $0
      Call un.clawtrateLook
      Pop $1
      ${if} $1 == "file"
        Rename "$INSTDIR\$0" "$PLUGINSDIR\old-install\$0"
        Push $0
        Call un.clawtrateLook
        Pop $1
      ${endIf}
      ${if} $1 == "file"
      ${orIf} $1 == "unknown"
        StrCpy $clawtrateBusy $0
      ${endIf}
    ${endIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; A program that only looks at new files, as a virus scanner does, can hold one for a moment.
  Function un.clawtratePutBack
    Exch $0
    Push $1
    Push $2
    ${for} $2 1 20
      ${ifNot} ${FileExists} "$PLUGINSDIR\old-install\$0"
        ${exitFor}
      ${endIf}
      Push $0
      Call un.clawtrateLook
      Pop $1
      ${if} $1 == "file"
        ${exitFor}
      ${endIf}
      ClearErrors
      Rename "$PLUGINSDIR\old-install\$0" "$INSTDIR\$0"
      ${if} ${Errors}
        Sleep 250
      ${endIf}
    ${next}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; RMDir without /r removes only an empty folder. On a link it would remove the link.
  Function un.clawtrateRemoveFolder
    Exch $0
    Push $1
    Push $0
    Call un.clawtrateLook
    Pop $1
    ${if} $1 == "folder"
      RMDir "$INSTDIR\$0"
    ${endIf}
    Pop $1
    Pop $0
  FunctionEnd

  !macro CLAWTRATE_DELETE NAME
    Push "${NAME}"
    Call un.clawtrateDelete
  !macroend
  !macro CLAWTRATE_MOVE_AWAY NAME
    Push "${NAME}"
    Call un.clawtrateMoveAway
  !macroend
  !macro CLAWTRATE_PUT_BACK NAME
    Push "${NAME}"
    Call un.clawtratePutBack
  !macroend
  !macro CLAWTRATE_HOLD_FOLDER NAME
    CreateDirectory "$PLUGINSDIR\old-install\${NAME}"
  !macroend
  !macro CLAWTRATE_REMOVE_FOLDER NAME
    Push "${NAME}"
    Call un.clawtrateRemoveFolder
  !macroend
!endif

; In place of the template's removal. An update moves every file away first, as the template does.
; When one can't be moved, all go back and the old version stays whole.
!macro customRemoveFiles
  ; Out of the install folder, so that it can be removed.
  SetOutPath $TEMP
  ${if} ${isUpdated}
    StrCpy $clawtrateBusy ""
    CreateDirectory "$PLUGINSDIR\old-install"
    !insertmacro CLAWTRATE_FOLDERS CLAWTRATE_HOLD_FOLDER
    !insertmacro CLAWTRATE_FILES CLAWTRATE_MOVE_AWAY
    !insertmacro CLAWTRATE_MOVE_AWAY "${CLAWTRATE_UNINSTALLER}"
    ${if} $clawtrateBusy != ""
      DetailPrint "File is busy, aborting: $clawtrateBusy"
      !insertmacro CLAWTRATE_FILES CLAWTRATE_PUT_BACK
      !insertmacro CLAWTRATE_PUT_BACK "${CLAWTRATE_UNINSTALLER}"
      Abort `Can't move "$INSTDIR\$clawtrateBusy" to "$PLUGINSDIR\old-install".`
    ${endIf}
  ${else}
    !insertmacro CLAWTRATE_FILES CLAWTRATE_DELETE
    !insertmacro CLAWTRATE_DELETE "${CLAWTRATE_UNINSTALLER}"
  ${endIf}
  !insertmacro CLAWTRATE_FOLDERS CLAWTRATE_REMOVE_FOLDER
  ; The install folder itself, unless it is a link or a whole drive. A closing backslash would look
  ; behind a link.
  StrCpy $0 $INSTDIR
  StrCpy $1 $0 1 -1
  ${if} $1 == "\"
    StrCpy $0 $0 -1
  ${endIf}
  StrLen $1 $0
  ${if} $1 > 2
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    ${if} $1 <> -1
      IntOp $1 $1 & 0x410
      ${if} $1 = 0x10
        RMDir $0
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

; After the folder page. As in the template, a folder without Clawtrate in its path gets a Clawtrate
; folder inside it. So does one that already holds other files, or that Windows doesn't list. The
; folder of an install that this one replaces stays its folder, also when that install is damaged:
; an install for one account leaves the one for all users alone. A silent install and /D= skip this.
!macro customPageAfterChangeDir
  ; What the install folder holds, on the stack: "nothing", also when it isn't there, "something", or
  ; "unknown" when Windows doesn't say. NSIS's own FindNext doesn't tell the end from a failure.
  Function clawtrateLookInside
    Push $0
    Push $1
    Push $2
    Push $3
    StrCpy $1 "$INSTDIR\*.*"
    StrCpy $3 "unknown"
    ; A WIN32_FIND_DATAW, which has the name after 11 numbers.
    System::Alloc 592
    Pop $2
    System::Call 'kernel32::FindFirstFileW(w r1, p r2) p.r0 ?e'
    Pop $1
    ${if} $0 = -1
      ; No such file, no such path.
      ${if} $1 = 2
      ${orIf} $1 = 3
        StrCpy $3 "nothing"
      ${endIf}
    ${else}
      ${do}
        System::Call '*$2(i, i, i, i, i, i, i, i, i, i, i, &w260 .r1)'
        ${if} $1 != "."
        ${andIf} $1 != ".."
          StrCpy $3 "something"
          ${exitDo}
        ${endIf}
        System::Call 'kernel32::FindNextFileW(p r0, p r2) i.r3 ?e'
        Pop $1
        ${if} $3 = 0
          StrCpy $3 "unknown"
          ; No more files.
          ${if} $1 = 18
            StrCpy $3 "nothing"
          ${endIf}
          ${exitDo}
        ${endIf}
      ${loop}
      System::Call 'kernel32::FindClose(p r0)'
    ${endIf}
    System::Free $2
    StrCpy $0 $3
    Pop $3
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd

  Page custom clawtrateOwnFolder
  Function clawtrateOwnFolder
    !insertmacro GetDParameter $R0
    ${ifNot} ${isUpdated}
    ${andIf} $INSTDIR != $R0
      StrCpy $R2 $INSTDIR
      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
      ${if} $0 == ""
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${endIf}
      ; How many folders gave no answer: a drive that can't be read never does.
      StrCpy $R1 0
      ${do}
        ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${if} $INSTDIR == $0
          ${exitDo}
        ${endIf}
        ${if} $installMode == "all"
          ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
          ${if} $INSTDIR == $0
            ${exitDo}
          ${endIf}
        ${endIf}
        Call clawtrateLookInside
        Pop $0
        ${if} $0 == "nothing"
          ${exitDo}
        ${endIf}
        ${if} $0 == "unknown"
          IntOp $R1 $R1 + 1
          ${if} $R1 > 3
            MessageBox MB_OK|MB_ICONEXCLAMATION "Windows doesn't show what is in this folder:$\r$\n$R2$\r$\n$\r$\nRun the installer again and choose another folder." /SD IDOK
            SetErrorLevel 2
            Quit
          ${endIf}
        ${endIf}
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${loop}
    ${endIf}
    ; No page to show.
    Abort
  FunctionEnd
!macroend

; Closing the running copy before its files are replaced, through the template's hook
; customCheckAppRunning. Only Clawtrate.exe in this folder, run by this Windows account, is ever
; closed. Windows refuses to open a running program's file for writing, so that says whether this
; copy runs, however and by whoever it was started. PowerShell is needed only to find and close it.
!include "getProcessInfo.nsh"
Var pid
; Set once a search has found the copy running.
Var clawtrateSeen

; The folder is data in a variable, never part of the command. PowerShell holds each process open
; while it checks the path and the owner and stops it, so a reused ID can't select another one. One
; that ends meanwhile is left out. Anything else it can't read fails the search. Windows PowerShell
; 5.1 counts a single match only in an array. A folder can tell capitals from small letters, so a
; program whose path differs only in them may be another copy: 4, and the person is asked. A
; Clawtrate.exe of this account whose path Windows doesn't show may be this copy, so it fails the
; search. Another account's is left out: a second copy of theirs would look the same.
!define CLAWTRATE_RUNNING "$$d = $$env:CLAWTRATE_INSTALL_DIR.TrimEnd('\') + '\Clawtrate.exe'; $$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $$found = @(Get-CimInstance Win32_Process -ErrorAction Stop | ? { [string]::Equals($$_.ExecutablePath, $$d, 'OrdinalIgnoreCase') -or (-not $$_.ExecutablePath -and $$_.Name -eq 'Clawtrate.exe') } | % { $$i = $$_; $$p = Get-Process -Id $$i.ProcessId -ErrorAction SilentlyContinue; if ($$p -and -not $$i.ExecutablePath) { $$o = Invoke-CimMethod -InputObject $$i -MethodName GetOwnerSid -ErrorAction SilentlyContinue; if ($$o.ReturnValue -eq 0 -and $$o.Sid -eq $$me -and -not $$p.HasExited) { throw } } elseif ($$p) { try { if (-not $$p.Handle) { throw }; $$c = Get-CimInstance -InputObject $$i -ErrorAction Stop; if ([string]::Equals($$c.ExecutablePath, $$d, 'OrdinalIgnoreCase')) { if (-not [string]::Equals($$c.ExecutablePath, $$d, 'Ordinal')) { exit 4 }; $$o = Invoke-CimMethod -InputObject $$c -MethodName GetOwnerSid -ErrorAction Stop; if ($$o.ReturnValue -ne 0 -or $$o.Sid -ne $$me) { throw }; $$p } } catch { if (-not $$p.HasExited) { throw } } } })"

; Leaves the exit code on the stack: 2 or a word when PowerShell didn't start, a policy restricts it,
; or the search or the stop failed. A minute is all it gets, its own start included.
!macro CLAWTRATE_POWERSHELL COMMAND
  Push $0
  StrCpy $0 $INSTDIR
  System::Call 'kernel32::SetEnvironmentVariable(t "CLAWTRATE_INSTALL_DIR", t r0) i.r0'
  ${if} $0 == 0
    Pop $0
    Push 2
  ${else}
    Pop $0
    nsExec::Exec /TIMEOUT=60000 `"$PowerShellPath" -NoProfile -NonInteractive -C "try { if ((Get-ExecutionPolicy -Scope Process) -eq 'Restricted') { exit 2 }; ${CLAWTRATE_RUNNING}; ${COMMAND} } catch { exit 2 }"`
    System::Call 'kernel32::SetEnvironmentVariable(t "CLAWTRATE_INSTALL_DIR", p 0)'
  ${endIf}
!macroend

!macro CLAWTRATE_FIND_PROCESS _FILE _RETURN
  !insertmacro CLAWTRATE_POWERSHELL "if ($$found.Count -gt 0) { exit 0 } else { exit 3 }"
  Pop ${_RETURN}
  ${if} ${_RETURN} == 3
    StrCpy ${_RETURN} 1
  ${elseif} ${_RETURN} == 0
    StrCpy $clawtrateSeen 1
  ${elseif} ${_RETURN} == 4
    Goto clawtrateAsk
  ${else}
    Goto clawtrateUnknown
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

; 0 in _RETURN when Windows opens this folder's Clawtrate.exe for writing or there is none, so
; nothing runs from it. 1 when it is in use. 2 when this account may not write it, which says
; neither, so the search decides: a silent uninstall for every user looks before it asks for an
; administrator.
; GENERIC_WRITE, every share, OPEN_EXISTING: it never creates or changes the file.
!macro CLAWTRATE_IN_USE _RETURN
  StrCpy $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  System::Call 'kernel32::CreateFileW(w r0, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r1 ?e'
  Pop $2
  StrCpy ${_RETURN} 1
  ${if} $1 <> -1
    System::Call 'kernel32::CloseHandle(p r1)'
    StrCpy ${_RETURN} 0
  ${elseif} $2 == 2
  ${orIf} $2 == 3
    StrCpy ${_RETURN} 0
  ${elseif} $2 == 5
    StrCpy ${_RETURN} 2
  ${endIf}
!macroend

; The same, giving an app that is closing up to _TIMES half seconds to end.
!macro CLAWTRATE_WAIT_CLOSED _TIMES _RETURN
  ${for} $R1 1 ${_TIMES}
    !insertmacro CLAWTRATE_IN_USE ${_RETURN}
    ${if} ${_RETURN} != 1
      ${exitFor}
    ${endIf}
    Sleep 500
  ${next}
!macroend

; A silent run has no window, so it says why on standard error. The app started its own update and
; closed for it, so it opens again when nothing holds it and its main files are there.
!macro CLAWTRATE_STOP _WHY
  ${if} ${Silent}
    System::Call 'kernel32::GetStdHandle(i -12) p.r0'
    FileWrite $0 "${_WHY}$\r$\n"
    !ifndef BUILD_UNINSTALLER
      !insertmacro CLAWTRATE_IN_USE $R0
      ${if} ${isForceRun}
      ${andIf} $R0 == 0
      ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${andIf} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      ${andIf} ${FileExists} "$INSTDIR\resources\app.asar"
        ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
      ${endIf}
    !endif
  ${endIf}
  SetErrorLevel 2
  Quit
!macroend

; The middle is the template's _CHECK_APP_RUNNING, with the two steps above in place of its own.
!macro customCheckAppRunning
  StrCpy $clawtrateSeen ""
  ; PowerShell 7 hands its module path to what it starts, which hides Windows PowerShell's own
  ; modules from it. Without one it finds them. This comes first, also when nothing runs: the old
  ; version's uninstaller, which an update starts next, can be one that ends every copy by name when
  ; its search fails.
  System::Call 'kernel32::SetEnvironmentVariable(t "PSModulePath", p 0)'
  ${if} ${isUpdated}
    ; The app's own quit can take twelve seconds.
    !insertmacro CLAWTRATE_WAIT_CLOSED 30 $R0
  ${else}
    !insertmacro CLAWTRATE_IN_USE $R0
  ${endIf}
  StrCmp $R0 0 clawtrateClosed

  clawtrateSearch:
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

  ; The search found nothing, or what it found is closed. Only a program still in use says otherwise.
  !insertmacro CLAWTRATE_WAIT_CLOSED 10 $R0
  StrCmp $R0 1 clawtrateAsk clawtrateClosed

  ; The search couldn't tell. A silent uninstall for every user looks here before Windows asks for an
  ; administrator. It then starts itself again with those rights and looks once more, so that look
  ; decides. Without the rights it ends there, and nothing was removed.
  clawtrateUnknown:
  !ifdef BUILD_UNINSTALLER
    !insertmacro CLAWTRATE_IN_USE $R0
    ReadRegStr $R1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ; As the template chooses: with an install of the person's own it removes that one, without
    ; asking for an administrator, unless it was told which.
    ReadRegStr $R2 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} ${isForAllUsers}
      StrCpy $R2 ""
    ${endIf}
    ${if} ${isForCurrentUser}
      StrCpy $R2 "/currentuser"
    ${endIf}
    ${if} $clawtrateSeen == ""
    ${andIf} ${Silent}
    ${andIfNot} ${UAC_IsAdmin}
    ${andIf} $R0 == 2
    ${andIf} $R1 == $INSTDIR
    ${andIf} $R2 == ""
      Goto clawtrateClosed
    ${endIf}
  !endif
  clawtrateAsk:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY clawtrateRetry
  clawtrateCancel:
    !insertmacro CLAWTRATE_STOP "Clawtrate may still be open, so nothing was changed. Quit Clawtrate, then try again."
  clawtrateRetry:
    !insertmacro CLAWTRATE_WAIT_CLOSED 10 $R0
    StrCmp $R0 1 clawtrateAsk
    StrCmp $R0 2 clawtrateSearch
  clawtrateClosed:
!macroend

; The template's answer to a previous version it couldn't remove, for one because a file is in use.
; Its message has no answer for a silent run, which would wait for one forever. And it goes on when
; the old uninstaller didn't start, which can leave files of both versions. That is right only when
; the uninstaller is gone: then installing again is what repairs the copy.
!macro CLAWTRATE_UNINSTALL_RESULT _ROOT
  ${if} ${Errors}
    StrCpy $R0 0
    ReadRegStr $R1 ${_ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !insertmacro GetInQuotes $R1 "$R1"
    ${if} $R1 != ""
    ${andIf} ${FileExists} "$R1"
      StrCpy $R0 "$R1"
    ${endIf}
    ClearErrors
  ${endIf}
  ${if} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    !insertmacro CLAWTRATE_STOP "The old version of Clawtrate couldn't be removed, so the new one wasn't installed. Quit Clawtrate and anything that uses its files, then try again."
  ${endIf}
!macroend
!macro customUnInstallCheck
  !insertmacro CLAWTRATE_UNINSTALL_RESULT SHELL_CONTEXT
!macroend
!macro customUnInstallCheckCurrentUser
  !insertmacro CLAWTRATE_UNINSTALL_RESULT HKCU
!macroend

; Distinguish the signed setup container from the app and its uninstaller.
!ifndef BUILD_UNINSTALLER
  VIAddVersionKey /LANG=1033 "OriginalFilename" "ClawtrateSetup.exe"
!endif
