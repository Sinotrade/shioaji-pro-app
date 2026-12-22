; Shioaji Pro installer: pages, scope and folder choice, elevation, running App.
; Included by installer.nsi in place of the upstream pages 1-5. See README.md.
;
; Naming: Sj* variables keep state. $0-$9 are scratch and are changed by every
; macro and function here.

Var SjElevated    ; 1 = this is the administrator copy started by SjElevate
Var SjGivenDir    ; /D=... from the command line, or the placeholder
Var SjExisting    ; 1 = an install was found, reuse it
Var SjScope       ; CurrentUser / AllUsers
Var SjOldVersion
Var SjCompare     ; 1 = this version is newer, 0 = same, -1 = older than installed
Var SjUserDir     ; found per-user install
Var SjUserVersion
Var SjAllDir      ; found per-machine install
Var SjAllVersion
Var SjMsiCode     ; product code of an .msi install that this install replaces
Var SjMsiVersion
Var SjStdMe       ; standard folder for each scope
Var SjStdAll
Var SjDirMe       ; folder offered first for each scope
Var SjDirAll
Var SjDesktop
Var SjLogin
Var SjOpen
Var SjDone        ; 1 = the administrator copy already installed everything
Var SjError
Var SjAppPid
Var SjClose       ; 1 = the person agreed to have the App closed
Var SjAclPath
Var SjAclDir
Var SjAclMask
Var SjAclInherit
Var SjAclState

Var SjPage
Var SjDpi
Var SjWide        ; inner size of the window in pixels
Var SjHigh
Var SjArt
Var SjContrast    ; 1 = Windows high-contrast mode, keep every system colour
Var SjFont
Var SjFontTitle
Var SjFontHeading
Var SjFontVersion
Var SjNote
Var SjShield
Var SjShieldIcon
Var SjShieldOn    ; 1 = the first button needs an administrator prompt
Var SjNext        ; our own buttons in place of 1 and 2 of the window
Var SjCancel
Var SjRing        ; pixels around a control for its focus ring
Var SjFontButton
Var SjFrameNow
Var SjDc          ; while a control is drawn: picture in memory, GDI+ graphics
Var SjBmp
Var SjGfx
Var SjRadioMe
Var SjRadioAll
Var SjFrame
Var SjEdit
Var SjHint
Var SjErrorIcon
Var SjDefaultLink
Var SjCheckDesktop
Var SjCheckLogin
Var SjCheckOpen
Var SjTitle
Var SjBody
Var SjStatus
Var SjBar
Var SjFailure     ; why the install or uninstall stopped

; Colours: the App's default dark theme (src/lib/theme-palette.ts, STANDARD.dark).
; States that the App makes with opacity are written out over black.
!define SJ_PAGE "000000"    ; background
!define SJ_FG "D5DBE8"      ; foreground
!define SJ_MUTED "7E8798"   ; mutedForeground
!define SJ_LINE "1A1F29"    ; border
!define SJ_INPUT "1A1F29"   ; input: edge of the folder box
!define SJ_EMPTY "7E8798"   ; edge of an empty check box or radio button: mutedForeground, input is too dark to see
!define SJ_BRIGHT "2A3140"  ; borderBright
!define SJ_INSET "040508"   ; inset
!define SJ_ACCENT "E5E5E5"  ; accent
!define SJ_ON_ACCENT "171717"
!define SJ_TRACK "14181F"   ; muted
!define SJ_RING "393939"    ; focus ring
!define SJ_DANGER "F87171"
!define SJ_RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"

!define SJ_WS_STATIC 0x54000080   ; WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS|SS_NOPREFIX

; Test builds only: one line per step in $TEMP\sj-trace.txt.
!macro SjTrace TEXT
  !ifdef SJPRO_TEST_TRACE
    Push $0
    Push $1
    StrCpy $1 "${TEXT}" ; before $0 changes, the text may contain it
    FileOpen $0 "$TEMP\sj-trace.txt" a
    FileSeek $0 0 END
    FileWrite $0 "$1$\r$\n"
    FileClose $0
    Pop $1
    Pop $0
  !endif
!macroend

; ---------------------------------------------------------------- start-up ---

; First lines of .onInit.
!macro SJPRO_INIT_BEGIN
  StrCpy $SjGivenDir $INSTDIR
  ${GetOptions} $CMDLINE "/SJLANG=" $0
  ${IfNot} ${Errors}
    StrCpy $LANGUAGE $0
  ${EndIf}
  ${GetOptions} $CMDLINE "/SJELEV" $0
  ${IfNot} ${Errors}
    StrCpy $SjElevated 1
  ${EndIf}
  ${GetOptions} $CMDLINE "/SJCLOSE" $0
  ${IfNot} ${Errors}
    StrCpy $SjClose 1
  ${EndIf}
!macroend

; Reads the install registered under ROOT. Out: DIR and VER, "" when there is none.
; An entry only counts when the App or its uninstaller is really in that folder.
!macro SjReadInstall ROOT DIR VER
  StrCpy ${DIR} ""
  StrCpy ${VER} ""
  ReadRegStr $0 ${ROOT} "${UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    ReadRegStr $1 ${ROOT} "${UNINSTKEY}" "InstallLocation"
    ${If} $1 == ""
      ReadRegStr $1 ${ROOT} "${MANUPRODUCTKEY}" ""
    ${EndIf}
    StrCpy $2 $1 1
    ${If} $2 == '"'
      StrCpy $1 $1 -1 1
    ${EndIf}
    ${If} $1 != ""
      ${If} ${FileExists} "$1\${MAINBINARYNAME}.exe"
      ${OrIf} ${FileExists} "$1\uninstall.exe"
        StrCpy ${DIR} $1
        ReadRegStr ${VER} ${ROOT} "${UNINSTKEY}" "DisplayVersion"
        ${IfThen} ${VER} == "" ${|} StrCpy ${VER} "0.0.0" ${|}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Same match as the upstream PageReinstall: name + publisher + msiexec.
Function SjFindMsi
  !insertmacro SjTrace "SjFindMsi"
  StrCpy $SjMsiCode ""
  StrCpy $0 0
  ${Do}
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    ${IfThen} $1 == "" ${|} ${ExitDo} ${|}
    IntOp $0 $0 + 1
    ReadRegStr $2 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $3 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    ReadRegDWORD $4 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "WindowsInstaller"
    StrCpy $5 $1 1
    ${If} "$2$3" == "${PRODUCTNAME}${MANUFACTURER}"
    ${AndIf} $4 = 1
    ${AndIf} $5 == "{"
      StrCpy $SjMsiCode $1
      ReadRegStr $SjMsiVersion HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayVersion"
      ${ExitDo}
    ${EndIf}
  ${Loop}
  !insertmacro SjTrace "SjFindMsi end"
FunctionEnd

; $0 = 1 when the installer runs as another account than the desktop, for
; example IT typed an administrator's password on an employee's computer.
Function SjIsOtherAccount
  !insertmacro SjTrace "SjIsOtherAccount"
  StrCpy $0 0
  System::Call 'user32::GetShellWindow() p .r1'
  ${If} $1 P<> 0
    System::Call 'user32::GetWindowThreadProcessId(p r1, *i .r2)'
    StrCpy $3 $2
    Call SjProcessSid
    StrCpy $5 $4
    System::Call 'kernel32::GetCurrentProcessId() i .r3'
    Call SjProcessSid
    ${If} $4 != ""
    ${AndIf} $5 != ""
    ${AndIf} $4 != $5
      StrCpy $0 1
    ${EndIf}
  ${EndIf}
  !insertmacro SjTrace "SjIsOtherAccount end"
FunctionEnd

; in $3 = pid, out $4 = account SID or ""
Function SjProcessSid
  !insertmacro SjTrace "SjProcessSid"
  StrCpy $4 ""
  System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r3) p .r6'
  ${If} $6 P<> 0
    System::Call 'advapi32::OpenProcessToken(p r6, i 8, *p .r7) i .r8'
    ${If} $8 <> 0
      System::Alloc 256
      Pop $9
      System::Call 'advapi32::GetTokenInformation(p r7, i 1, p r9, i 256, *i .r8) i .r8'
      ${If} $8 <> 0
        System::Call '*$9(p .r8)'
        System::Call 'advapi32::ConvertSidToStringSidW(p r8, *w .r4)'
      ${EndIf}
      System::Free $9
      System::Call 'kernel32::CloseHandle(p r7)'
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r6)'
  ${EndIf}
  !insertmacro SjTrace "SjProcessSid end"
