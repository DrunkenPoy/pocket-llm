; 포켓LLM 윈도우 설치 파일. 묻는 것 없이 설치하고 바로 켠다. 관리자 권한이 필요 없다(이 사용자의 폴더에만 설치).
; 만들기: scripts/release.mjs 가 makensis -DVERSION=... -DSRC=... -DOUT=... 로 부른다.
Unicode true
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PocketLLM"
Name "포켓LLM"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\PocketLLM"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "${ICON}"
UninstallIcon "${ICON}"
BrandingText "포켓LLM ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "포켓LLM"
VIAddVersionKey "FileDescription" "포켓LLM 설치"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright 2026 DrunkenPoy"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\Korean.nlf"
AutoCloseWindow true
ShowInstDetails nevershow
ShowUninstDetails nevershow
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

!include x64.nsh
!include WinVer.nsh

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "포켓LLM은 64비트 윈도우 10과 11에서 쓸 수 있습니다."
    Abort
  ${EndIf}
FunctionEnd

Section
  ; 새 버전을 덮어 설치할 때: 켜져 있는 앱을 끄고 예전 파일을 지운다(대화는 다른 폴더에 있어 그대로 남는다)
  ${If} ${FileExists} "$INSTDIR\PocketLLM.exe"
    ExecWait '"$INSTDIR\PocketLLM.exe" --quit'
    Sleep 1500 ; 꺼진 프로그램의 파일이 풀릴 때까지 잠깐 기다린다
    RMDir /r "$INSTDIR\app"
  ${EndIf}
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "${SRC}/*"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "파일을 설치하지 못했습니다. 포켓LLM을 끄고 다시 실행해 주세요."
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\포켓LLM.lnk" "$INSTDIR\PocketLLM.exe"
  CreateShortcut "$DESKTOP\포켓LLM.lnk" "$INSTDIR\PocketLLM.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "포켓LLM"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "DrunkenPoy"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\PocketLLM.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${IfNot} ${Silent}
    Exec '"$INSTDIR\PocketLLM.exe"'
  ${EndIf}
SectionEnd

Section Uninstall
  ExecWait '"$INSTDIR\PocketLLM.exe" --quit'
  Sleep 1500
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\*.exe"
  Delete "$INSTDIR\*.txt"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\포켓LLM.lnk"
  Delete "$DESKTOP\포켓LLM.lnk"
  DeleteRegKey HKCU "${KEY}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "PocketLLM"
  ; 대화 기록은 묻고 지운다. 조용히 제거할 때(/S)는 남긴다.
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "저장된 대화와 받아 둔 AI 엔진도 지울까요?$\r$\n$\r$\n지우면 되돌릴 수 없습니다. 받은 AI 모델은 지우지 않습니다(사용자 폴더의 .ollama)." /SD IDNO IDNO keep
  RMDir /r "$LOCALAPPDATA\PocketLLM\app"
  RMDir "$LOCALAPPDATA\PocketLLM"
  keep:
SectionEnd
