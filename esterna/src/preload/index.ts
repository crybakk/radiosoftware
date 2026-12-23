import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AggiornamentoStato, EsternaApi, MessaggioRtc, StatoRegistrazioneLocale, StatoRegistrazioneProgrammi, StatoServer } from '../shared/api'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (c: string): any => (...a: unknown[]) => ipcRenderer.invoke(c, ...a)
function ascolta<T>(canale: string, cb: (v: T) => void): () => void {
  const l = (_: unknown, v: T): void => cb(v)
  ipcRenderer.on(canale, l)
  return () => ipcRenderer.removeListener(canale, l)
}

const api: EsternaApi = {
  impostazioni: call('impostazioni'),
  salvaMixer: call('salvaMixer'),
  accedi: call('accedi'),
  esci: call('esci'),
  aspetto: call('aspetto'),
  stato: call('stato'),
  onStato: (cb) => ascolta<StatoServer>('stato', cb),
  programmi: call('programmi'),
  meta: call('meta'),
  onda: call('onda'),
  ondaFine: call('ondaFine'),
  audio: (pezzo, inizio) => ipcRenderer.send('audio', pezzo, inizio),
  onRiavviaInvio: (cb) => ascolta<void>('riavvia-invio', () => cb()),
  rtcOfferta: (sdp) => ipcRenderer.send('rtc-offerta', sdp),
  rtcChiudi: () => ipcRenderer.send('rtc-chiudi'),
  onRtc: (cb) => ascolta<MessaggioRtc>('rtc', cb),
  registrazione: call('registrazione'),
  onRegistrazione: (cb) => ascolta<StatoRegistrazioneProgrammi>('registrazione', cb),
  registra: call('registra'),
  segnaInizio: call('segnaInizio'),
  fineProgramma: call('fineProgramma'),
  registraLocale: call('registraLocale'),
  statoLocale: call('statoLocale'),
  onLocale: (cb) => ascolta<StatoRegistrazioneLocale>('locale', cb),
  pezzoRegistrazione: (pezzo) => ipcRenderer.send('pezzo-registrazione', pezzo),
  onPezzi: (cb) => ascolta<boolean>('pezzi', cb),
  apriCartella: call('apriCartella'),
  scegliCartella: call('scegliCartella'),
  permessoMicrofono: call('permessoMicrofono'),
  aggiornamento: call('aggiornamento'),
  controllaAggiornamenti: call('controllaAggiornamenti'),
  installaAggiornamento: call('installaAggiornamento'),
  onAggiornamento: (cb) => ascolta<AggiornamentoStato>('aggiornamento', cb),
  versione: call('versione'),
  piattaforma: process.platform as EsternaApi['piattaforma'],
  apriGuida: call('apriGuida'),
  aggiungiBrani: call('aggiungiBrani'),
  // i file trascinati: alla finestra si dà solo il percorso (il file lo legge il processo principale)
  aggiungiFile: (files) => ipcRenderer.invoke('aggiungiPercorsi', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  salvaPlayer: call('salvaPlayer'),
  leggiBrano: call('leggiBrano'),
  branoInOnda: (b) => ipcRenderer.send('brano-in-onda', b)
}

contextBridge.exposeInMainWorld('esterna', api)