FunctionEnd

Function SjApplyScope
  !insertmacro SjTrace "SjApplyScope"
  StrCpy $MultiUser.InstallMode $SjScope
  ${If} $SjScope == "AllUsers"
    SetShellVarContext all
  ${Else}
    SetShellVarContext current
  ${EndIf}
  !insertmacro SjTrace "SjApplyScope end"
FunctionEnd

; Replaces MULTIUSER_INIT: finds the existing install, else picks scope and
; folder. Unlike upstream the installer starts without administrator rights.
Function SjInit
  !insertmacro SjTrace "SjInit"
  UserInfo::GetAccountType
  Pop $MultiUser.Privileges

  StrCpy $SjDesktop 1
  StrCpy $SjLogin 0
  StrCpy $SjOpen 1

  ; ---- folders
  GetKnownFolderPath $0 "{5CD7AEE2-2219-4A67-B85D-6C9CE15660CB}" ; UserProgramFiles
  ${IfThen} $0 == "" ${|} StrCpy $0 "$LOCALAPPDATA\Programs" ${|}
  StrCpy $SjStdMe "$0\${PRODUCTNAME}"
  !if "${ARCH}" == "x86"
    StrCpy $SjStdAll "$PROGRAMFILES\${PRODUCTNAME}"
  !else
    StrCpy $SjStdAll "$PROGRAMFILES64\${PRODUCTNAME}"
  !endif
  ; Like upstream: a folder chosen earlier is offered again after an uninstall.
  ReadRegStr $SjDirMe HKCU "${MANUPRODUCTKEY}" ""
  ${IfThen} $SjDirMe == "" ${|} StrCpy $SjDirMe $SjStdMe ${|}
  ReadRegStr $SjDirAll HKLM "${MANUPRODUCTKEY}" ""
  ${IfThen} $SjDirAll == "" ${|} StrCpy $SjDirAll $SjStdAll ${|}

  ; ---- existing installs
  !insertmacro SjReadInstall HKCU $SjUserDir $SjUserVersion
  ${IfThen} $SjElevated = 1 ${|} StrCpy $SjUserDir "" ${|} ; may be another account
  ${If} ${Silent}
    ; Asked for by name: a per-user copy of this account does not change that.
    ${GetOptions} $CMDLINE "/AllUsers" $0
    ${IfNot} ${Errors}
      StrCpy $SjUserDir ""
    ${EndIf}
  ${EndIf}
  !insertmacro SjReadInstall HKLM $SjAllDir $SjAllVersion
  Call SjFindMsi
  ${If} $SjAllDir == ""
  ${AndIf} $SjMsiCode != ""
    ReadRegStr $SjAllDir HKCU "${MANUPRODUCTKEY}" "InstallDir"
    StrCpy $0 $SjAllDir 1 -1
    ${IfThen} $0 == "\" ${|} StrCpy $SjAllDir $SjAllDir -1 ${|}
    ; Only a hint, any program of this account can write it.
    ${IfNot} ${FileExists} "$SjAllDir\${MAINBINARYNAME}.exe"
      StrCpy $SjAllDir $SjStdAll
    ${EndIf}
    StrCpy $SjAllVersion $SjMsiVersion
  ${EndIf}

  StrCpy $SjScope ""
  ${If} $SjUserDir != ""
  ${AndIf} $SjAllDir != ""
    ; Two copies are already there. Update the older one: that is the one that
    ; asked for this update. Same version: the one that needs no administrator.
    nsis_tauri_utils::SemverCompare $SjUserVersion $SjAllVersion
    Pop $0
    ${If} $0 = 1
      StrCpy $SjScope "AllUsers"
    ${Else}
      StrCpy $SjScope "CurrentUser"
    ${EndIf}
  ${ElseIf} $SjUserDir != ""
    StrCpy $SjScope "CurrentUser"
  ${ElseIf} $SjAllDir != ""
    StrCpy $SjScope "AllUsers"
  ${EndIf}

  ${If} $SjScope == ""
    ; ---- new install
    StrCpy $SjScope "CurrentUser"
    ${If} $MultiUser.Privileges == "Admin"
      Call SjIsOtherAccount
      ${If} $0 = 1
      ${OrIf} ${Silent}
      ${OrIf} $PassiveMode = 1
        ; Silent installs run by an administrator stay per machine, as before.
        StrCpy $SjScope "AllUsers"
      ${EndIf}
    ${EndIf}
    ${GetOptions} $CMDLINE "/CurrentUser" $0
    ${IfNot} ${Errors}
      StrCpy $SjScope "CurrentUser"
    ${EndIf}
    ${GetOptions} $CMDLINE "/AllUsers" $0
    ${IfNot} ${Errors}
      StrCpy $SjScope "AllUsers"
    ${EndIf}
    ${If} $SjScope == "AllUsers"
      StrCpy $INSTDIR $SjDirAll
    ${Else}
      StrCpy $INSTDIR $SjDirMe
    ${EndIf}
    ${If} $SjGivenDir != "${PLACEHOLDER_INSTALL_DIR}"
      StrCpy $INSTDIR $SjGivenDir
    ${EndIf}
  ${Else}
    StrCpy $SjExisting 1
    ${If} $SjScope == "AllUsers"
      StrCpy $INSTDIR $SjAllDir
      StrCpy $SjOldVersion $SjAllVersion
    ${Else}
      StrCpy $INSTDIR $SjUserDir
      StrCpy $SjOldVersion $SjUserVersion
      StrCpy $SjMsiCode "" ; a separate per-machine .msi is not ours to remove here
    ${EndIf}
    nsis_tauri_utils::SemverCompare "${VERSION}" $SjOldVersion
    Pop $SjCompare
    ; Shortcuts stay as the user left them (upstream meaning of /NS).
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ; ---- administrator copy: everything was decided by the copy that started it
  ${If} $SjElevated = 1
    ${If} $MultiUser.Privileges != "Admin"
      SetErrorLevel 2
      Quit
    ${EndIf}
    StrCpy $SjScope "AllUsers"
    ${If} $SjGivenDir != "${PLACEHOLDER_INSTALL_DIR}"
      StrCpy $INSTDIR $SjGivenDir
    ${EndIf}
    ${GetOptions} $CMDLINE "/SJDESK=" $SjDesktop
    ${GetOptions} $CMDLINE "/SJLOGIN=" $SjLogin
    StrCpy $SjOpen 0
  ${EndIf}

  ${If} $SjMsiCode != ""
    ; Upstream: shortcuts are always created when the .msi copy is replaced,
    ; because removing it removes them. Keep a deleted desktop shortcut deleted.
    StrCpy $WixMode 1
    SetShellVarContext all
    ${IfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      StrCpy $SjDesktop 0
    ${EndIf}
  ${Else}
    StrCpy $WixMode 0
  ${EndIf}

  Call SjApplyScope

  ; ---- no questions asked (in-app update, /S): get administrator rights now
  ${If} $SjScope == "AllUsers"
  ${AndIf} $MultiUser.Privileges != "Admin"
    ${If} ${Silent}
    ${OrIf} $PassiveMode = 1
      Call SjElevate
      ; Open the App as the person who asked, also when they refused: the
      ; updater closed the old version, which is still installed.
      ${GetOptions} $CMDLINE "/R" $1
      ${IfNot} ${Errors}
        ${GetOptions} $CMDLINE "/ARGS" $1
        ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
          nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$1"
          Pop $1
        ${EndIf}
      ${EndIf}
      ${IfThen} $0 == "refused" ${|} StrCpy $0 1 ${|}
      SetErrorLevel $0
      Quit
    ${EndIf}
  ${EndIf}
  !insertmacro SjTrace "SjInit end"
FunctionEnd

; Starts this installer again as administrator, hides this window and waits.
; Out: $0 = exit code of that copy, or "refused".
Function SjElevate
  !insertmacro SjTrace "SjElevate"
  StrCpy $R1 "/SJELEV /AllUsers /SJLANG=$LANGUAGE /SJDESK=$SjDesktop /SJLOGIN=$SjLogin"
  ${IfThen} ${Silent} ${|} StrCpy $R1 "$R1 /S" ${|}
  ${IfThen} $PassiveMode = 1 ${|} StrCpy $R1 "$R1 /P" ${|}
  ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|}
  ${IfThen} $NoShortcutMode = 1 ${|} StrCpy $R1 "$R1 /NS" ${|}
  ${IfThen} $SjClose = 1 ${|} StrCpy $R1 "$R1 /SJCLOSE" ${|}
  StrCpy $R1 "$R1 /D=$INSTDIR" ; must stay last, without quotes

  ; SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI
  System::Call '*(&i60) p .r9'
  System::Call '*$9(i 60, i 0x540, p $HWNDPARENT, t "runas", t "$EXEPATH", t "$R1", t "$EXEDIR", i 1) p .r9'
  System::Call 'shell32::ShellExecuteEx(t)(p r9) i .r1'
  StrCpy $0 "refused"
  ${If} $1 <> 0
    System::Call '*$9(i, i, p, p, p, p, p, i, p, p, p, p, p, p, p .r2)'
    ${IfThen} $HWNDPARENT P<> 0 ${|} ShowWindow $HWNDPARENT ${SW_HIDE} ${|}
    System::Call 'kernel32::WaitForSingleObject(p r2, i -1)'
    System::Call 'kernel32::GetExitCodeProcess(p r2, *i .r0)'
    System::Call 'kernel32::CloseHandle(p r2)'
  ${EndIf}
  System::Free $9
  !insertmacro SjTrace "SjElevate end"
