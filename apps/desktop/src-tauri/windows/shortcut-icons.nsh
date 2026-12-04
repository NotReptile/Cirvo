; A new pin normally inherits its icon from the Start menu link. Keep all of
; the link's other properties, including Tauri's explicit AppUserModelID.
!macro CirvoSetShortcutIcon shortcut
  !insertmacro IsShortcutTarget "${shortcut}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${shortcut}", ${STGM_READWRITE}).r2'
        ${If} $2 = 0
          ${IShellLink::GetIconLocation} $0 '(.r3, ${NSIS_MAX_STRLEN}, .r4).r2'
          ${If} $2 >= 0
          ${AndIf} $4 = 0
            ${If} $3 == ""
            ${OrIf} $3 == "$INSTDIR\${MAINBINARYNAME}.exe"
              ${IShellLink::SetIconLocation} $0 '("$INSTDIR\icons\cirvo-loop.ico", 0).r2'
              ${If} $2 = 0
                ${IPersistFile::Save} $1 '("${shortcut}", 1)'
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !if "${STARTMENUFOLDER}" != ""
    !define CIRVO_START_LINK "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    !define CIRVO_START_LINK "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
  !insertmacro CirvoSetShortcutIcon "${CIRVO_START_LINK}"
  ; SHCNE_UPDATEITEM + SHCNF_PATHW. No global cache reset or Explorer restart.
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$INSTDIR\${MAINBINARYNAME}.exe", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "${CIRVO_START_LINK}", p 0)'
  !undef CIRVO_START_LINK
!macroend
