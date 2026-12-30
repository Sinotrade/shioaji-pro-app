; Shioaji Pro uninstaller: pages in the look of the installer, scope, elevation.
; Included by installer.nsi in place of the upstream confirm page. See README.md.

!undef SJ_UN
!define SJ_UN "un."
!include "${SJPRO_DIR}\look.nsh"
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.SjGuiInit

; ---------------------------------------------------------------- start-up ---

; Replaces MULTIUSER_UNINIT: the scope is that of the install in this folder,
; and administrator rights are asked for only when it was made for all users.
Function un.SjInit
  ${GetOptions} $CMDLINE "/SJLANG=" $0
  ${IfNot} ${Errors}
    StrCpy $LANGUAGE $0
  ${EndIf}
  UserInfo::GetAccountType
  Pop $MultiUser.Privileges
  StrCpy $MultiUser.InstallMode "CurrentUser"
  ReadRegStr $0 HKLM "${UNINSTKEY}" "UninstallString"
  ${If} $0 == '"$INSTDIR\uninstall.exe"'
    StrCpy $MultiUser.InstallMode "AllUsers"
  ${EndIf}
  ${If} $MultiUser.InstallMode == "CurrentUser"
    SetShellVarContext current
    Return
  ${EndIf}
  SetShellVarContext all
  ${If} $MultiUser.Privileges != "Admin"
    ${GetParameters} $0
    ClearErrors
    ExecShell "runas" "$INSTDIR\uninstall.exe" "$0"
    ${If} ${Errors}
      SetErrorLevel 1
    ${EndIf}
    Quit
  ${EndIf}
FunctionEnd

; End of the uninstall section.
!macro SJPRO_UNINSTALL
  SetAutoClose true ; to our last page
  ${If} $UpdateMode <> 1
  ${AndIf} $MultiUser.InstallMode == "AllUsers"
    DeleteRegValue HKLM "${SJ_RUNKEY}" "${PRODUCTNAME}"
  ${EndIf}
!macroend

; ---------------------------------------------------------- page 1: question ---

UninstPage custom un.SjConfirmPage un.SjConfirmLeave
Function un.SjConfirmPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  Call un.SjNewPage
  StrCpy $R1 "$(sjRemoveTitle)"
  StrCpy $R2 "$(sjVersion)"
  Call un.SjBand
  !insertmacro SjLabel $R3 140 560 580 90 "$(sjFolder)" ${SJ_MUTED}
  !insertmacro SjLabelEx $R3 740 560 2430 90 "$INSTDIR" 0x8000 ; SS_PATHELLIPSIS
  !insertmacro SjColor $R3 ${SJ_FG} ${SJ_PAGE}
  !insertmacro SjLabel $R3 140 690 580 90 "$(sjUsers)" ${SJ_MUTED}
  ${If} $MultiUser.InstallMode == "AllUsers"
    !insertmacro SjLabel $R3 740 690 2430 90 "$(sjAll)" ${SJ_FG}
  ${Else}
    !insertmacro SjLabel $R3 740 690 2430 90 "$(sjMe)" ${SJ_FG}
  ${EndIf}
  !insertmacro SjCheck $DeleteAppDataCheckbox CheckBox 140 950 3030 "$(sjRemoveData)" 0
  !insertmacro SjLabel $R3 277 1080 2893 90 "$(sjRemoveDataHint)" ${SJ_MUTED}
  !insertmacro SjButtons "$(sjRemove)" 500 "$(^CancelBtn)"
  nsDialogs::Show
FunctionEnd

Function un.SjConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd

; ------------------------------------------------- page 2: progress, page 3 ---

; Hook of the upstream MUI_UNPAGE_INSTFILES.
Function un.SjProgressShow
  StrCpy $R1 "$(sjRemoving)"
  Call un.SjProgressLook
FunctionEnd

; Declared in installer.nsi, after the uninstall page.
Function un.SjFinishPage
  ${If} ${Abort}
    StrCpy $R1 "$(sjRemoveFailed)"
    Call un.SjFailedPage
    Return
  ${EndIf}
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
  SetErrorLevel 0 ; "Close" is the Cancel button, but the uninstall succeeded
  Call un.SjNewPage
  Call un.SjHero
  Call un.SjAllowClose
  !insertmacro SjIcon $R3 "ok" 140 1186 22
  !insertmacro SjLabel $SjTitle 320 1180 2850 130 "$(sjRemoved)" ${SJ_FG}
  SendMessage $SjTitle ${WM_SETFONT} $SjFontHeading 1
  ; A file that is in use, or that somebody put there, stays.
  StrCpy $R1 "$(sjRemovedWhat)"
  ${IfThen} ${FileExists} "$INSTDIR\*.*" ${|} StrCpy $R1 "$(sjRemovedNotAll)" ${|}
  !insertmacro SjLabelEx $R3 320 1350 2850 90 "$R1" 0x8000 ; SS_PATHELLIPSIS
  !insertmacro SjColor $R3 ${SJ_MUTED} ${SJ_PAGE}
  ${If} $DeleteAppDataCheckboxState <> 1
    !insertmacro SjLabel $R3 320 1470 2850 90 "$(sjDataKept)" ${SJ_MUTED}
  ${EndIf}
  !insertmacro SjCloseButton
  nsDialogs::Show
FunctionEnd
