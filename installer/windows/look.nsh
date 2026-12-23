; The look of our pages: window, colours, buttons, progress. Used by the installer
; and the uninstaller. NSIS wants functions of the uninstaller to be named un.*,
; so this file is included twice, with ${SJ_UN} = "" and = "un.".
; Layout numbers are tenths of a dialog unit (331 x 222 units, as in the mock-ups).

!ifndef SJ_MACROS
!define SJ_MACROS

; The scale is read once, at the start. Without this, Windows gives every control
; its own font and size when the window moves to a screen with another scale, and
; the buttons can end up outside. Now the page keeps the size it has.
!macro SjKeepScale HWND
  System::Call 'user32::SetDialogDpiChangeBehavior(p ${HWND}, i 1, i 1)' ; DDC_DISABLE_ALL, Windows 10 1703+
!macroend

!macro SjColor HWND FG BG
  ${If} $SjContrast <> 1
    SetCtlColors ${HWND} "${FG}" "${BG}"
  ${EndIf}
!macroend

!macro SjMove HWND X Y W H
  StrCpy $1 ${X}
  StrCpy $2 ${Y}
  StrCpy $3 ${W}
  StrCpy $4 ${H}
  Call ${SJ_UN}SjMap
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i r1, i r2, i r3, i r4, i 0x14)' ; NOZORDER|NOACTIVATE
!macroend

!macro SjLabelEx OUT X Y W H TEXT STYLE
  StrCpy $1 ${X}
  StrCpy $2 ${Y}
  StrCpy $3 ${W}
  StrCpy $4 ${H}
  Call ${SJ_UN}SjMap
  IntOp $5 ${SJ_WS_STATIC} | ${STYLE}
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjMakeStatic
  StrCpy ${OUT} $0
  SendMessage ${OUT} ${WM_SETTEXT} 0 "STR:${TEXT}"
!macroend

!macro SjLabel OUT X Y W H TEXT FG
  !insertmacro SjLabelEx ${OUT} ${X} ${Y} ${W} ${H} "${TEXT}" 0
  !insertmacro SjColor ${OUT} ${FG} ${SJ_PAGE}
!macroend

!macro SjDrawBegin
  Pop $1 ; control
  Pop $2 ; code
  Pop $3 ; NMCUSTOMDRAW*
  ${If} $2 <> -12 ; NM_CUSTOMDRAW
    Return
  ${EndIf}
  System::Store S
  System::Call '*$3(p, p, i, i .r4, p .r5, i, i, i .r8, i .r9, p, i .R0)'
  ${If} $4 <> 1 ; CDDS_PREPAINT
    System::Store L
    Return
  ${EndIf}
  Call ${SJ_UN}SjPaintBegin
!macroend

!macro SjDrawEnd
  Call ${SJ_UN}SjPaintEnd
  System::Store L
  ${NSD_Return} 4 ; CDRF_SKIPDEFAULT
!macroend

; Corner of the tick, percent of a box of $4 (1/16 pixel) at $6,$7. Goes to $3.
!macro SjTick X Y
  IntOp $0 $4 * ${X}
  IntOp $0 $0 / 100
  IntOp $0 $0 + $6
  IntOp $2 $4 * ${Y}
  IntOp $2 $2 / 100
  IntOp $2 $2 + $7
  System::Call '*$3(i r0, i r2)'
  IntOp $3 $3 + 8
!macroend

; A native control on the current nsDialogs page.
!macro SjControl OUT TYPE X Y W H TEXT
  StrCpy $1 ${X}
  StrCpy $2 ${Y}
  StrCpy $3 ${W}
  StrCpy $4 ${H}
  Call ${SJ_UN}SjMap
  nsDialogs::CreateControl ${__NSD_${TYPE}_CLASS} "${__NSD_${TYPE}_STYLE}" "${__NSD_${TYPE}_EXSTYLE}" $1 $2 $3 $4 "${TEXT}"
  Pop ${OUT}
!macroend

; The window of a control is larger than its picture, for the focus ring.
!macro SjCheck OUT TYPE X Y W TEXT STATE
  !insertmacro SjControl ${OUT} ${TYPE} ${X} ${Y} ${W} 100 "${TEXT}"
  ${If} $SjContrast <> 1
    StrCpy $0 2 ; the rows are too close for more
    Call ${SJ_UN}SjScale
    IntOp $1 $1 - $SjRing
    IntOp $3 $3 + $SjRing
    IntOp $2 $2 - $0
    IntOp $4 $4 + $0
    IntOp $4 $4 + $0
    System::Call 'user32::SetWindowPos(p ${OUT}, p 0, i r1, i r2, i r3, i r4, i 0x14)'
    ${NSD_OnNotify} ${OUT} ${SJ_UN}SjOnDrawCheck
  ${EndIf}
  ${If} ${STATE} = 1
    SendMessage ${OUT} ${BM_SETCHECK} 1 0
  ${EndIf}
!macroend

