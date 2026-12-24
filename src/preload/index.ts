import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { PonteStatus } from '../main/ponte'
import type { StatoRegistrazioneProgrammi } from '../core/registrazioneProgrammi'
import type { ServerSyncStatus } from '../main/serverSync'
import type { MbStatus } from '../main/musicbrainz'
import type { AiTitoliStatus } from '../main/aiTitoli'
import type { TagStatus } from '../main/tagServices'
import type { AiStatus } from '../main/ai'
import type { RemoteCommand, RemoteState } from '../core/remote'
import type { AggiornamentoStato, LibraryStatus, RadioApi } from '../shared/api'

/** Porta verso il processo di invio al server (arriva dal processo principale a ogni caricamento della finestra). */
let portaUplink: MessagePort | null = null
ipcRenderer.on('uplink:porta', (e) => {
  portaUplink?.close()
  portaUplink = e.ports[0] ?? null
  portaUplink?.start()
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (channel: string): any => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api: RadioApi = {
  listFolders: call('listFolders'),
  chooseAndAddFolder: call('chooseAndAddFolder'),
  removeFolder: call('removeFolder'),
  scan: call('scan'),
  libraryStatus: call('libraryStatus'),
  search: call('search'),
  getTrack: call('getTrack'),
  getTracks: call('getTracks'),
  updateTrack: call('updateTrack'),
  categories: call('categories'),
  artists: call('artists'),
  cartelle: call('cartelle'),
  listPlaylists: call('listPlaylists'),
  createPlaylist: call('createPlaylist'),
  renamePlaylist: call('renamePlaylist'),
  deletePlaylist: call('deletePlaylist'),
  playlistTracks: call('playlistTracks'),
  addToPlaylist: call('addToPlaylist'),
  removeFromPlaylist: call('removeFromPlaylist'),
  movePlaylistItem: call('movePlaylistItem'),
  setUserTag: call('setUserTag'),
  daControllare: call('daControllare'),
  doppioni: call('doppioni'),
  segnaRadiofonico: call('segnaRadiofonico'),
  togliDallaLibreria: call('togliDallaLibreria'),
  spostaNegliScarti: call('spostaNegliScarti'),
  rimettiInLibreria: call('rimettiInLibreria'),
  toltiPerFintiApplausi: call('toltiPerFintiApplausi'),
  rimettiFintiApplausi: call('rimettiFintiApplausi'),
  titoliExport: call('titoliExport'),
  titoliImport: call('titoliImport'),
  toltiDallaLibreria: call('toltiDallaLibreria'),
  aiTitoliStatus: call('aiTitoliStatus'),
  aiTitoliStart: call('aiTitoliStart'),
  aiTitoliStop: call('aiTitoliStop'),
  onAiTitoliStatus: (cb: (s: AiTitoliStatus) => void) => {
    const listener = (_: unknown, s: AiTitoliStatus): void => cb(s)
    ipcRenderer.on('aiTitoliStatus', listener)
    return () => ipcRenderer.removeListener('aiTitoliStatus', listener)
  },
  mediaUrl: (t) =>
    /^https?:\/\//i.test(t.path)
      ? `media://stream/${encodeURIComponent(t.path)}`
      : t.id < 0
        ? `media://file/${encodeURIComponent(t.path)}`
        : `media://track/${t.id}`,
  listGenres: call('listGenres'),
  expandEvent: call('expandEvent'),
  choosePath: call('choosePath'),
  newsTest: call('newsTest'),
  voiceList: call('voiceList'),
  voiceInstall: call('voiceInstall'),
  voiceRemove: call('voiceRemove'),
  voiceTest: call('voiceTest'),
  getSettings: call('getSettings'),
  saveSettings: call('saveSettings'),
  listEvents: call('listEvents'),
  saveEvent: call('saveEvent'),
  deleteEvent: call('deleteEvent'),
  fillQueue: call('fillQueue'),
  logStart: call('logStart'),
  logEnd: call('logEnd'),
  listLog: call('listLog'),
  registroRegia: call('registroRegia'),
  preparaBrano: call('preparaBrano'),
  leggiMedia: call('leggiMedia'),
  exportLogCsv: call('exportLogCsv'),
  siaeReport: call('siaeReport'),
  exportSiaeCsv: call('exportSiaeCsv'),
  incompleteMusic: call('incompleteMusic'),
  mbStatus: call('mbStatus'),
  mbStart: call('mbStart'),
  mbStop: call('mbStop'),
  mbRetry: call('mbRetry'),
  onMbStatus: (cb: (s: MbStatus) => void) => {
    const listener = (_e: unknown, s: MbStatus): void => cb(s)
    ipcRenderer.on('mbStatus', listener)
    return () => ipcRenderer.removeListener('mbStatus', listener)
  },
  tagStatus: call('tagStatus'),
  tagStart: call('tagStart'),
  tagStop: call('tagStop'),
  tagRetry: call('tagRetry'),
  onTagStatus: (cb: (s: TagStatus) => void) => {
    const listener = (_e: unknown, s: TagStatus): void => cb(s)
    ipcRenderer.on('tagStatus', listener)
    return () => ipcRenderer.removeListener('tagStatus', listener)
  },
  aiStatus: call('aiStatus'),
  aiDownload: call('aiDownload'),
  aiCancelDownload: call('aiCancelDownload'),
  aiRemoveModel: call('aiRemoveModel'),
  aiGenerate: call('aiGenerate'),
  aiCancelGenerate: call('aiCancelGenerate'),
  aiPreview: call('aiPreview'),
  aiExport: call('aiExport'),
  aiExportText: call('aiExportText'),
  aiImport: call('aiImport'),
  aiApply: call('aiApply'),
  onAiStatus: (cb: (s: AiStatus) => void) => {
    const listener = (_e: unknown, s: AiStatus): void => cb(s)
    ipcRenderer.on('aiStatus', listener)
    return () => ipcRenderer.removeListener('aiStatus', listener)
  },
  onLibraryStatus: (cb: (s: LibraryStatus) => void) => {
    const listener = (_e: unknown, s: LibraryStatus): void => cb(s)
    ipcRenderer.on('libraryStatus', listener)
    return () => ipcRenderer.removeListener('libraryStatus', listener)
  },
  ponteStatus: call('ponteStatus'),
  ponteCapture: call('ponteCapture'),
  sendPcm: (pcm: ArrayBuffer) => {
    const u8 = new Uint8Array(pcm)
    // diretto al processo di invio al server (non passa dal processo principale, che può fermarsi qualche secondo)
    let inviato = false
    if (portaUplink) {
      try {
        portaUplink.postMessage(u8)
        inviato = true
      } catch {
        portaUplink = null
      }
    }
    ipcRenderer.send('uplink:pcm', u8, inviato)
  },
  ponteReport: call('ponteReport'),
  ponteBackupNow: call('ponteBackupNow'),
  ponteListBackups: call('ponteListBackups'),
  ponteState: call('ponteState'),
  ponteSpokenTitle: call('ponteSpokenTitle'),
  ponteSetSpokenText: call('ponteSetSpokenText'),
  ponteListPrograms: call('ponteListPrograms'),
  programsManage: call('programsManage'),
  programSave: call('programSave'),
  programDelete: call('programDelete'),
  programArt: call('programArt'),
  programChooseArt: call('programChooseArt'),
  ponteListeners: call('ponteListeners'),
  ponteListenersExport: call('ponteListenersExport'),
  ponteReplay: call('ponteReplay'),
  ponteTestNotification: call('ponteTestNotification'),
  ponteRestore: call('ponteRestore'),
  registrazioniCartella: call('registrazioniCartella'),
  registrazioniScegliCartella: call('registrazioniScegliCartella'),
  registrazioniApriCartella: call('registrazioniApriCartella'),
  registrazioneStato: call('registrazioneStato'),
  registrazioneRegistra: call('registrazioneRegistra'),
  registrazioneNonFermare: call('registrazioneNonFermare'),
  registrazioneFine: call('registrazioneFine'),
  onRegistrazioneStato: (cb: (s: StatoRegistrazioneProgrammi) => void) => {
    const listener = (_e: unknown, s: StatoRegistrazioneProgrammi): void => cb(s)
    ipcRenderer.on('registrazioneStato', listener)
    return () => ipcRenderer.removeListener('registrazioneStato', listener)
  },
  restoredFrom: call('restoredFrom'),
  standaloneStato: call('standaloneStato'),
  standalonePrendi: call('standalonePrendi'),
  restoredEventsOff: call('restoredEventsOff'),
  serverSyncStatus: call('serverSyncStatus'),
  serverSyncList: call('serverSyncList'),
  serverSyncChoice: call('serverSyncChoice'),
  serverSyncNow: call('serverSyncNow'),
  serverSyncConfirmRemove: call('serverSyncConfirmRemove'),
  serverSyncStop: call('serverSyncStop'),
  serverSyncExport: call('serverSyncExport'),
  onServerSyncStatus: (cb: (s: ServerSyncStatus) => void) => {
    const listener = (_e: unknown, s: ServerSyncStatus): void => cb(s)
    ipcRenderer.on('serverSyncStatus', listener)
    return () => ipcRenderer.removeListener('serverSyncStatus', listener)
  },
  sendRemoteState: (state: RemoteState) => ipcRenderer.send('remote:state', state),
  onRemoteCommand: (cb: (cmd: RemoteCommand, by: string) => Promise<unknown>) => {
    const listener = (_e: unknown, id: number, cmd: RemoteCommand, by: string): void => {
      cb(cmd, by).then(
        (data) => ipcRenderer.send('remote:reply', id, true, data ?? null, ''),
        (e: unknown) => ipcRenderer.send('remote:reply', id, false, null, e instanceof Error ? e.message : String(e))
      )
    }
    ipcRenderer.on('remote:command', listener)
    return () => ipcRenderer.removeListener('remote:command', listener)
  },
  onPonteStatus: (cb: (s: PonteStatus) => void) => {
    const listener = (_e: unknown, s: PonteStatus): void => cb(s)
    ipcRenderer.on('ponteStatus', listener)
    return () => ipcRenderer.removeListener('ponteStatus', listener)
  },
  aggiornamentoStato: call('aggiornamentoStato'),
  aggiornamentoScarica: call('aggiornamentoScarica'),
  aggiornamentoInstalla: call('aggiornamentoInstalla'),
  aggiornamentoControlla: call('aggiornamentoControlla'),
  novitaInstallate: call('novitaInstallate'),
  novitaLette: call('novitaLette'),
  // "Testo grande": ingrandisce tutta la finestra (testo, pulsanti e spazi insieme)
  setZoom: (f: number) => webFrame.setZoomFactor(f),
  onAggiornamento: (cb: (s: AggiornamentoStato) => void) => {
    const listener = (_e: unknown, s: AggiornamentoStato): void => cb(s)
    ipcRenderer.on('aggiornamento', listener)
    return () => ipcRenderer.removeListener('aggiornamento', listener)
  }
}

contextBridge.exposeInMainWorld('radio', api)