FunctionEnd

; ------------------------------------------------------------- running App ---

; in $7 = file, out $8 = its identity (volume and file number) or ""
Function SjFileId
  StrCpy $8 ""
  System::Call 'kernel32::CreateFileW(w r7, i 0, i 7, p 0, i 3, i 0, p 0) p .r9'
  ${If} $9 P<> -1
    Push $0
    Push $1
    Push $2
    Push $3
    System::Alloc 52
    Pop $3
    System::Call 'kernel32::GetFileInformationByHandle(p r9, p r3) i .r0'
    ${If} $0 <> 0
      System::Call '*$3(i, i, i, i, i, i, i, i .r0, i, i, i, i .r1, i .r2)'
      StrCpy $8 "$0:$1:$2"
    ${EndIf}
    System::Free $3
    System::Call 'kernel32::CloseHandle(p r9)'
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
FunctionEnd

; in $7 = program file of a process, out $8 = 1 when it is the App in $INSTDIR.
; Compares the file itself: a junction or a mapped drive gives it another path.
Function SjIsOurApp
  ${If} $7 == "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $8 1
    Return
  ${EndIf}
  Call SjFileId
  ${If} $8 == ""
    StrCpy $8 0
    Return
  ${EndIf}
  Push $8
  StrCpy $7 "$INSTDIR\${MAINBINARYNAME}.exe"
  Call SjFileId
  Pop $7
  ${If} $7 == $8
    StrCpy $8 1
  ${Else}
    StrCpy $8 0
  ${EndIf}
FunctionEnd

; $SjAppPid = a running App whose file is in $INSTDIR, or 0. Upstream compares
; the file name only, which also matches another copy somewhere else.
Function SjFindApp
  !insertmacro SjTrace "SjFindApp"
  StrCpy $SjAppPid 0
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .r1'
  System::Alloc 556
  Pop $2
  System::Call '*$2(i 556)'
  System::Call 'kernel32::Process32FirstW(p r1, p r2) i .r3'
  ${DoWhile} $3 <> 0
    System::Call '*$2(i, i, i .r4, p, i, i, i, i, i, &w260 .r5)'
    ${If} $5 == "${MAINBINARYNAME}.exe"
      System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r4) p .r6'
      ${If} $6 P<> 0
        System::Call 'kernel32::QueryFullProcessImageNameW(p r6, i 0, w .r7, *i 1024)'
        System::Call 'kernel32::CloseHandle(p r6)'
        Call SjIsOurApp
        ${If} $8 = 1
          StrCpy $SjAppPid $4
          ${ExitDo}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::Process32NextW(p r1, p r2) i .r3'
  ${Loop}
  System::Free $2
  System::Call 'kernel32::CloseHandle(p r1)'
  !insertmacro SjTrace "SjFindApp end"
FunctionEnd

; Ends every App running from $INSTDIR. $SjAppPid = 0 when none is left. The
; path is checked again through the handle that is used to end the process, so
; a reused process id can never end another program.
Function SjCloseApp
  !insertmacro SjTrace "SjCloseApp"
  StrCpy $R2 0
  ${Do}
    Call SjFindApp
    ${IfThen} $SjAppPid = 0 ${|} ${ExitDo} ${|}
    System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i $SjAppPid) p .r6'
    ${If} $6 P<> 0
      System::Call 'kernel32::QueryFullProcessImageNameW(p r6, i 0, w .r7, *i 1024)'
      Call SjIsOurApp
      ${If} $8 = 1
        System::Call 'kernel32::TerminateProcess(p r6, i 0)'
        System::Call 'kernel32::WaitForSingleObject(p r6, i 5000)'
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r6)'
    ${EndIf}
    IntOp $R2 $R2 + 1
  ${LoopUntil} $R2 > 5
  !insertmacro SjTrace "SjCloseApp end"
FunctionEnd

; ------------------------------------------------- folder for all accounts ---
; The App in this folder is started for every account, and its uninstaller runs
; as administrator, so no ordinary account may be able to change it.

; in $3 = SID, out $4 = 1 for Windows itself and administrators
Function SjTrustedSid
  StrCpy $4 ""
  System::Call 'advapi32::ConvertSidToStringSidW(p r3, *w .r4)'
  ${If} $4 == "S-1-5-18"        ; SYSTEM
  ${OrIf} $4 == "S-1-5-32-544"  ; Administrators
  ${OrIf} $4 == "S-1-3-0"       ; creator / owner: the owner is checked by itself
  ${OrIf} $4 == "S-1-3-4"
  ${OrIf} $4 == "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464" ; TrustedInstaller
    StrCpy $4 1
  ${Else}
    StrCpy $4 0
  ${EndIf}
FunctionEnd

; Out: $0 = 1 when only trusted accounts have a right of $SjAclMask on $SjAclDir,
; 0 when others have, 2 when Windows does not tell. $SjAclInherit = 1 also counts
; what new files in the folder would get.
Function SjAclOk
  StrCpy $0 2
  System::Call 'kernel32::GetFileAttributesW(w "$SjAclDir") i .r1'
  ${IfThen} $1 = -1 ${|} Return ${|}
  IntOp $1 $1 & 0x400
  ${If} $1 <> 0 ; a link: its target may be anywhere
    StrCpy $0 0
    Return
  ${EndIf}
  ; SE_FILE_OBJECT, OWNER | DACL
  System::Call 'advapi32::GetNamedSecurityInfoW(w "$SjAclDir", i 1, i 5, *p .r3, p 0, *p .r2, p 0, *p .r1) i .r5'
  ${IfThen} $5 <> 0 ${|} Return ${|}
  StrCpy $0 0
  Call SjTrustedSid
  ${If} $4 = 1
  ${AndIf} $2 P<> 0 ; no list at all: everybody may do everything
    System::Call '*$2(&i1, &i1, &i2, &i2 .r6)'
    StrCpy $0 1
    StrCpy $5 0
    ${DoWhile} $5 < $6
      System::Call 'advapi32::GetAce(p r2, i r5, *p .r7) i .r8'
      ${If} $8 = 0
        StrCpy $0 0
        ${ExitDo}
      ${EndIf}
      System::Call '*$7(&i1 .r8, &i1 .r9, &i2, i .r3)'
      IntOp $3 $3 & $SjAclMask
      IntOp $9 $9 & 8 ; only for new files in it
      ${If} $8 <> 1 ; 1 = denies
      ${AndIf} $3 <> 0
        ${If} $9 = 0
        ${OrIf} $SjAclInherit = 1
          IntOp $3 $7 + 8
          Call SjTrustedSid
          ${If} $4 <> 1
            StrCpy $0 0
            ${ExitDo}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      IntOp $5 $5 + 1
    ${Loop}
  ${EndIf}
  System::Call 'kernel32::LocalFree(p r1)'
FunctionEnd