!macro SjPush OUT X Y W TEXT
  !insertmacro SjControl ${OUT} Button ${X} ${Y} ${W} 140 "${TEXT}"
  ${If} $SjContrast <> 1
    StrCpy $0 24
    Call ${SJ_UN}SjScale
    IntOp $4 $4 - $0
    IntOp $4 $4 / 2
    IntOp $2 $2 + $4
    IntOp $2 $2 - $SjRing
    IntOp $1 $1 - $SjRing
    IntOp $4 $SjRing * 2
    IntOp $3 $3 + $4
    IntOp $4 $4 + $0
    System::Call 'user32::SetWindowPos(p ${OUT}, p 0, i r1, i r2, i r3, i r4, i 0x14)'
    ${NSD_OnNotify} ${OUT} ${SJ_UN}SjOnDrawButton
  ${EndIf}
!macroend

; The buttons of our pages. The window's own buttons 1 and 2 send their questions
; about colours to NSIS, so they stay hidden behind ours, which press them.
; Insert after the other controls: this is also the Tab order.
!macro SjButtons NEXT NEXT_WIDTH CANCEL
  Call ${SJ_UN}SjHideButtons
  StrCpy $SjShieldOn 0
  IntOp $R5 2630 - ${NEXT_WIDTH}
  !insertmacro SjPush $SjNext $R5 2010 ${NEXT_WIDTH} "${NEXT}"
  ${NSD_OnClick} $SjNext ${SJ_UN}SjOnEnter
  !insertmacro SjPush $SjCancel 2670 2010 500 "${CANCEL}"
  ${NSD_OnClick} $SjCancel ${SJ_UN}SjOnEsc

  ; Administrator note at the left.
  StrCpy $1 140
  StrCpy $2 2035
  StrCpy $3 100
  StrCpy $4 90
  Call ${SJ_UN}SjMap
  StrCpy $0 16
  Call ${SJ_UN}SjScale
  StrCpy $3 $0
  StrCpy $4 $0
  StrCpy $5 0x44000003 ; SS_ICON, not visible yet
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjMakeStatic
  StrCpy $SjShield $0
  SendMessage $SjShield 0x170 $SjShieldIcon 0 ; STM_SETICON
  !insertmacro SjColor $SjShield "" ${SJ_PAGE}
  !insertmacro SjLabelEx $SjNote 260 2035 1800 90 "$(sjUacNote)" 0
  !insertmacro SjColor $SjNote ${SJ_MUTED} ${SJ_PAGE}
  ShowWindow $SjNote ${SW_HIDE}
  ; Focus on the first button, once the page is shown.
  System::Call 'user32::PostMessageW(p $SjPage, i 0x28, p $SjNext, p 1)' ; WM_NEXTDLGCTL
!macroend

; Icon at a dialog-unit place.
!macro SjIcon OUT NAME X Y SIZE
  StrCpy $1 ${X}
  StrCpy $2 ${Y}
  StrCpy $3 0
  StrCpy $4 0
  Call ${SJ_UN}SjMap
  StrCpy $3 ${SIZE}
  StrCpy $4 ${SIZE}
  StrCpy $5 "${NAME}"
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjImage
  StrCpy ${OUT} $0
!macroend

; The only button of a last page, in the place and colours of the first button.
!macro SjCloseButton
  Call ${SJ_UN}SjHideButtons
  StrCpy $SjShieldOn 0
  !insertmacro SjPush $SjCancel 2670 2010 500 "$(sjClose)"
  StrCpy $SjNext $SjCancel
  ${NSD_OnClick} $SjCancel ${SJ_UN}SjOnEsc
  System::Call 'user32::PostMessageW(p $SjPage, i 0x28, p $SjCancel, p 1)' ; WM_NEXTDLGCTL
!macroend

!endif ; SJ_MACROS

; ---------------------------------------------------------- drawing helpers ---

; $1-$4: tenths of dialog units in, pixels out.
Function ${SJ_UN}SjMap
  System::Call '*(i r1, i r2, i r3, i r4) p .r9'
  System::Call 'user32::MapDialogRect(p $HWNDPARENT, p r9)'
  System::Call '*$9(i .r1, i .r2, i .r3, i .r4)'
  System::Free $9
  IntOp $1 $1 + 5
  IntOp $1 $1 / 10
  IntOp $2 $2 + 5
  IntOp $2 $2 / 10
  IntOp $3 $3 + 5
  IntOp $3 $3 / 10
  IntOp $4 $4 + 5
  IntOp $4 $4 / 10
FunctionEnd

; $0: pixels at 100% in, pixels at this display scale out.
Function ${SJ_UN}SjScale
  IntOp $0 $0 * $SjDpi
  IntOp $0 $0 + 48
  IntOp $0 $0 / 96
FunctionEnd

; $1-$4 pixels, $5 style, $6 parent. Out: $0.
Function ${SJ_UN}SjMakeStatic
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i r5, i r1, i r2, i r3, i r4, p r6, p 0, p 0, p 0) p .r0'
  SendMessage $0 ${WM_SETFONT} $SjFont 0
  ; Later controls are drawn over earlier ones (the band and the edit frame).
  System::Call 'user32::SetWindowPos(p r0, p 0, i 0, i 0, i 0, i 0, i 0x13)'
FunctionEnd

