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
  ; One folder registered for both, where this account's uninstaller was already gone (#8783): its
  ; entry would now remove the copy for every user.
  ${if} $installMode == "all"
  ${andIf} $clawtratePerUserDir == $INSTDIR
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
  ${endIf}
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

  ; The folder where a running Clawtrate was last looked for.
  Var clawtrateLookedIn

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

; The uninstaller's list is right only for the folder it was installed in, and a PC can have two
; copies of Clawtrate, for every user and for one (#8783). The template can settle on the other
; copy's folder. So the folder's own uninstaller has to be this same file, or nothing is removed.
; $EXEPATH is a copy of it in a temporary folder. A folder that is gone holds nothing to protect, and
; its shortcuts and registration still go. The hook is only a place where the plugin is known.
!macro customHeader
  !ifdef BUILD_UNINSTALLER
    Function un.clawtrateOwnCopy
      Push ""
      Call un.clawtrateLook
      Pop $0
      ${if} $0 != "nothing"
        ; A virus scanner can hold a file for a moment. Anything but a whole hash is one that wasn't read.
        ${for} $R1 1 20
          ${StdUtils.HashFile} $0 "SHA2-512" "$EXEPATH"
          ${StdUtils.HashFile} $1 "SHA2-512" "$INSTDIR\${CLAWTRATE_UNINSTALLER}"
          StrLen $2 "$0$1"
          ${if} $2 = 256
            ${exitFor}
          ${endIf}
          Sleep 250
        ${next}
        ${if} $2 <> 256
          ; Nobody can tell. With no other copy registered there is none to mix it up with, so it goes
          ; on. An uninstaller that isn't there at all is not this one.
          ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
          ${if} $installMode != "all"
            ReadRegStr $1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
          ${endIf}
          Push "${CLAWTRATE_UNINSTALLER}"
          Call un.clawtrateLook
          Pop $0
          ${if} $0 == "nothing"
          ${orIf} $1 != ""
            MessageBox MB_OK|MB_ICONEXCLAMATION "Clawtrate's uninstaller is missing from this folder, or Windows can't read it:$\r$\n$INSTDIR$\r$\n$\r$\nNothing was removed. Try again. If you see this again, install Clawtrate in this folder, then uninstall it." /SD IDOK
            SetErrorLevel 2
            Quit
          ${endIf}
        ${elseIf} $0 != $1
          MessageBox MB_OK|MB_ICONEXCLAMATION "This uninstaller is not the one for the Clawtrate in this folder:$\r$\n$INSTDIR$\r$\n$\r$\nNothing was removed. To remove that copy, uninstall it in Windows Settings." /SD IDOK
          SetErrorLevel 2
          Quit
        ${endIf}
      ${endIf}
    FunctionEnd
  !endif
!macroend

; A silent uninstall is asked to look for a running Clawtrate before the template settles on a folder.
; Here the folder is certain, so it looks there unless it already has.
!macro customUnInit
  ${if} ${Silent}
    Call un.clawtrateOwnCopy
    ${if} $INSTDIR != $clawtrateLookedIn
      Call un.checkAppRunning
    ${endIf}
  ${endIf}
!macroend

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
; Before that, the uninstaller makes sure of its folder, so that it closes nothing it won't remove
; (#8783). After the wizard's pages the folder is certain. A silent uninstall isn't there yet. When it
; will settle on this account's copy from another folder, it looks later, in customUnInit. When it
; wasn't told which of two copies to remove, it stops. Only names are compared here, so it also stops
; for this account's own uninstaller when that was started through another spelling of its folder.
!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    ${if} ${Silent}
      ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${if} $1 != ""
      ${andIf} $1 != $INSTDIR
      ${andIfNot} ${isForAllUsers}
        ${if} $0 != ""
        ${andIfNot} ${isForCurrentUser}
          SetErrorLevel 2
          Quit
        ${endIf}
        Return
      ${endIf}
      StrCpy $clawtrateLookedIn $INSTDIR
    ${else}
      Call un.clawtrateOwnCopy
    ${endIf}
  !endif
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

; An install for every user removes the old copy for every user, then this account's. The template
; copies both uninstallers to one temporary name, so where the second is gone, the first would run
; again, in the second copy's folder (#8783). This is the template's own answer to the first removal
; (handleUninstallResult in installUtil.nsh). Then the first uninstaller goes.
!macro customUnInstallCheck
  ${if} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    StrCpy $R0 0
  ${endIf}
  ${if} $R0 == 0
  ${andIf} $installMode == "all"
    ReadRegStr $R5 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ${if} $R5 != ""
      ; A program that only looks at new files, as a virus scanner does, can hold it for a moment.
      ${for} $R5 1 20
        ${if} ${FileExists} "$PLUGINSDIR\old-uninstaller.exe"
          Delete "$PLUGINSDIR\old-uninstaller.exe"
          Sleep 250
        ${endIf}
      ${next}
      ${if} ${FileExists} "$PLUGINSDIR\old-uninstaller.exe"
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $PLUGINSDIR\old-uninstaller.exe" /SD IDOK
        SetErrorLevel 2
        Quit
      ${endIf}
    ${endIf}
  ${endIf}
  ${if} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${endIf}
!macroend

; Distinguish the signed setup container from the app and its uninstaller.
!ifndef BUILD_UNINSTALLER
  VIAddVersionKey /LANG=1033 "OriginalFilename" "ClawtrateSetup.exe"
!endif