; Any change: write, delete, permissions, owner, all / write (generic).
!define SJ_ACL_CHANGE 0x500D0156
; Enough to move a parent folder away and put another one in its place.
!define SJ_ACL_REPLACE 0x100D0040
!define SJ_ACL_ROOT 0x100C0040 ; a drive itself cannot be moved

; Can $SjAclPath be used for all accounts? Out: $SjAclState
;   0 no   1 yes, create it with own permissions   2 yes, as it is
;   3 yes, but it is empty and open: make it again   4 cannot be read
Function SjCheckShared
  !insertmacro SjTrace "SjCheckShared"
  StrCpy $SjAclState 0
  ${Do}
    StrCpy $0 $SjAclPath 1 -1
    ${IfThen} $0 != "\" ${|} ${ExitDo} ${|}
    StrCpy $SjAclPath $SjAclPath -1
  ${Loop}
  System::Call 'kernel32::GetFullPathNameW(w "$SjAclPath", i ${NSIS_MAX_STRLEN}, w .r0, p 0)'
  ${IfThen} $0 != $SjAclPath ${|} Return ${|} ; "..", trailing dots and the like
  StrCpy $0 $SjAclPath 2 1
  ${IfThen} $0 != ":\" ${|} Return ${|}
  StrCpy $0 $SjAclPath 3
  System::Call 'kernel32::GetDriveTypeW(w r0) i .r1'
  ${IfThen} $1 <> 3 ${|} Return ${|} ; built-in drives only

  ; (FileExists says no for a drive such as C:\)
  StrCpy $SjAclDir $SjAclPath
  System::Call 'kernel32::GetFileAttributesW(w "$SjAclDir") i .r1'
  ${If} $1 <> -1
    StrCpy $SjAclMask ${SJ_ACL_CHANGE}
    StrCpy $SjAclInherit 1
    Call SjAclOk
    ${If} $0 = 1
      StrCpy $SjAclState 2
    ${ElseIf} $0 = 2
      StrCpy $SjAclState 4
      Return
    ${Else}
      ; Files may have been put there on purpose, with their own permissions.
      ${DirState} "$SjAclDir" $0
      ${IfThen} $0 <> 0 ${|} Return ${|}
      StrCpy $SjAclState 3
    ${EndIf}
  ${EndIf}

  ${Do}
    ${GetParent} "$SjAclDir" $SjAclDir
    ${If} $SjAclDir == ""
      StrCpy $SjAclState 0
      Return
    ${EndIf}
    StrLen $0 $SjAclDir
    ${IfThen} $0 = 2 ${|} StrCpy $SjAclDir "$SjAclDir\" ${|}
    System::Call 'kernel32::GetFileAttributesW(w "$SjAclDir") i .r1'
    ${If} $1 <> -1
      ${If} $SjAclState = 0 ; nearest folder that exists
        StrCpy $SjAclMask ${SJ_ACL_CHANGE}
        StrCpy $SjAclInherit 1
        Call SjAclOk
        StrCpy $SjAclState 1
        ${IfThen} $0 = 1 ${|} StrCpy $SjAclState 2 ${|} ; new folders get good permissions
      ${EndIf}
      StrLen $1 $SjAclDir
      StrCpy $SjAclMask ${SJ_ACL_REPLACE}
      ${IfThen} $1 = 3 ${|} StrCpy $SjAclMask ${SJ_ACL_ROOT} ${|}
      StrCpy $SjAclInherit 0
      Call SjAclOk
      ${If} $0 = 0
        StrCpy $SjAclState 0
        Return
      ${ElseIf} $0 = 2
        StrCpy $SjAclState 4
        Return
      ${EndIf}
    ${EndIf}
    StrLen $1 $SjAclDir
  ${LoopUntil} $1 = 3
  !insertmacro SjTrace "SjCheckShared end $SjAclState"
FunctionEnd

; Creates $INSTDIR so that administrators change it and everybody runs it. The
; permissions are part of creating it, there is no moment without them.
; Out: $0 = 1 done and checked.
Function SjMakeShared
  !insertmacro SjTrace "SjMakeShared"
  StrCpy $SjAclPath $INSTDIR
  Call SjCheckShared
  ${If} $SjAclState = 2
    StrCpy $0 1
    Return
  ${EndIf}
  ${If} $SjAclState <> 1
  ${AndIf} $SjAclState <> 3
    StrCpy $0 0
    Return
  ${EndIf}
  ${IfThen} $SjAclState = 3 ${|} RMDir "$SjAclPath" ${|}

  ; first missing folder; those below it inherit
  StrCpy $R1 $SjAclPath
  ${Do}
    ${GetParent} "$R1" $0
    StrLen $1 $0
    ${IfThen} $1 <= 2 ${|} ${ExitDo} ${|}
    ${IfThen} ${FileExists} "$0" ${|} ${ExitDo} ${|}
    StrCpy $R1 $0
  ${Loop}
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)", i 1, *p .r2, p 0) i .r0'
  ${IfThen} $0 = 0 ${|} Return ${|}
  System::Call '*(i 12, p r2, i 0) p .r3'
  ; Fails when somebody else has just made the same folder.
  System::Call 'kernel32::CreateDirectoryW(w R1, p r3) i .r0'
  System::Free $3
  System::Call 'kernel32::LocalFree(p r2)'
  ${IfThen} $0 = 0 ${|} Return ${|}
  CreateDirectory "$SjAclPath"
  Call SjCheckShared
  StrCpy $0 1
  ${If} $SjAclState <> 2
  ${OrIfNot} ${FileExists} "$SjAclPath"
    RMDir "$SjAclPath"
    RMDir "$R1"
    StrCpy $0 0
  ${EndIf}
  !insertmacro SjTrace "SjMakeShared end $0"
FunctionEnd

; First step of the install section: nothing may hold files in $INSTDIR, and an
; .msi copy that this install replaces is removed first.
!macro SJPRO_SECTION_BEGIN
  Call SjPrepareFolder
!macroend

; $0 = 1 when Windows will delete or replace a file below $INSTDIR at the next
; restart. A new file of the same name would go with it.
Function SjRestartPending
  !insertmacro SjTrace "SjRestartPending"
  StrCpy $0 0
  ; HKLM, KEY_QUERY_VALUE | KEY_WOW64_64KEY
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "SYSTEM\CurrentControlSet\Control\Session Manager", i 0, i 0x101, *p .r1) i .r2'
  ${IfThen} $2 <> 0 ${|} Return ${|}
  StrCpy $3 0
  System::Call 'advapi32::RegQueryValueExW(p r1, w "PendingFileRenameOperations", p 0, p 0, p 0, *i r3r3) i .r2'
  ${If} $2 = 0
  ${AndIf} $3 > 2
    IntOp $4 $3 + 4 ; always ends with zeros
    System::Alloc $4
    Pop $5
    System::Call 'advapi32::RegQueryValueExW(p r1, w "PendingFileRenameOperations", p 0, p 0, p r5, *i r3r3) i .r2'
    ${If} $2 = 0
      StrCpy $6 $5
      IntOp $4 $5 + $3
      ${DoWhile} $6 < $4
        ; Entries look like \??\C:\x, *1\??\C:\x or !\??\C:\x.
        System::Call 'kernel32::lstrlenW(p r6) i .r7'
        System::Call 'kernel32::lstrcpynW(w .r8, p r6, i ${NSIS_MAX_STRLEN})'
        StrCpy $9 0
        ${DoWhile} $9 < 5
          StrCpy $2 $8 4 $9
          ${If} $2 == "\??\"
            IntOp $9 $9 + 4
            StrLen $2 "$INSTDIR\"
            StrCpy $2 $8 $2 $9
            ${If} $2 == "$INSTDIR\"
              ; A folder on the list is only removed when it is empty.
              StrCpy $2 $8 "" $9
              ${IfNot} ${FileExists} "$2\*.*"
                StrCpy $0 1
              ${EndIf}
            ${EndIf}
            ${ExitDo}
          ${EndIf}
          IntOp $9 $9 + 1
        ${Loop}
        IntOp $7 $7 + 1
        IntOp $7 $7 * 2
        IntOp $6 $6 + $7
      ${Loop}
    ${EndIf}
    System::Free $5
  ${EndIf}
  System::Call 'advapi32::RegCloseKey(p r1)'
  !insertmacro SjTrace "SjRestartPending end $0"