; $1,$2 position in pixels, $3,$4 size at 100%, $5 picture name, $6 parent. Out: $0.
Function ${SJ_UN}SjImage
  StrCpy $0 $3
  Call ${SJ_UN}SjScale
  StrCpy $3 $0
  StrCpy $0 $4
  Call ${SJ_UN}SjScale
  StrCpy $4 $0
  StrCpy $7 $5
  StrCpy $5 0x5400000E ; SS_BITMAP
  Call ${SJ_UN}SjMakeStatic
  ${If} $SjContrast = 1
    ShowWindow $0 ${SW_HIDE} ; pictures carry the dark background
  ${Else}
    System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\$7-$SjArt.bmp", i 0, i r3, i r4, i 0x10) p .r8'
    SendMessage $0 0x172 0 $8 $9 ; STM_SETIMAGE
  ${EndIf}
FunctionEnd

; Buttons, radio buttons and check boxes stay native controls (keyboard, screen
; reader), only their picture is ours: the control asks before it draws itself.

; $5 = DC of the control, $8,$9 = its size. Units of GDI+ are 1/16 pixel.
Function ${SJ_UN}SjPaintBegin
  System::Call 'gdi32::CreateCompatibleDC(p r5) p .s'
  Pop $SjDc
  System::Call 'gdi32::CreateCompatibleBitmap(p r5, i r8, i r9) p .s'
  Pop $SjBmp
  System::Call 'gdi32::SelectObject(p $SjDc, p $SjBmp) p .s'
  Pop $SjBmp ; the old one, the new one is selected
  System::Call 'gdiplus::GdipCreateFromHDC(p $SjDc, *p .s) i .r0'
  Pop $SjGfx
  System::Call 'gdiplus::GdipSetSmoothingMode(p $SjGfx, i 4)'
  System::Call 'gdiplus::GdipSetPixelOffsetMode(p $SjGfx, i 4)'
  System::Call 'gdiplus::GdipScaleWorldTransform(p $SjGfx, i 0x3D800000, i 0x3D800000, i 0)' ; 1/16 as float
  System::Call 'gdiplus::GdipGraphicsClear(p $SjGfx, i 0xFF${SJ_PAGE})'
FunctionEnd
Function ${SJ_UN}SjPaintEnd
  System::Call 'gdi32::BitBlt(p r5, i 0, i 0, i r8, i r9, p $SjDc, i 0, i 0, i 0xCC0020)'
  System::Call 'gdi32::SelectObject(p $SjDc, p $SjBmp) p .s'
  Pop $SjBmp
  System::Call 'gdi32::DeleteObject(p $SjBmp)'
  System::Call 'gdi32::DeleteDC(p $SjDc)'
FunctionEnd

; Filled rectangle with round corners: $R1,$R2 place, $R3,$R4 size, $R5 radius
; (1/16 pixel), $R6 colour. Uses $0 and $2.
Function ${SJ_UN}SjRound
  Push $R7
  Push $R8
  Push $4
  IntOp $0 $R5 * 2
  IntOp $R7 $R1 + $R3
  IntOp $R7 $R7 - $0
  IntOp $R8 $R2 + $R4
  IntOp $R8 $R8 - $0
  System::Call 'gdiplus::GdipCreatePath(i 0, *p .r2)'
  ; start angles as float: 180, 270, 0, 90; each sweeps 90
  System::Call 'gdiplus::GdipAddPathArcI(p r2, i R1, i R2, i r0, i r0, i 0x43340000, i 0x42B40000)'
  System::Call 'gdiplus::GdipAddPathArcI(p r2, i R7, i R2, i r0, i r0, i 0x43870000, i 0x42B40000)'
  System::Call 'gdiplus::GdipAddPathArcI(p r2, i R7, i R8, i r0, i r0, i 0, i 0x42B40000)'
  System::Call 'gdiplus::GdipAddPathArcI(p r2, i R1, i R8, i r0, i r0, i 0x42B40000, i 0x42B40000)'
  System::Call 'gdiplus::GdipClosePathFigure(p r2)'
  System::Call 'gdiplus::GdipCreateSolidFill(i 0xFF$R6, *p .r4)'
  System::Call 'gdiplus::GdipFillPath(p $SjGfx, p r4, p r2)'
  System::Call 'gdiplus::GdipDeleteBrush(p r4)'
  System::Call 'gdiplus::GdipDeletePath(p r2)'
  Pop $4
  Pop $R8
  Pop $R7
FunctionEnd

; The same with an edge: $R6 edge, $R7 inside, $R8 = 1: with focus ring around it.
Function ${SJ_UN}SjBox
  Push $R9
  ${If} $R8 = 1
    IntOp $R9 $SjRing * 16
    Push $R6
    StrCpy $R6 ${SJ_RING}
    IntOp $R1 $R1 - $R9
    IntOp $R2 $R2 - $R9
    IntOp $R5 $R5 + $R9
    IntOp $R9 $R9 * 2
    IntOp $R3 $R3 + $R9
    IntOp $R4 $R4 + $R9
    Call ${SJ_UN}SjRound
    IntOp $R3 $R3 - $R9
    IntOp $R4 $R4 - $R9
    IntOp $R9 $R9 / 2
    IntOp $R5 $R5 - $R9
    IntOp $R1 $R1 + $R9
    IntOp $R2 $R2 + $R9
    Pop $R6
  ${EndIf}
  Call ${SJ_UN}SjRound
  StrCpy $0 1
  Call ${SJ_UN}SjScale
  IntOp $0 $0 * 16
  IntOp $R1 $R1 + $0
  IntOp $R2 $R2 + $0
  IntOp $R5 $R5 - $0
  IntOp $0 $0 * 2
  IntOp $R3 $R3 - $0
  IntOp $R4 $R4 - $0
  StrCpy $R6 $R7
  Call ${SJ_UN}SjRound
  Pop $R9
