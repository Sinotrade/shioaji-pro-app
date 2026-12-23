; Entry point: tauri.conf.json points `installerHooks` here, so this file is
; included near the top of installer.nsi. It tells the template where our files
; are, then loads the desktop layer's own hooks (they stop a bundled server that
; is still running in the install folder).
!define SJPRO_DIR "${__FILEDIR__}"
!include "${SJPRO_DIR}\..\..\src-tauri\windows\hooks.nsh"