FunctionEnd

Function SjPrepareFolder
  !insertmacro SjTrace "SjPrepareFolder"
  ; Also when an earlier attempt stopped for this and nobody restarted.
  Call SjRestartPending
  ${IfThen} $0 = 1 ${|} Abort "$(sjRestartFirst)" ${|}

  ; A new place for all accounts must be safe. An existing install stays where
  ; it is, and Program Files is protected by Windows.
  ; Another administrator's copy cannot read where the .msi is and only has /D.
  StrCpy $1 0
  ${If} $SjMsiCode != ""
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $1 1
  ${EndIf}
  ${If} $SjScope == "AllUsers"
  ${AndIf} $INSTDIR != $SjStdAll
  ${AndIf} $INSTDIR != $SjAllDir
  ${AndIf} $1 = 0
    Call SjMakeShared
    ${IfThen} $0 <> 1 ${|} Abort "$(sjSharedFolder)" ${|}
  ${EndIf}

  ${If} $SjMsiCode != ""
    ; Enough room for the new version? Afterwards the old one is gone.
    StrCpy $0 $INSTDIR 3
    IntOp $R5 ${ESTIMATEDSIZE} + 1023
    IntOp $R5 $R5 / 1024
    System::Call 'kernel32::GetDiskFreeSpaceExW(w r0, *l .r2, p 0, p 0) i .r1'
    ${If} $1 <> 0
      System::Int64Op $2 / 1048576
      Pop $R6
      ${IfThen} $R6 < $R5 ${|} Abort "$(sjNoSpace)" ${|}
    ${EndIf}
  ${EndIf}

  Call SjFindApp
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    ; In-app update: the App is closing itself. Give it 10 seconds.
    StrCpy $R3 0
    ${DoWhile} $SjAppPid <> 0
      ${IfThen} $R3 >= 20 ${|} ${ExitDo} ${|}
      Sleep 500
      IntOp $R3 $R3 + 1
      Call SjFindApp
    ${Loop}
  ${ElseIf} $SjAppPid <> 0
  ${AndIf} $SjClose <> 1
    ; Opened again after the "still running" page.
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(sjRunningAsk)" IDOK +2
      Abort "$(sjRunningTitle)"
  ${EndIf}
  ${If} $SjAppPid <> 0
    Call SjCloseApp
    ${IfThen} $SjAppPid <> 0 ${|} Abort "$(sjCannotClose)" ${|}
    Sleep 500
  ${EndIf}

  ${If} $SjMsiCode != ""
    ; A bundled server left running would make Windows Installer postpone the
    ; removal to the next restart, which would then delete the new files.
    !ifmacrodef NSIS_HOOK_PREINSTALL
      !insertmacro NSIS_HOOK_PREINSTALL
    !endif
    DetailPrint "$(sjRemovingMsi)"
    ExecWait '"$SYSDIR\msiexec.exe" /x $SjMsiCode /qn /norestart REBOOT=ReallySuppress' $0
    !insertmacro SjTrace "msiexec $0"
    ${If} $0 = 3010 ; removed, Windows wants a restart to clean up
    ${OrIf} $0 = 1641
      ; A file that is still here may be on the list of files to delete then.
      StrCpy $1 0
      ${If} ${FileExists} "$INSTDIR\*.*"
        ${GetSize} "$INSTDIR" "/G=1" $0 $1 $2
      ${EndIf}
      ${IfThen} $1 <> 0 ${|} Abort "$(sjRestartFirst)" ${|}
    ${ElseIf} $0 <> 0
    ${AndIf} $0 <> 1605 ; already gone
      Abort "$(sjMsiFailed)"
    ${EndIf}
    Call SjRestartPending
    ${IfThen} $0 = 1 ${|} Abort "$(sjRestartFirst)" ${|}
    ${If} $INSTDIR != $SjStdAll
      Call SjMakeShared ; as before when that is not possible here
    ${EndIf}
  ${EndIf}
  !insertmacro SjTrace "SjPrepareFolder end"
FunctionEnd

; Last step of the install section, in place of the upstream desktop shortcut.
!macro SJPRO_SECTION_END
  ${If} $SjDesktop = 1
    Call CreateOrUpdateDesktopShortcut ; does nothing for an existing install
  ${EndIf}
  ${If} $SjLogin = 1
    WriteRegStr SHCTX "${SJ_RUNKEY}" "${PRODUCTNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe"'
  ${EndIf}
  SetAutoClose true
!macroend

; Shows "Copying x" under the title instead of the NSIS "Extract: x".
!macro SJPRO_COPYING FILE
  SetDetailsPrint both
  DetailPrint "$(sjCopying) ${FILE}"
  SetDetailsPrint none
!macroend
!macro SJPRO_COPIED
  SetDetailsPrint both
!macroend

; -------------------------------------------------------------- look of pages ---

!define SJ_UN ""
!include "${SJPRO_DIR}\look.nsh"
!define MUI_CUSTOMFUNCTION_GUIINIT SjGuiInit

; Shield on the first button and the note next to it, when "all users" needs a prompt.
Function SjShowShield
  !insertmacro SjTrace "SjShowShield"
  StrCpy $SjShieldOn 0
  StrCpy $R4 ${SW_HIDE}
  ${If} $SjScope == "AllUsers"
  ${AndIf} $MultiUser.Privileges != "Admin"
    StrCpy $SjShieldOn 1
    StrCpy $R4 ${SW_SHOWNA}
  ${EndIf}
  ShowWindow $SjNote $R4
  ShowWindow $SjShield $R4
  ${If} $SjContrast = 1
    SendMessage $SjNext 0x160C 0 $SjShieldOn ; BCM_SETSHIELD
  ${EndIf}
  System::Call 'user32::InvalidateRect(p $SjNext, p 0, i 1)'
  !insertmacro SjTrace "SjShowShield end"
FunctionEnd

; ------------------------------------------------- page 1: options / update ---

Page custom SjOptionsPage SjOptionsLeave
Function SjOptionsPage
  !insertmacro SjTrace "SjOptionsPage"
  ${If} $PassiveMode = 1
  ${OrIf} $SjElevated = 1
    Abort
  ${EndIf}
  Call SjNewPage
  ${If} $SjExisting = 1
    Call SjUpdateContent
  ${Else}
    Call SjOptionsContent
  ${EndIf}
  Call SjShowShield
  nsDialogs::Show
  !insertmacro SjTrace "SjOptionsPage end"
FunctionEnd