FunctionEnd

; RRGGBB in $0 to the number GDI wants.
Function ${SJ_UN}SjGdiColor
  Push $1
  Push $2
  StrCpy $1 $0 2 2
  StrCpy $2 $0 2 4
  StrCpy $0 $0 2
  StrCpy $0 "0x$2$1$0"
  Pop $2
  Pop $1
FunctionEnd

; Out: $R8 = 1 when control $1 (state $R0) has the focus and the keyboard was used.
Function ${SJ_UN}SjFocusShown
  StrCpy $R8 0
  IntOp $0 $R0 & 0x10
  ${If} $0 <> 0
    SendMessage $1 0x129 0 0 $0 ; WM_QUERYUISTATE
    IntOp $0 $0 & 1
    ${IfThen} $0 = 0 ${|} StrCpy $R8 1 ${|}
  ${EndIf}
FunctionEnd

; Push button. The first button of the page is filled with the accent colour.
Function ${SJ_UN}SjOnDrawButton
  !insertmacro SjDrawBegin
  IntOp $3 $R0 & 1 ; pressed
  IntOp $4 $R0 & 0x40 ; under the mouse
  System::Call 'user32::IsWindowEnabled(p r1) i .r2'
  ${If} $1 = $SjNext
    ${If} $2 = 0
      StrCpy $R6 "737373"
      StrCpy $R9 "0C0C0C"
    ${ElseIf} $3 <> 0
      StrCpy $R6 "A0A0A0"
      StrCpy $R9 "101010"
    ${ElseIf} $4 <> 0
      StrCpy $R6 "CFCFD0"
      StrCpy $R9 ${SJ_ON_ACCENT}
    ${Else}
      StrCpy $R6 ${SJ_ACCENT}
      StrCpy $R9 ${SJ_ON_ACCENT}
    ${EndIf}
    StrCpy $R7 $R6
  ${ElseIf} $2 = 0
    StrCpy $R6 "0D1015"
    StrCpy $R7 "0A0C10"
    StrCpy $R9 "6B6E74"
  ${ElseIf} $3 <> 0
    StrCpy $R6 "12161D"
    StrCpy $R7 "0E1116"
    StrCpy $R9 "9599A2"
  ${ElseIf} $4 <> 0
    StrCpy $R6 ${SJ_BRIGHT}
    StrCpy $R7 "10131A"
    StrCpy $R9 ${SJ_FG}
  ${Else}
    StrCpy $R6 ${SJ_LINE}
    StrCpy $R7 ${SJ_TRACK}
    StrCpy $R9 ${SJ_FG}
  ${EndIf}
  Call ${SJ_UN}SjFocusShown
  StrCpy $0 4
  Call ${SJ_UN}SjScale
  IntOp $R5 $0 * 16
  IntOp $R1 $SjRing * 16
  StrCpy $R2 $R1
  IntOp $0 $SjRing * 2
  IntOp $R3 $8 - $0
  IntOp $R3 $R3 * 16
  IntOp $R4 $9 - $0
  IntOp $R4 $R4 * 16
  Call ${SJ_UN}SjBox
  System::Call 'gdiplus::GdipDeleteGraphics(p $SjGfx)'
  ; text, after the shield when Windows is going to ask
  System::Call 'user32::GetWindowTextW(p r1, w .R1, i 256)'
  System::Call 'gdi32::SelectObject(p $SjDc, p $SjFontButton) p .R2'
  System::Call 'gdi32::SetBkMode(p $SjDc, i 1)'
  StrCpy $0 $R9
  Call ${SJ_UN}SjGdiColor
  System::Call 'gdi32::SetTextColor(p $SjDc, i r0)'
  StrCpy $6 0
  ${If} $1 = $SjNext
  ${AndIf} $SjShieldOn = 1
    System::Call '*(i 0, i 0, i 0, i 0) p .R6'
    System::Call 'user32::DrawTextW(p $SjDc, w R1, i -1, p R6, i 0x420)'
    System::Call '*$R6(i, i, i .r7, i)'
    System::Free $R6
    StrCpy $0 16
    Call ${SJ_UN}SjScale
    StrCpy $R7 $0
    StrCpy $0 5
    Call ${SJ_UN}SjScale
    IntOp $6 $R7 + $0 ; the text moves right by half of this
    IntOp $R3 $8 - $7
    IntOp $R3 $R3 - $6
    IntOp $R3 $R3 / 2
    IntOp $R4 $9 - $R7
    IntOp $R4 $R4 / 2
    System::Call 'user32::DrawIconEx(p $SjDc, i R3, i R4, p $SjShieldIcon, i R7, i R7, i 0, p 0, i 3)'
  ${EndIf}
  System::Call '*(i r6, i 0, i r8, i r9) p .R6'
  System::Call 'user32::DrawTextW(p $SjDc, w R1, i -1, p R6, i 0x100025)' ; HIDEPREFIX|SINGLELINE|VCENTER|CENTER
  System::Free $R6
  System::Call 'gdi32::SelectObject(p $SjDc, p R2)'
  !insertmacro SjDrawEnd
