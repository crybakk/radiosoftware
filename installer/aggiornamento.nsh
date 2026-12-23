; Aggiornamento della regia con la barra di avanzamento.
;
; La regia lancia l'installer con "--updated /S --force-run" (electron-updater). "/S" non fa vedere niente: per un
; minuto o due sembra che la regia sia sparita e si prova a riaprirla. Qui, solo quando aggiorna, l'installer mostra la
; pagina con la barra, senza domande; alla fine riapre la regia e resta aperto finché non se ne vede la finestra.
; Sta nell'installer (e non nella regia) così vale già per il primo aggiornamento fatto da una regia vecchia.
; La prima installazione e la disinstallazione restano come sono.

!include WinMessages.nsh

!ifndef BUILD_UNINSTALLER
  ; "senza finestra" -> con la finestra, solo per gli aggiornamenti
  !macro customInit
    ${if} ${isUpdated}
      SetSilent normal
    ${endIf}
  !macroend

  ; niente domanda "per tutti o solo per me": resta come era installata
  !macro customInstallMode
    ${if} ${isUpdated}
      ${if} $installMode == "all"
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endIf}
    ${endIf}
  !macroend

  Var testoAvanzamento
  Var finestraRegia
  Var attesaRegia

  !macro scriviAvanzamento TESTO
    SendMessage $testoAvanzamento ${WM_SETTEXT} 0 "STR:${TESTO}"
  !macroend

  ; appena prima della pagina con la barra
  !macro customPageAfterChangeDir
    Function mostraAggiornamento
      ${if} ${isUpdated}
        SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:Aggiornamento di ${PRODUCT_NAME}"
        !insertmacro MUI_HEADER_TEXT "Aggiorno ${PRODUCT_NAME}" "Versione ${VERSION}. Non serve riaprirla: si riapre da sola."
        FindWindow $testoAvanzamento "#32770" "" $HWNDPARENT
        GetDlgItem $testoAvanzamento $testoAvanzamento 1006
        !insertmacro scriviAvanzamento "Installo la versione nuova: ci vuole un minuto o due…"
        BringToFront
      ${endIf}
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW mostraAggiornamento
  !macroend

  ; pagina finale ("Fine", con la casella per avviare la regia): solo alla prima installazione. Dopo un aggiornamento
  ; la regia è già stata riaperta e l'installer si chiude da solo.
  !macro customFinishPage
    Function StartApp
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    FunctionEnd
    Function finitoAggiornamento
      ${if} ${isUpdated}
        !insertmacro quitSuccess
      ${endIf}
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !define MUI_PAGE_CUSTOMFUNCTION_PRE finitoAggiornamento
    !insertmacro MUI_PAGE_FINISH
  !macroend

  ; file a posto: riapre la regia e aspetta (al massimo un minuto) che si veda la sua finestra
  !macro customInstall
    ${if} ${isUpdated}
    ${andIfNot} ${Silent}
      !insertmacro scriviAvanzamento "Fatto. Riapro ${PRODUCT_NAME}…"
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
      StrCpy $attesaRegia 0
      ${do}
        Sleep 500
        IntOp $attesaRegia $attesaRegia + 1
        FindWindow $finestraRegia "Chrome_WidgetWin_1" "${PRODUCT_NAME}"
        ${if} $finestraRegia == 0
          FindWindow $finestraRegia "Chrome_WidgetWin_1" "Attiva ${PRODUCT_NAME}"
        ${endIf}
        ${if} $finestraRegia != 0
        ${orIf} $attesaRegia >= 120
          ${exitDo}
        ${endIf}
      ${loop}
    ${endIf}
  !macroend
!endif