Function SjOptionsContent
  !insertmacro SjTrace "SjOptionsContent"
  StrCpy $R1 "$(sjInstallTitle)"
  StrCpy $R2 "$(sjVersion)"
  Call SjBand
  !insertmacro SjLabel $R3 140 520 2000 90 "$(sjWho)" ${SJ_MUTED}
  StrCpy $R6 0
  StrCpy $R7 1
  ${If} $SjScope == "AllUsers"
    StrCpy $R6 1
    StrCpy $R7 0
  ${EndIf}
  !insertmacro SjCheck $SjRadioMe FirstRadioButton 140 628 620 "$(sjMe)" $R7
  !insertmacro SjCheck $SjRadioAll AdditionalRadioButton 140 758 620 "$(sjAll)" $R6
  ${NSD_OnClick} $SjRadioMe SjOnScope
  ${NSD_OnClick} $SjRadioAll SjOnScope
  !insertmacro SjLabel $R3 820 633 2350 90 "$(sjMeHint)" ${SJ_MUTED}
  !insertmacro SjLabel $R3 820 763 2350 90 "$(sjAllHint)" ${SJ_MUTED}

  !insertmacro SjLabel $R3 140 970 2000 90 "$(sjFolder)" ${SJ_MUTED}
  ; Edit box: a one-pixel frame, its background, and a borderless edit centred in it.
  !insertmacro SjLabelEx $SjFrame 140 1075 2470 140 "" 0
  StrCpy $5 "${__NSD_Text_STYLE}|${WS_GROUP}"
  ${If} $SjContrast = 1
    StrCpy $5 "$5|0x800000" ; WS_BORDER
  ${Else}
    IntOp $1 $1 + 1
    IntOp $2 $2 + 1
    IntOp $3 $3 - 2
    IntOp $4 $4 - 2
    Push $5
    StrCpy $5 ${SJ_WS_STATIC}
    StrCpy $6 $SjPage
    Call SjMakeStatic
    SetCtlColors $0 "" ${SJ_INSET}
    StrCpy $R3 $0
    Pop $5
    StrCpy $0 7
    Call SjScale
    IntOp $1 $1 + $0
    IntOp $3 $3 - $0
    IntOp $3 $3 - $0
    StrCpy $0 17
    Call SjScale
    IntOp $6 $4 - $0
    IntOp $6 $6 / 2
    IntOp $2 $2 + $6
    StrCpy $4 $0
  ${EndIf}
  nsDialogs::CreateControl EDIT "$5" 0 $1 $2 $3 $4 "$INSTDIR"
  Pop $SjEdit
  ; Frame and background go below the edit box, not the edit box above them:
  ; the stacking order is also the Tab order.
  ${If} $SjContrast <> 1
    System::Call 'user32::SetWindowPos(p R3, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  ${EndIf}
  System::Call 'user32::SetWindowPos(p $SjFrame, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  !insertmacro SjColor $SjEdit ${SJ_FG} ${SJ_INSET}
  ${NSD_OnChange} $SjEdit SjOnEdit
  !insertmacro SjPush $R3 2670 1075 500 "$(sjChange)"
  ${NSD_OnClick} $R3 SjOnBrowse
  !insertmacro SjIcon $SjErrorIcon "error" 140 1268 14
  !insertmacro SjLabelEx $SjHint 140 1265 2480 90 "" 0
  !insertmacro SjControl $SjDefaultLink Link 2470 1260 700 100 "$(sjUseDefault)"
  !insertmacro SjColor $SjDefaultLink ${SJ_ACCENT} ${SJ_PAGE}
  ; Underlined, and as wide as its text so that it ends at the right margin.
  StrCpy $0 12
  Call SjScale
  IntOp $0 0 - $0
  System::Call 'gdi32::CreateFontW(i r0, i 0, i 0, i 0, i 400, i 0, i 1, i 0, i 1, i 0, i 0, i 5, i 0, w "$(^Font)") p .R4'
  SendMessage $SjDefaultLink ${WM_SETFONT} $R4 0
  System::Call 'user32::GetDC(p $SjPage) p .r8'
  System::Call 'gdi32::SelectObject(p r8, p R4)'
  System::Call '*(i, i) p .r9'
  StrCpy $R5 "$(sjUseDefault)"
  StrLen $7 $R5
  System::Call 'gdi32::GetTextExtentPoint32W(p r8, w R5, i r7, p r9)'
  System::Call '*$9(i .R6, i)'
  System::Free $9
  System::Call 'user32::ReleaseDC(p $SjPage, p r8)'
  IntOp $R6 $R6 + 4
  StrCpy $1 3170
  StrCpy $2 1260
  StrCpy $3 100
  StrCpy $4 100
  Call SjMap
  IntOp $1 $1 - $R6
  System::Call 'user32::SetWindowPos(p $SjDefaultLink, p 0, i r1, i r2, i R6, i r4, i 0x14)'
  ${NSD_OnClick} $SjDefaultLink SjOnDefault

  !insertmacro SjLabel $R3 140 1480 2000 90 "$(sjOptions)" ${SJ_MUTED}
  !insertmacro SjCheck $SjCheckDesktop CheckBox 140 1588 1020 "$(sjDesktop)" $SjDesktop
  !insertmacro SjCheck $SjCheckLogin CheckBox 1180 1588 1020 "$(sjLogin)" $SjLogin
  !insertmacro SjCheck $SjCheckOpen CheckBox 2220 1588 950 "$(sjOpen)" $SjOpen
  !insertmacro SjButtons "$(sjInstall)" 500 "$(^CancelBtn)"
  StrCpy $SjFrameNow ""
  Call SjValidate
  ${NSD_CreateTimer} SjOnTimer 150
  !insertmacro SjTrace "SjOptionsContent end"
FunctionEnd

Function SjUpdateContent
  !insertmacro SjTrace "SjUpdateContent"
  ${If} $SjCompare = 1
    StrCpy $R1 "$(sjUpdateTitle)"
  ${ElseIf} $SjCompare = 0
    StrCpy $R1 "$(sjRepairTitle)"
  ${Else}
    StrCpy $R1 "$(sjDowngradeTitle)"
  ${EndIf}
  StrCpy $R2 "$(sjAlready)"
  Call SjBand
  !insertmacro SjLabel $R3 140 540 600 90 "$(sjNow)" ${SJ_MUTED}
  !insertmacro SjLabel $R3 960 540 900 90 "$(sjNext)" ${SJ_MUTED}
  !insertmacro SjLabel $R3 140 640 520 170 "$SjOldVersion" ${SJ_MUTED}
  SendMessage $R3 ${WM_SETFONT} $SjFontVersion 1
  !insertmacro SjIcon $R3 "arrow" 670 675 18
  !insertmacro SjLabel $R3 960 640 1200 170 "${VERSION}" ${SJ_FG}
  SendMessage $R3 ${WM_SETFONT} $SjFontVersion 1

  !insertmacro SjLabel $R3 140 950 580 90 "$(sjFolder)" ${SJ_MUTED}
  !insertmacro SjLabelEx $R3 740 950 2430 90 "$INSTDIR" 0x8000 ; SS_PATHELLIPSIS
  !insertmacro SjColor $R3 ${SJ_FG} ${SJ_PAGE}
  !insertmacro SjLabel $R3 140 1080 580 90 "$(sjUsers)" ${SJ_MUTED}
  ${If} $SjScope == "AllUsers"
    !insertmacro SjLabel $R3 740 1080 2430 90 "$(sjAll)" ${SJ_FG}
  ${Else}
    !insertmacro SjLabel $R3 740 1080 2430 90 "$(sjMe)" ${SJ_FG}
  ${EndIf}
  !insertmacro SjLabel $R3 140 1210 580 90 "$(sjKeep)" ${SJ_MUTED}
  !insertmacro SjLabel $R3 740 1210 2430 90 "$(sjKeepWhat)" ${SJ_FG}
  !insertmacro SjCheck $SjCheckOpen CheckBox 140 1448 1500 "$(sjOpenUpdated)" $SjOpen
  StrCpy $R1 "$(sjInstall)"
  ${IfThen} $SjCompare = 1 ${|} StrCpy $R1 "$(sjUpdate)" ${|}
  !insertmacro SjButtons "$R1" 500 "$(^CancelBtn)"
  !insertmacro SjTrace "SjUpdateContent end"
FunctionEnd

Function SjOptionsLeave
  !insertmacro SjTrace "SjOptionsLeave"
  ${NSD_GetState} $SjCheckOpen $SjOpen
  ${If} $SjExisting <> 1
    ${NSD_GetState} $SjCheckDesktop $SjDesktop
    ${NSD_GetState} $SjCheckLogin $SjLogin
    Call SjValidate
    ${IfThen} $SjError != "" ${|} Abort ${|}
    ${NSD_GetText} $SjEdit $INSTDIR
    Call SjTrimDir
  ${EndIf}
  Call SjFindApp
  ${IfThen} $SjAppPid <> 0 ${|} Return ${|} ; next: the "still running" page
  Call SjInstallAsAdmin
  ${IfThen} $0 <> 0 ${|} Abort ${|}
  !insertmacro SjTrace "SjOptionsLeave end"
FunctionEnd

; "All users" without administrator rights: install in an administrator copy.
; Out: $0 = 0 go on, 1 stay (refused, cancelled or failed; nothing is lost).
Function SjInstallAsAdmin
  !insertmacro SjTrace "SjInstallAsAdmin"
  StrCpy $0 0
  ${If} $SjScope != "AllUsers"
  ${OrIf} $MultiUser.Privileges == "Admin"
  ${OrIf} $SjDone = 1
    Return
  ${EndIf}
  Call SjElevate
  ${If} $0 == "0"
    StrCpy $SjDone 1
  ${Else}
    ShowWindow $HWNDPARENT ${SW_SHOW}
    BringToFront
    StrCpy $0 1
  ${EndIf}
  !insertmacro SjTrace "SjInstallAsAdmin end"
FunctionEnd