FunctionEnd

Function ${SJ_UN}SjOnDrawCheck
  !insertmacro SjDrawBegin
  Call ${SJ_UN}SjFocusShown
  SendMessage $1 ${BM_GETCHECK} 0 0 $R9
  ; mark: 14 x 14 at the left, in the middle of the height
  StrCpy $0 14
  Call ${SJ_UN}SjScale
  IntOp $R3 $0 * 16
  StrCpy $R4 $R3
  IntOp $R1 $SjRing * 16
  IntOp $R2 $9 - $0
  IntOp $R2 $R2 / 2
  IntOp $R2 $R2 * 16
  Push $R1
  Push $R2
  Push $R3
  System::Call 'user32::GetWindowLongW(p r1, i -16) i .r4'
  IntOp $4 $4 & 0xF
  StrCpy $R6 ${SJ_EMPTY}
  ${If} $R9 = 1
  ${OrIf} $R8 = 1
    StrCpy $R6 ${SJ_ACCENT}
  ${EndIf}
  StrCpy $R7 ${SJ_INSET}
  ${If} $4 = 9 ; radio button
    IntOp $R5 $R3 / 2
  ${Else}
    StrCpy $0 3
    Call ${SJ_UN}SjScale
    IntOp $R5 $0 * 16
    ${IfThen} $R9 = 1 ${|} StrCpy $R7 ${SJ_ACCENT} ${|}
  ${EndIf}
  Call ${SJ_UN}SjBox
  Pop $R3
  Pop $R2
  Pop $R1
  ${If} $R9 = 1
    ${If} $4 = 9
      ; dot, 6 of 14
      IntOp $0 $R3 * 4
      IntOp $0 $0 / 14
      IntOp $R1 $R1 + $0
      IntOp $R2 $R2 + $0
      IntOp $R3 $R3 * 6
      IntOp $R3 $R3 / 14
      StrCpy $R4 $R3
      IntOp $R5 $R3 / 2
      StrCpy $R6 ${SJ_ACCENT}
      Call ${SJ_UN}SjRound
    ${Else}
      ; tick, 8 of 14
      IntOp $4 $R3 * 8
      IntOp $4 $4 / 14
      IntOp $0 $R3 - $4
      IntOp $0 $0 / 2
      IntOp $6 $R1 + $0
      IntOp $7 $R2 + $0
      System::Alloc 48
      Pop $3
      Push $3
      !insertmacro SjTick 14 44
      !insertmacro SjTick 0 65
      !insertmacro SjTick 50 100
      !insertmacro SjTick 100 16
      !insertmacro SjTick 80 0
      !insertmacro SjTick 43 62
      Pop $3
      System::Call 'gdiplus::GdipCreateSolidFill(i 0xFF${SJ_ON_ACCENT}, *p .r4)'
      System::Call 'gdiplus::GdipFillPolygonI(p $SjGfx, p r4, p r3, i 6, i 0)'
      System::Call 'gdiplus::GdipDeleteBrush(p r4)'
      System::Free $3
    ${EndIf}
  ${EndIf}
  System::Call 'gdiplus::GdipDeleteGraphics(p $SjGfx)'
  ; text
  StrCpy $0 24 ; mark and gap
  Call ${SJ_UN}SjScale
  IntOp $6 $SjRing + $0
  System::Call 'user32::GetWindowTextW(p r1, w .R1, i 256)'
  System::Call 'gdi32::SelectObject(p $SjDc, p $SjFont) p .R2'
  System::Call 'gdi32::SetBkMode(p $SjDc, i 1)'
  StrCpy $0 ${SJ_FG}
  Call ${SJ_UN}SjGdiColor
  System::Call 'gdi32::SetTextColor(p $SjDc, i r0)'
  System::Call '*(i r6, i 0, i r8, i r9) p .R6'
  System::Call 'user32::DrawTextW(p $SjDc, w R1, i -1, p R6, i 0x824)' ; SINGLELINE|VCENTER|NOPREFIX
  System::Free $R6
  System::Call 'gdi32::SelectObject(p $SjDc, p R2)'
  !insertmacro SjDrawEnd
FunctionEnd

; ------------------------------------------------------------------ window ---

Function ${SJ_UN}SjGuiInit
  !insertmacro SjTrace "SjGuiInit"
  ; HIGHCONTRAST
  System::Call '*(i 12, i 0, p 0) p .r9'
  System::Call 'user32::SystemParametersInfoW(i 0x42, i 12, p r9, i 0)'
  System::Call '*$9(i, i .r0)'
  System::Free $9
  IntOp $SjContrast $0 & 1

  !insertmacro SjKeepScale $HWNDPARENT
  StrCpy $SjDpi 0
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .r0' ; Windows 10 1607+
  ${If} $0 > 0
    StrCpy $SjDpi $0
  ${Else}
    System::Call 'user32::GetDC(p 0) p .r1'
    System::Call 'gdi32::GetDeviceCaps(p r1, i 88) i .r0'
    System::Call 'user32::ReleaseDC(p 0, p r1)'
    StrCpy $SjDpi $0
  ${EndIf}

  ; Pictures for this display scale.
  InitPluginsDir
  SetOutPath $PLUGINSDIR
  ${If} $SjDpi <= 96
    StrCpy $SjArt 100
    File "${SJPRO_DIR}\art\*-100.bmp"
  ${ElseIf} $SjDpi <= 120
    StrCpy $SjArt 125
    File "${SJPRO_DIR}\art\*-125.bmp"
  ${ElseIf} $SjDpi <= 144
    StrCpy $SjArt 150
    File "${SJPRO_DIR}\art\*-150.bmp"
  ${ElseIf} $SjDpi <= 168
    StrCpy $SjArt 175
    File "${SJPRO_DIR}\art\*-175.bmp"
  ${Else}
    StrCpy $SjArt 200
    File "${SJPRO_DIR}\art\*-200.bmp"
  ${EndIf}
  SetOutPath $TEMP ; do not keep $PLUGINSDIR open

  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $SjFont
  StrCpy $0 18
  Call ${SJ_UN}SjFontOf
  StrCpy $SjFontTitle $1
  StrCpy $0 16
  Call ${SJ_UN}SjFontOf
  StrCpy $SjFontHeading $1
  StrCpy $0 20
  Call ${SJ_UN}SjFontOf
  StrCpy $SjFontVersion $1
  StrCpy $0 12
  Call ${SJ_UN}SjScale
  IntOp $0 0 - $0
  System::Call 'gdi32::CreateFontW(i r0, i 0, i 0, i 0, i 500, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "$(^Font)") p .r1'
  StrCpy $SjFontButton $1
  StrCpy $0 3
  Call ${SJ_UN}SjScale
  StrCpy $SjRing $0

  ; Stays loaded until the installer ends.
  System::Call 'kernel32::LoadLibraryW(w "gdiplus")'
  System::Call '*(i 1, p 0, i 0, i 0) p .r9'
  System::Call 'gdiplus::GdiplusStartup(*p .r0, p r9, p 0)'
  System::Free $9

  !insertmacro SjColor $HWNDPARENT ${SJ_FG} ${SJ_PAGE}
  ${If} $SjContrast <> 1
    ; Dark title bar; older Windows 10 used attribute 19, before that it stays light.
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4) i .r0'
    ${If} $0 <> 0
      System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 19, *i 1, i 4)'
    ${EndIf}
    ; Windows 11: title bar, its text and the window edge in our colours.
    StrCpy $0 ${SJ_PAGE}
    Call ${SJ_UN}SjGdiColor
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, *i r0, i 4)'
    StrCpy $0 ${SJ_FG}
    Call ${SJ_UN}SjGdiColor
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 36, *i r0, i 4)'
    StrCpy $0 ${SJ_BRIGHT}
    Call ${SJ_UN}SjGdiColor
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 34, *i r0, i 4)'
  ${EndIf}

  ; Hide the stock header, lines and branding; pages get everything above the buttons.
  ${ForEach} $R4 1034 1039 + 1
    GetDlgItem $1 $HWNDPARENT $R4
    ShowWindow $1 ${SW_HIDE}
  ${Next}
  GetDlgItem $1 $HWNDPARENT 1045
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $HWNDPARENT 1028
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $HWNDPARENT 1256
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $R4 $HWNDPARENT 1018
  !insertmacro SjMove $R4 0 0 3310 1930

  StrCpy $0 16
  Call ${SJ_UN}SjScale
  System::Call 'comctl32::LoadIconWithScaleDown(p 0, p 32518, i r0, i r0, *p .r8)' ; IDI_SHIELD
  StrCpy $SjShieldIcon $8

  StrCpy $SjPage $HWNDPARENT
  Call ${SJ_UN}SjRow
  System::Call '*(i, i, i, i) p .r9'
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p r9)'
  System::Call '*$9(i, i, i .r7, i .r8)'
  System::Free $9
  StrCpy $SjWide $7
  StrCpy $SjHigh $8
  !insertmacro SjTrace "SjGuiInit end"
FunctionEnd

; Timer of our pages. On a screen with another scale the title bar gets another
; height, which would hide a part of the buttons: keep the inner size.
Function ${SJ_UN}SjKeepSize
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $7
  Push $8
  Push $9
  System::Call 'user32::IsIconic(p $HWNDPARENT) i .r0'
  ${If} $0 = 0
    System::Call '*(i, i, i, i) p .r9'
    System::Call 'user32::GetClientRect(p $HWNDPARENT, p r9)'
    System::Call '*$9(i, i, i .r7, i .r8)'
    ${If} $7 <> $SjWide
    ${OrIf} $8 <> $SjHigh
      System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r9)'
      System::Call '*$9(i .r1, i .r2, i .r3, i .r4)'
      IntOp $3 $3 - $1
      IntOp $3 $3 + $SjWide
      IntOp $3 $3 - $7
      IntOp $4 $4 - $2
      IntOp $4 $4 + $SjHigh
      IntOp $4 $4 - $8
      System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i 0, i 0, i r3, i r4, i 0x16)' ; same place and order
    ${EndIf}
    System::Free $9
  ${EndIf}
  Pop $9
  Pop $8
  Pop $7
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Line above the buttons, on $SjPage.
Function ${SJ_UN}SjRow
  StrCpy $1 0
  StrCpy $2 1930
  StrCpy $3 3310
  StrCpy $4 10
  Call ${SJ_UN}SjMap
  StrCpy $4 1
  StrCpy $5 ${SJ_WS_STATIC}
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjMakeStatic
  !insertmacro SjColor $0 "" ${SJ_LINE}