Function SjTrimDir
  !insertmacro SjTrace "SjTrimDir"
  ${Do}
    StrCpy $0 $INSTDIR 1 -1
    ${IfThen} $0 != "\" ${|} ${ExitDo} ${|}
    StrCpy $INSTDIR $INSTDIR -1
  ${Loop}
  !insertmacro SjTrace "SjTrimDir end"
FunctionEnd

Function SjOnScope
  !insertmacro SjTrace "SjOnScope"
  Pop $0
  ${NSD_GetText} $SjEdit $R0
  ${NSD_GetState} $SjRadioAll $0
  ; Move the folder along, unless the person picked their own.
  ${If} $0 = 1
    StrCpy $SjScope "AllUsers"
    ${If} $R0 == $SjDirMe
    ${OrIf} $R0 == $SjStdMe
      ${NSD_SetText} $SjEdit $SjDirAll
    ${EndIf}
  ${Else}
    StrCpy $SjScope "CurrentUser"
    ${If} $R0 == $SjDirAll
    ${OrIf} $R0 == $SjStdAll
      ${NSD_SetText} $SjEdit $SjDirMe
    ${EndIf}
  ${EndIf}
  Call SjApplyScope
  Call SjShowShield
  Call SjValidate
  !insertmacro SjTrace "SjOnScope end"
FunctionEnd

Function SjOnEdit
  !insertmacro SjTrace "SjOnEdit"
  Pop $0
  Call SjValidate
  !insertmacro SjTrace "SjOnEdit end"
FunctionEnd

Function SjOnDefault
  !insertmacro SjTrace "SjOnDefault"
  Pop $0
  ${If} $SjScope == "AllUsers"
    ${NSD_SetText} $SjEdit $SjStdAll
  ${Else}
    ${NSD_SetText} $SjEdit $SjStdMe
  ${EndIf}
  ${NSD_SetFocus} $SjEdit
  !insertmacro SjTrace "SjOnDefault end"
FunctionEnd

Function SjOnBrowse
  !insertmacro SjTrace "SjOnBrowse"
  Pop $0
  ${NSD_GetText} $SjEdit $R0
  nsDialogs::SelectFolderDialog "$(sjPickFolder)" "$R0"
  Pop $R0
  ${If} $R0 != "error"
    ; Always a folder of its own, so uninstalling never touches other files.
    ${GetFileName} $R0 $0
    ${If} $0 != "${PRODUCTNAME}"
      StrCpy $0 $R0 1 -1
      ${If} $0 == "\"
        StrCpy $R0 "$R0${PRODUCTNAME}"
      ${Else}
        StrCpy $R0 "$R0\${PRODUCTNAME}"
      ${EndIf}
    ${EndIf}
    ${NSD_SetText} $SjEdit $R0
  ${EndIf}
  !insertmacro SjTrace "SjOnBrowse end"
FunctionEnd

; Edge of the folder box: red for an error, bright while typing in it.
Function SjFrameColor
  StrCpy $1 "normal"
  System::Call 'user32::GetFocus() p .r0'
  ${IfThen} $0 = $SjEdit ${|} StrCpy $1 "focus" ${|}
  ${IfThen} $SjError != "" ${|} StrCpy $1 "error" ${|}
  ${IfThen} $1 == $SjFrameNow ${|} Return ${|}
  StrCpy $SjFrameNow $1
  ${If} $1 == "error"
    !insertmacro SjColor $SjFrame "" ${SJ_DANGER}
  ${ElseIf} $1 == "focus"
    !insertmacro SjColor $SjFrame "" ${SJ_ACCENT}
  ${Else}
    !insertmacro SjColor $SjFrame "" ${SJ_INPUT}
  ${EndIf}
  System::Call 'user32::InvalidateRect(p $SjFrame, p 0, i 1)'
FunctionEnd
; nsDialogs does not tell when the focus moves.
Function SjOnTimer
  Push $0
  Push $1
  Call SjFrameColor
  Pop $1
  Pop $0
FunctionEnd

; Checks the folder without creating anything. Sets $SjError and the line below
; the folder, and enables or disables the install button.
Function SjValidate
  !insertmacro SjTrace "SjValidate"
  ${NSD_GetText} $SjEdit $R0
  StrCpy $SjError ""
  StrCpy $R9 ""

  ; ---- full path: X:\folder or \\server\share\folder, no forbidden characters
  StrCpy $0 $R0 2 1
  StrCpy $1 $R0 2
  StrCpy $2 $R0 1 3
  ${If} $0 == ":\"
  ${AndIf} $2 != ""
  ${AndIf} $2 != "\"
    StrCpy $R8 3
  ${ElseIf} $1 == "\\"
    StrCpy $R8 2
  ${Else}
    StrCpy $SjError "$(sjBadPath)"
  ${EndIf}
  ${If} $SjError == ""
    ${Do}
      StrCpy $0 $R0 1 $R8
      ${IfThen} $0 == "" ${|} ${ExitDo} ${|}
      ${If} $0 == "<"
      ${OrIf} $0 == ">"
      ${OrIf} $0 == ":"
      ${OrIf} $0 == "/"
      ${OrIf} $0 == '"'
      ${OrIf} $0 == "|"
      ${OrIf} $0 == "?"
      ${OrIf} $0 == "*"
        StrCpy $SjError "$(sjBadPath)"
        ${ExitDo}
      ${EndIf}
      IntOp $R8 $R8 + 1
    ${Loop}
  ${EndIf}

  ${If} $SjError == ""
    ; ---- nearest folder that exists
    StrCpy $R7 $R0
    StrCpy $R6 1 ; 1 = the folder itself exists
    ${Do}
      ${IfThen} $R7 == "" ${|} ${ExitDo} ${|}
      StrCpy $0 $R7 1 -1
      ${If} $0 == ":"
        StrCpy $R7 "$R7\"
      ${EndIf}
      System::Call 'kernel32::GetFileAttributesW(w R7) i .r0'
      ${If} $0 <> -1
        IntOp $0 $0 & 0x10
        ${IfThen} $0 = 0 ${|} StrCpy $SjError "$(sjBadPath)" ${|} ; a file is in the way
        ${ExitDo}
      ${EndIf}
      StrCpy $R6 0
      StrCpy $0 $R7 1 -1
      ${If} $0 == "\"
        StrLen $1 $R7
        ${If} $1 <= 3
          StrCpy $R7 "" ; no such drive
        ${Else}
          StrCpy $R7 $R7 -1
        ${EndIf}
      ${Else}
        ${GetParent} $R7 $R7
      ${EndIf}
    ${Loop}
    ${IfThen} $R7 == "" ${|} StrCpy $SjError "$(sjNoDrive)" ${|}
  ${EndIf}

  ${If} $SjError == ""
    ; ---- may we write there? Opening the folder asks Windows, nothing is created.
    ; For all users the administrator copy has the rights, so there is nothing to ask.
    ${If} $SjScope != "AllUsers"
    ${OrIf} $MultiUser.Privileges == "Admin"
      StrCpy $0 4 ; add a subfolder
      ${IfThen} $R6 = 1 ${|} StrCpy $0 6 ${|} ; add files and subfolders
      System::Call 'kernel32::CreateFileW(w R7, i r0, i 7, p 0, i 3, i 0x02000000, p 0) i .r1'
      ${If} $1 = -1
        StrCpy $SjError "$(sjNotWritable)"
      ${Else}
        System::Call 'kernel32::CloseHandle(p r1)'
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $SjError == ""
  ${AndIf} $SjScope == "AllUsers"
    ; ---- for all accounts: could others change the App there?
    StrCpy $SjAclPath $R0
    ${If} $R0 != $SjStdAll
      Call SjCheckShared
      ${If} $SjAclState = 0
        StrCpy $SjError "$(sjSharedFolder)"
      ${EndIf}
      ; 4: the administrator copy can read it and decides
    ${EndIf}
  ${EndIf}

  ${If} $SjError == ""
    ; ---- free space
    IntOp $R5 ${ESTIMATEDSIZE} + 1023
    IntOp $R5 $R5 / 1024 ; MB needed
    System::Call 'kernel32::GetDiskFreeSpaceExW(w R7, *l .r0, p 0, p 0) i .r1'
    System::Int64Op $0 / 1048576
    Pop $R6 ; MB free
    ${If} $1 = 0
      StrCpy $R9 "$(sjNeeds)"
    ${Else}
      ${If} $R6 < $R5
        StrCpy $SjError "$(sjNoSpace)"
      ${EndIf}
      ${If} $R6 >= 1024
        IntOp $R6 $R6 / 1024
        StrCpy $R6 "$R6 GB"
      ${Else}
        StrCpy $R6 "$R6 MB"
      ${EndIf}
      StrCpy $R8 $R0 2
      ${If} $R8 == "\\"
        StrCpy $R9 "$(sjNeedsShare)"
      ${Else}
        StrCpy $R9 "$(sjNeedsDrive)"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; ---- show it
  GetDlgItem $R4 $HWNDPARENT 1
  ${If} $SjError == ""
    EnableWindow $R4 1
    EnableWindow $SjNext 1
    ShowWindow $SjErrorIcon ${SW_HIDE}
    ShowWindow $SjDefaultLink ${SW_HIDE}
    !insertmacro SjMove $SjHint 140 1265 3030 90
    SendMessage $SjHint ${WM_SETTEXT} 0 "STR:$R9"
    !insertmacro SjColor $SjHint ${SJ_MUTED} ${SJ_PAGE}
  ${Else}
    EnableWindow $R4 0
    EnableWindow $SjNext 0
    ${If} $SjContrast <> 1
      ShowWindow $SjErrorIcon ${SW_SHOWNA}
    ${EndIf}
    ShowWindow $SjDefaultLink ${SW_SHOWNA}
    !insertmacro SjMove $SjHint 260 1265 2200 90
    SendMessage $SjHint ${WM_SETTEXT} 0 "STR:$SjError"
    !insertmacro SjColor $SjHint ${SJ_DANGER} ${SJ_PAGE}
  ${EndIf}
  System::Call 'user32::InvalidateRect(p $SjHint, p 0, i 1)'
  Call SjFrameColor
  !insertmacro SjTrace "SjValidate end"