FunctionEnd

; The window's own buttons, ours take their place.
Function ${SJ_UN}SjHideButtons
  StrCpy $R5 1
  ${Do}
    GetDlgItem $R4 $HWNDPARENT $R5
    ShowWindow $R4 ${SW_HIDE}
    IntOp $R5 $R5 + 1
  ${LoopUntil} $R5 > 3
FunctionEnd

; $0 = pixel size at 100% in, $1 = semibold font out
Function ${SJ_UN}SjFontOf
  Call ${SJ_UN}SjScale
  IntOp $0 0 - $0
  System::Call 'gdi32::CreateFontW(i r0, i 0, i 0, i 0, i 600, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "$(^Font)") p .r1'
FunctionEnd

; Out: $7 = width of the page in pixels
Function ${SJ_UN}SjPageWidth
  System::Call '*(i, i, i, i) p .r9'
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p r9)'
  System::Call '*$9(i, i, i .r7, i)'
  System::Free $9
FunctionEnd

; Header at the top and the line under it. $0 = height at 100%.
Function ${SJ_UN}SjStrip
  !insertmacro SjTrace "SjStrip"
  Call ${SJ_UN}SjScale
  StrCpy $4 $0
  Call ${SJ_UN}SjPageWidth
  StrCpy $1 0
  StrCpy $2 0
  StrCpy $3 $7
  StrCpy $5 ${SJ_WS_STATIC}
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjMakeStatic
  !insertmacro SjColor $0 "" ${SJ_PAGE}
  StrCpy $2 $4
  StrCpy $4 1
  Call ${SJ_UN}SjMakeStatic
  !insertmacro SjColor $0 "" ${SJ_LINE}
  !insertmacro SjTrace "SjStrip end"
FunctionEnd

; Header of the question pages: $R1 title, $R2 second line.
Function ${SJ_UN}SjBand
  !insertmacro SjTrace "SjBand"
  StrCpy $0 75
  Call ${SJ_UN}SjStrip
  Call ${SJ_UN}SjPageWidth
  StrCpy $0 169
  Call ${SJ_UN}SjScale
  IntOp $1 $7 - $0
  StrCpy $2 0
  StrCpy $3 169
  StrCpy $4 75
  StrCpy $5 "band-art"
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjImage
  StrCpy $0 17
  Call ${SJ_UN}SjScale
  StrCpy $2 $0
  StrCpy $0 20
  Call ${SJ_UN}SjScale
  StrCpy $1 $0
  StrCpy $3 42
  StrCpy $4 42
  StrCpy $5 "band-logo"
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjImage
  !insertmacro SjLabelEx $R3 420 95 1700 130 "$R1" 0
  SendMessage $R3 ${WM_SETFONT} $SjFontTitle 1
  !insertmacro SjColor $R3 ${SJ_FG} ${SJ_PAGE}
  !insertmacro SjLabelEx $R3 420 230 1700 90 "$R2" 0
  !insertmacro SjColor $R3 ${SJ_MUTED} ${SJ_PAGE}
  !insertmacro SjTrace "SjBand end"
FunctionEnd

; Tall header of the progress and finish pages.
Function ${SJ_UN}SjHero
  !insertmacro SjTrace "SjHero"
  StrCpy $0 195
  Call ${SJ_UN}SjStrip
  Call ${SJ_UN}SjPageWidth
  StrCpy $0 279
  Call ${SJ_UN}SjScale
  IntOp $1 $7 - $0
  StrCpy $2 0
  StrCpy $3 279
  StrCpy $4 195
  StrCpy $5 "hero-art"
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjImage
  StrCpy $0 47
  Call ${SJ_UN}SjScale
  StrCpy $2 $0
  StrCpy $0 29
  Call ${SJ_UN}SjScale
  StrCpy $1 $0
  StrCpy $3 101
  StrCpy $4 101
  StrCpy $5 "hero-logo"
  StrCpy $6 $SjPage
  Call ${SJ_UN}SjImage
  !insertmacro SjTrace "SjHero end"
FunctionEnd

Function ${SJ_UN}SjNewPage
  !insertmacro SjTrace "SjNewPage"
  nsDialogs::Create 1018
  Pop $SjPage
  !insertmacro SjKeepScale $SjPage
  !insertmacro SjColor $SjPage ${SJ_FG} ${SJ_PAGE}
  ; Up to the bottom of the window, for our own buttons. Not the size of now: a
  ; changed scale may have made it smaller, SjKeepSize puts that right.
  StrCpy $7 $SjWide
  StrCpy $8 $SjHigh
  System::Call 'user32::SetWindowPos(p $SjPage, p 0, i 0, i 0, i r7, i r8, i 0x10)' ; on top
  Call ${SJ_UN}SjRow
  ; With the focus in a page control, Enter and Esc go to the page, which has no
  ; OK and Cancel of its own. Two hidden buttons with those ids pass them on.
  ${NSD_CreateButton} 0 0 0 0 ""
  Pop $0
  ShowWindow $0 ${SW_HIDE}
  System::Call 'user32::SetWindowLongW(p r0, i -12, i 1)'
  ${NSD_OnClick} $0 ${SJ_UN}SjOnEnter
  ${NSD_CreateButton} 0 0 0 0 ""
  Pop $0
  ShowWindow $0 ${SW_HIDE}
  System::Call 'user32::SetWindowLongW(p r0, i -12, i 2)'
  ${NSD_OnClick} $0 ${SJ_UN}SjOnEsc
  ${NSD_CreateTimer} ${SJ_UN}SjKeepSize 300
FunctionEnd
Function ${SJ_UN}SjOnEnter
  Pop $0
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p 1, p 0)'
FunctionEnd
Function ${SJ_UN}SjOnEsc
  Pop $0
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p 2, p 0)'
FunctionEnd

; ----------------------------------------------- progress, and when it fails ---

; Look of the stock progress page. $R1 = title. Nothing here may call back into
; the script: the install section already runs in a thread of its own.
Function ${SJ_UN}SjProgressLook
  !insertmacro SjTrace "SjProgressLook"
  FindWindow $SjPage "#32770" "" $HWNDPARENT
  !insertmacro SjKeepScale $SjPage
  GetDlgItem $SjStatus $SjPage 1006
  GetDlgItem $SjBar $SjPage 1004
  !insertmacro SjMove $SjPage 0 0 3310 1930
  !insertmacro SjColor $SjPage ${SJ_FG} ${SJ_PAGE}
  GetDlgItem $1 $SjPage 1027 ; "show details"
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $SjPage 1016 ; the log
  ShowWindow $1 ${SW_HIDE}
  Call ${SJ_UN}SjHero
  !insertmacro SjLabel $SjTitle 140 1180 3030 130 "$R1" ${SJ_FG}
  SendMessage $SjTitle ${WM_SETFONT} $SjFontHeading 1
  !insertmacro SjMove $SjStatus 140 1340 3030 90
  !insertmacro SjColor $SjStatus ${SJ_MUTED} ${SJ_PAGE}
  !insertmacro SjMove $SjBar 140 1500 3030 40
  ${If} $SjContrast <> 1
    ; Flat bar in our colours: no theme, no sunken edge.
    System::Call 'uxtheme::SetWindowTheme(p $SjBar, w " ", w " ")'
    System::Call 'user32::SetWindowLongW(p $SjBar, i -20, i 0)'
    ${NSD_RemoveStyle} $SjBar 0x800000
    System::Call 'user32::SetWindowPos(p $SjBar, p 0, i 0, i 0, i 0, i 0, i 0x37)'
    SendMessage $SjBar 0x409 0 0xE5E5E5 ; PBM_SETBARCOLOR
    SendMessage $SjBar 0x2001 0 0x1F1814 ; PBM_SETBKCOLOR
  ${EndIf}
  ; "Cancel" can never be pressed here, and Windows would draw it grey.
  Call ${SJ_UN}SjHideButtons
  !insertmacro SjTrace "SjProgressLook end"
FunctionEnd

; The section has ended. When it failed, go on to the last page, which says why.
Function ${SJ_UN}SjProgressLeave
  !insertmacro SjTrace "SjProgressLeave"
  ${If} ${Abort}
    System::Call 'user32::GetWindowTextW(p $SjStatus, w .s, i ${NSIS_MAX_STRLEN})'
    Pop $SjFailure
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x408, p 1, p 0)' ; next page
  ${EndIf}
  !insertmacro SjTrace "SjProgressLeave end"
FunctionEnd

; Last page after a failure, $R1 = title. NSIS has made "Cancel" the button that
; ends with an error, and "Close" presses it.
Function ${SJ_UN}SjFailedPage
  !insertmacro SjTrace "SjFailedPage"
  ShowWindow $HWNDPARENT ${SW_SHOW}
  Call ${SJ_UN}SjNewPage
  Call ${SJ_UN}SjHero
  !insertmacro SjIcon $R3 "alert" 140 1170 28
  !insertmacro SjLabel $SjTitle 380 1180 2790 130 "$R1" ${SJ_FG}
  SendMessage $SjTitle ${WM_SETFONT} $SjFontHeading 1
  !insertmacro SjLabel $R3 380 1340 2790 270 "$SjFailure" ${SJ_MUTED}
  !insertmacro SjCloseButton
  nsDialogs::Show
  !insertmacro SjTrace "SjFailedPage end"
FunctionEnd

; NSIS leaves "Cancel" and the X of the window off after the install page.
Function ${SJ_UN}SjAllowClose
  GetDlgItem $R4 $HWNDPARENT 2
  EnableWindow $R4 1
  System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0) p .r1'
  System::Call 'user32::EnableMenuItem(p r1, i 0xF060, i 0)'
FunctionEnd