FunctionEnd

; ------------------------------------------------ page 2: App still running ---

Page custom SjRunningPage SjRunningLeave
Function SjRunningPage
  !insertmacro SjTrace "SjRunningPage"
  ${If} $PassiveMode = 1
  ${OrIf} $SjDone = 1
  ${OrIf} $SjElevated = 1 ; the copy that started it has asked
    Abort
  ${EndIf}
  Call SjFindApp
  ${IfThen} $SjAppPid = 0 ${|} Abort ${|}
  Call SjNewPage
  StrCpy $R1 "$(sjInstallTitle)"
  ${IfThen} $SjExisting = 1 ${|} StrCpy $R1 "$(sjUpdateTitle)" ${|}
  StrCpy $R2 "$(sjVersion)"
  Call SjBand
  !insertmacro SjIcon $R3 "alert" 140 570 28
  !insertmacro SjLabel $R3 380 550 2790 120 "$(sjRunningTitle)" ${SJ_FG}
  SendMessage $R3 ${WM_SETFONT} $SjFontHeading 1
  !insertmacro SjLabel $SjBody 380 700 2790 180 "$(sjRunningBody)" ${SJ_FG}
  !insertmacro SjLabel $R3 380 890 2790 90 "$(sjRunningNote)" ${SJ_MUTED}
  !insertmacro SjPush $R3 380 1060 720 "$(sjCloseApp)"
  ${NSD_OnClick} $R3 SjOnCloseApp
  !insertmacro SjButtons "$(sjRetry)" 500 "$(^CancelBtn)"
  nsDialogs::Show
  !insertmacro SjTrace "SjRunningPage end"
FunctionEnd

Function SjOnCloseApp
  !insertmacro SjTrace "SjOnCloseApp"
  Pop $0
  ${If} $SjScope == "AllUsers"
  ${AndIf} $MultiUser.Privileges != "Admin"
    ; The administrator copy closes the App. When Windows' question is refused
    ; the App has not been touched and this page stays.
    StrCpy $SjClose 1
    Call SjInstallAsAdmin
    StrCpy $SjClose 0
    ${If} $SjDone <> 1
      Call SjFindApp
      ${If} $SjAppPid = 0 ; closed, but the install failed
      ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
        Call RunMainBinary
      ${EndIf}
      Return
    ${EndIf}
    StrCpy $SjAppPid 0
  ${Else}
    Call SjCloseApp
  ${EndIf}
  ${If} $SjAppPid = 0
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p 1, p 0)' ; go on
  ${Else}
    SendMessage $SjBody ${WM_SETTEXT} 0 "STR:$(sjCannotClose)"
  ${EndIf}
  !insertmacro SjTrace "SjOnCloseApp end"
FunctionEnd

Function SjRunningLeave
  !insertmacro SjTrace "SjRunningLeave"
  ${IfThen} $SjDone = 1 ${|} Return ${|}
  Call SjFindApp
  ${If} $SjAppPid <> 0
    ; Closing the window only hides the App in the notification area.
    SendMessage $SjBody ${WM_SETTEXT} 0 "STR:$(sjStillRunning)"
    Abort
  ${EndIf}
  Call SjInstallAsAdmin
  ${If} $0 <> 0
    SendMessage $HWNDPARENT 0x408 -1 0 ; refused: back to the first page
    Abort
  ${EndIf}
  !insertmacro SjTrace "SjRunningLeave end"
FunctionEnd

; --------------------------------------------------------- page 3: progress ---

; Hooks of the upstream MUI_PAGE_INSTFILES.
Function SjProgressPre
  !insertmacro SjTrace "SjProgressPre"
  ${If} $SjDone = 1
    SetAutoClose true ; the administrator copy did it, skip this page
    Abort
  ${EndIf}
  !insertmacro SjTrace "SjProgressPre end"
FunctionEnd

Function SjProgressShow
  StrCpy $R1 "$(sjInstalling)"
  ${IfThen} $SjExisting = 1 ${|} StrCpy $R1 "$(sjUpdating)" ${|}
  Call SjProgressLook
FunctionEnd

; ----------------------------------------------------------- page 4: finish ---

; Declared in installer.nsi, after the install page.
Function SjFinishPage
  !insertmacro SjTrace "SjFinishPage"
  ${If} ${Abort}
    ; Stopped at a file: the last text is "Copying x".
    StrLen $0 "$(sjCopying) "
    StrCpy $1 $SjFailure $0
    ${If} $1 == "$(sjCopying) "
      StrCpy $R5 $SjFailure "" $0
      StrCpy $SjFailure "$(sjCopyFailed)"
    ${EndIf}
    StrCpy $R1 "$(sjFailed)"
    Call SjFailedPage
    Return
  ${EndIf}
  ${If} $PassiveMode = 1
  ${OrIf} $SjElevated = 1
    Abort
  ${EndIf}
  ${If} $SjOpen = 1
    Call RunMainBinary
    Abort
  ${EndIf}
  ShowWindow $HWNDPARENT ${SW_SHOW}
  SetErrorLevel 0 ; "Close" is the Cancel button, but the install succeeded
  Call SjNewPage
  Call SjHero
  Call SjAllowClose
  !insertmacro SjIcon $R3 "ok" 140 1186 22
  ${If} $SjExisting = 1
    !insertmacro SjLabel $SjTitle 320 1180 2850 130 "$(sjUpdated)" ${SJ_FG}
  ${Else}
    !insertmacro SjLabel $SjTitle 320 1180 2850 130 "$(sjFinished)" ${SJ_FG}
  ${EndIf}
  SendMessage $SjTitle ${WM_SETFONT} $SjFontHeading 1
  !insertmacro SjLabel $R3 320 1350 2850 90 "$(sjReady)" ${SJ_MUTED}
  ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    !insertmacro SjLabel $R3 320 1470 2850 90 "$(sjWhereBoth)" ${SJ_MUTED}
  ${Else}
    !insertmacro SjLabel $R3 320 1470 2850 90 "$(sjWhereStart)" ${SJ_MUTED}
  ${EndIf}
  !insertmacro SjButtons "$(sjOpenApp)" 800 "$(sjClose)"
  nsDialogs::Show
  !insertmacro SjTrace "SjFinishPage end"
FunctionEnd

Function SjFinishLeave
  !insertmacro SjTrace "SjFinishLeave"
  Call RunMainBinary
  !insertmacro SjTrace "SjFinishLeave end"
FunctionEnd
