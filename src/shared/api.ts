import type { VoiceInfo, VoiceSettings } from '../../ponte/controllo/src/annunci.ts'
import type { NewsSource } from '../core/news'
import type { CartellaLibreria, Playlist, TrackEdit, TrackSearch } from '../core/db'
import type { EngineStep } from '../core/playout'
import type { ScanProgress } from '../core/scanner'
import type { ListenerStats, ManagedProgramInput, ManagedPrograms, PonteBackup, PonteProgram, PonteState, SpokenTitleState } from '../core/ponteClient'
import type { RemoteCommand, RemoteState } from '../core/remote'
import type { PonteStatus, StudioReport } from '../main/ponte'
import type { StatoRegistrazioneProgrammi } from '../core/registrazioneProgrammi'
import type { ServerSyncStatus, ServerTrackRow } from '../main/serverSync'
import type { MbStatus } from '../main/musicbrainz'
import type { TagService, TagStatus } from '../main/tagServices'
import type { AiResult, AiStatus } from '../main/ai'
import type { EsitoPulizia } from '../main/pulizia'
import type { AiTitoliStatus } from '../main/aiTitoli'
import type { AiPlan } from '../core/aiRotation'
import type { SiaeRow } from '../core/siae'
import type { LibraryFolder, LogEntry, ScheduledEvent, Settings, Track, TrackKind } from '../core/types'

export interface LibraryStatus {
  total: number
  byKind: Record<string, number>
  pendingAnalysis: number
  /** Musica nascosta perché più lunga della durata massima (premixati). */
  hiddenLong: number
  /** Durata massima in minuti (0 = nessun limite), impostata dal pannello del server. */
  maxTrackMinutes: number
  /** Musica che la regia non sceglie da sola: meno musica della durata minima netta (intro, interludi). */
  hiddenShort: number
  /** Durata minima netta in secondi (0 = nessun limite), impostata dal pannello del server. */
  minTrackSeconds: number
  scanning: ScanProgress | null
  analyzing: boolean
  /** Impronte audio calcolate sulla musica (riconoscimento nelle esterne). */
  fingerprints: number
  fingerprintTotal: number
  fingerprinting: boolean
  /** Musica ascoltata per riconoscere i live dal suono (applausi). */
  liveChecked: number
  liveTotal: number
  liveChecking: boolean
  /** Analisi "da DJ" (Mix DJ): brani fatti, totale della musica, in corso. */
  djDone: number
  djTotal: number
  djAnalyzing: boolean
  /** Affinamento notturno dell'AI della voce sulla libreria, in parole semplici. */
  voiceTuning?: string
  /** Cresce quando entrano o escono brani (cartella nuova, chiavetta tolta): la selezione brani si ricarica. */
  changes?: number
  /** Cartelle della libreria che adesso non si raggiungono (chiavetta USB tolta, disco spento): brani nascosti. */
  offline?: string[]
  /** Brani appena arrivati che si stanno preparando prima del resto della libreria. */
  nuovi?: { brani: number; analizzati: number; mixDj: number; musica: number; inCorso: boolean }
}

/** Funzioni che il processo principale offre all'interfaccia (window.radio). */
export type VoiceState = VoiceInfo & { installed: boolean; downloading: boolean }
/** Brano in onda e prossimo, per {brano} e {prossimo_brano} negli annunci. */
export interface AnnounceCtx {
  track?: { title: string; artist: string } | null
  nextTrack?: { title: string; artist: string } | null
  /** Nome della radio (se diverso da quello salvato, per le prove). */
  radio?: string
  /** Quando partirà, più o meno, quello che mette in onda l'evento (ISO): l'ora detta negli annunci. */
  startAt?: string
}

/** Aggiornamento della regia dalle release (si installa solo premendo "Aggiorna"). */
export interface AggiornamentoStato {
  /** installo = la regia si sta chiudendo per installare la versione nuova */
  stato: 'nessuno' | 'disponibile' | 'scarico' | 'pronto' | 'installo' | 'errore'
  /** versione installata */
  attuale: string
  /** versione nuova */
  versione?: string
  percentuale?: number
  errore?: string
  /** esito dell'ultimo controllo: 'in corso', 'ok', 'non riuscito: …', 'non installato' */
  controllo?: string
  /** quando è stato fatto l'ultimo controllo (ISO) */
  controllato?: string
  /** cosa cambia nella regia con l'aggiornamento (dalla versione più recente) */
  novita?: NovitaVersione[]
  /** c'è questa versione più nuova, ma cambia solo il server: la regia non ha bisogno di aggiornarsi */
  soloServer?: string
}

/** Novità di una versione (dalle note della release). */
export interface NovitaVersione {
  versione: string
  novita: string[]
}

/** Novità dell'aggiornamento appena installato, da mostrare alla prima apertura. */
export interface NovitaInstallate {
  da: string
  a: string
  novita: NovitaVersione[]
}

export interface RadioApi {
  /** true nella pagina Musica del pannello (server standalone), dove non c'è il PC della regia. */
  web?: boolean
  // libreria
  listFolders(): Promise<LibraryFolder[]>
  chooseAndAddFolder(kind: TrackKind): Promise<LibraryFolder[]>
  removeFolder(id: number): Promise<LibraryFolder[]>
  scan(): Promise<void>
  libraryStatus(): Promise<LibraryStatus>
  search(q: TrackSearch): Promise<{ tracks: Track[]; total: number }>
  getTrack(id: number): Promise<Track | null>
  getTracks(ids: number[]): Promise<Track[]>
  updateTrack(id: number, edit: TrackEdit): Promise<Track | null>
  /** Categorie della musica (generi di file e servizi, etichette tue) con il numero di brani. */
  categories(): Promise<{ name: string; count: number; mine: boolean }[]>
  /** Artisti in libreria con il numero di brani (per il filtro della selezione brani). */
  artists(): Promise<{ name: string; count: number }[]>
  /** Cartelle della libreria (senza parent) o sottocartelle dirette di `parent`, con il numero di brani. */
  cartelle(parent?: string | null): Promise<CartellaLibreria[]>
  // playlist tue
  listPlaylists(): Promise<Playlist[]>
  createPlaylist(name: string): Promise<number>
  renamePlaylist(id: number, name: string): Promise<void>
  deletePlaylist(id: number): Promise<void>
  playlistTracks(id: number): Promise<{ itemId: number; track: Track }[]>
  /** Aggiunge in fondo (senza doppioni); restituisce quanti brani ha aggiunto. */
  addToPlaylist(id: number, trackIds: number[]): Promise<number>
  removeFromPlaylist(itemId: number): Promise<void>
  movePlaylistItem(itemId: number, delta: -1 | 1): Promise<void>
  /** Mette (on) o toglie un'etichetta tua sui brani; restituisce quanti sono cambiati. */
  setUserTag(ids: number[], tag: string, on: boolean): Promise<number>
  /** Musica che non sembra radiofonica (Track 01, live@, titoli che non sono titoli), col motivo. */
  daControllare(): Promise<{ tracks: (Track & { motivo: string })[]; total: number }>
  /** Doppioni (stesso artista e titolo): la prima copia di ogni gruppo è quella da tenere. */
  doppioni(): Promise<{ gruppi: { tieni: number; tracks: Track[] }[]; total: number }>
  /** "Va bene così": non compaiono più tra quelli da controllare (on = false li rimette). */
  segnaRadiofonico(ids: number[], on?: boolean): Promise<number>
  /** Toglie dalla libreria senza toccare i file. */
  togliDallaLibreria(ids: number[]): Promise<EsitoPulizia>
  /** Toglie dalla libreria e sposta i file nella sottocartella "_Tolti dalla libreria". */
  spostaNegliScarti(ids: number[]): Promise<EsitoPulizia>
  /** Rimette in libreria (e i file spostati tornano al loro posto). */
  rimettiInLibreria(ids: number[]): Promise<EsitoPulizia>
  /** Quanti brani erano stati tolti dalla libreria per i finti applausi del primo controllo dei live. */
  toltiPerFintiApplausi(): Promise<number>
  /** Rimette in libreria i brani tolti per i finti applausi (si riascoltano con il controllo nuovo). */
  rimettiFintiApplausi(): Promise<EsitoPulizia>
  /** Analisi dei titoli con l'AI locale (rifai = da capo su tutta la musica). */
  aiTitoliStatus(): Promise<AiTitoliStatus>
  aiTitoliStart(rifai?: boolean): Promise<AiTitoliStatus>
  aiTitoliStop(): Promise<void>
  /** File con i titoli ancora da giudicare (una parte), per Claude in chat; null = annullato. */
  titoliExport(): Promise<{ file: string; brani: number; restanti: number } | null>
  /** Importa la risposta di Claude sui titoli; null = annullato. */
  titoliImport(): Promise<{ segnalati: number; parteCompleta: boolean; restanti: number } | null>
  onAiTitoliStatus(cb: (s: AiTitoliStatus) => void): () => void
  toltiDallaLibreria(text: string): Promise<{ tracks: (Track & { origPath: string })[]; total: number }>
  mediaUrl(track: Pick<Track, 'id' | 'path'>): string
  listGenres(): Promise<string[]>

  // impostazioni
  getSettings(): Promise<Settings>
  saveSettings(patch: Partial<Settings>): Promise<Settings>

  // eventi a orario
  listEvents(): Promise<ScheduledEvent[]>
  saveEvent(e: Omit<ScheduledEvent, 'id'> & { id?: number }): Promise<ScheduledEvent[]>
  deleteEvent(id: number): Promise<ScheduledEvent[]>

  // rotazione e registro (usati dal motore di messa in onda)
  fillQueue(upcoming: { trackId: number; at: string }[], count: number, endBy?: string | null, from?: string | null): Promise<Track[]>
  logStart(track: Track, at: string): Promise<number>
  /** Esegue le azioni di un evento e restituisce i passi per il motore. */
  expandEvent(event: ScheduledEvent, ctx?: AnnounceCtx): Promise<EngineStep[]>
  /** Sceglie un file di playlist o una cartella. */
  choosePath(kind: 'playlist' | 'folder' | 'audio'): Promise<string | null>
  /** Prova una fonte di notiziari: scarica come all'ora dell'evento e restituisce il brano da ascoltare. */
  newsTest(source: NewsSource): Promise<{ track: Track | null; note: string }>
  /** Voci della voce sintetica, con lo stato (scaricata o no). */
  voiceList(): Promise<VoiceState[]>
  voiceInstall(id: string): Promise<VoiceState[]>
  voiceRemove(id: string): Promise<VoiceState[]>
  /** Prova un annuncio: restituisce il brano da ascoltare in preascolto. */
  voiceTest(text: string, voice?: VoiceSettings, ctx?: AnnounceCtx): Promise<{ track: Track | null; note: string }>
  logEnd(logId: number, at: string, playedSeconds: number): Promise<void>
  listLog(from: string, to: string): Promise<LogEntry[]>
  /** Scrive una riga nel registro degli errori della regia (logs/regia.log). */
  registroRegia(riga: string): Promise<void>
  /** Legge dal disco il file del prossimo brano poco prima che serva (cartelle sincronizzate, dischi lenti). */
  preparaBrano(trackId: number): Promise<void>
  /** Tutto il file di un indirizzo media:// (Mix DJ). */
  leggiMedia(url: string): Promise<Uint8Array>
  exportLogCsv(from: string, to: string): Promise<string | null>
  /** Report SIAE del trimestre (q = 1..4), dopo aver scaricato i brani suonati dal server. */
  siaeReport(year: number, q: number): Promise<{ rows: SiaeRow[]; serverError: string | null }>
  exportSiaeCsv(year: number, q: number): Promise<string | null>
  /** Musica a cui mancano autori, editore o un codice. */
  incompleteMusic(): Promise<{ tracks: Track[]; total: number }>
  mbStatus(): Promise<MbStatus>
  mbStart(): Promise<void>
  mbStop(): Promise<void>
  mbRetry(): Promise<MbStatus>
  onMbStatus(cb: (s: MbStatus) => void): () => void
  /** Discogs e Last.fm. */
  tagStatus(): Promise<TagStatus[]>
  tagStart(s: TagService): Promise<void>
  tagStop(s: TagService): Promise<void>
  tagRetry(s: TagService): Promise<TagStatus>
  onTagStatus(cb: (s: TagStatus) => void): () => void

  // rotazioni generate dall'AI
  aiStatus(): Promise<AiStatus>
  aiDownload(): Promise<void>
  aiCancelDownload(): Promise<void>
  aiRemoveModel(): Promise<void>
  aiGenerate(description: string): Promise<AiResult>
  aiCancelGenerate(): Promise<void>
  aiPreview(plan: AiPlan): Promise<AiResult>
  /** Salva il file per Claude; restituisce il percorso o null se annullato. */
  aiExport(description: string): Promise<string | null>
  /** Testo del file per Claude (per il pannello del server). */
  aiExportText(description: string): Promise<string>
  /** Apre il piano di Claude e lo ricontrolla; null se annullato. */
  aiImport(): Promise<AiResult | null>
  aiApply(plan: AiPlan, replace: boolean): Promise<ScheduledEvent[]>
  onAiStatus(cb: (s: AiStatus) => void): () => void

  onLibraryStatus(cb: (s: LibraryStatus) => void): () => void

  // ponte
  ponteStatus(): Promise<PonteStatus>
  /** Cattura dell'audio da inviare al ponte avviata/fermata. */
  ponteCapture(active: boolean, sampleRate: number): Promise<void>
  /** PCM s16le stereo interleaved da inviare al ponte. */
  sendPcm(pcm: ArrayBuffer): void
  ponteReport(r: StudioReport): Promise<void>
  ponteBackupNow(): Promise<string>
  ponteListBackups(): Promise<PonteBackup[]>
  ponteState(): Promise<PonteState>
  /** Titolo parlato (quando non suona nessun brano): anteprima e testo libero; null = ponte non raggiungibile. */
  ponteSpokenTitle(): Promise<SpokenTitleState | null>
  ponteSetSpokenText(testo: string): Promise<SpokenTitleState>
  ponteListPrograms(): Promise<PonteProgram[]>
  /** Programmi del server, gestiti dalla regia come dal pannello. */
  programsManage(): Promise<ManagedPrograms>
  programSave(p: ManagedProgramInput): Promise<ManagedPrograms>
  programDelete(id: string): Promise<ManagedPrograms>
  programArt(id: string): Promise<string | null>
  /** Sceglie un'immagine dal PC e la manda come copertina (null = annullato). */
  programChooseArt(id: string): Promise<ManagedPrograms | null>
  ponteListeners(periodo: 'giorno' | 'settimana' | 'mese', data: string): Promise<ListenerStats>
  /** Salva le statistiche del periodo in Excel o PDF (null = annullato); restituisce il percorso. */
  ponteListenersExport(formato: 'excel' | 'pdf', periodo: 'giorno' | 'settimana' | 'mese', data: string): Promise<string | null>
  ponteReplay(programId: string, episodeId?: string): Promise<Track | null>
  ponteTestNotification(): Promise<{ ok: boolean; results: { channel: string; ok: boolean; error?: string }[] }>
  /** Scarica il backup e riavvia il programma per ripristinarlo. */
  ponteRestore(name: string): Promise<void>
  // registrazione dei programmi dallo studio
  /** Dove vanno le registrazioni: quella in uso, quella di base e quella scelta ('' = di base). */
  registrazioniCartella(): Promise<{ inUso: string; base: string; scelta: string; ripiego: boolean; motivo: string | null }>
  /** Finestra per scegliere la cartella; null = annullato. Non salva: la cartella va salvata con saveSettings. */
  registrazioniScegliCartella(): Promise<{ cartella: string } | { errore: string } | null>
  registrazioniApriCartella(quale: 'in-uso' | 'base'): Promise<void>
  registrazioneStato(): Promise<StatoRegistrazioneProgrammi>
  /** "Registra adesso", "Segna inizio" o registrazione a mano del programma scelto. */
  registrazioneRegistra(programId?: string): Promise<StatoRegistrazioneProgrammi>
  registrazioneNonFermare(): Promise<StatoRegistrazioneProgrammi>
  registrazioneFine(): Promise<StatoRegistrazioneProgrammi>
  onRegistrazioneStato(cb: (s: StatoRegistrazioneProgrammi) => void): () => void
  /** Se all'avvio è stato ripristinato un backup: dove è stata messa la versione precedente. */
  standaloneStato(): Promise<{ offerta: { quando: string; brani: number } | null; mancano: number }>
  /** Prende i dati del server che era uno standalone (la regia si riavvia). */
  standalonePrendi(): Promise<void>
  restoredFrom(): Promise<string | null>
  /** Eventi con un comando esterno spenti dopo il ripristino. */
  restoredEventsOff(): Promise<string[]>
  onPonteStatus(cb: (s: PonteStatus) => void): () => void
  // aggiornamento della regia
  aggiornamentoStato(): Promise<AggiornamentoStato>
  /** Scarica la versione nuova senza installarla (stato 'pronto' quando ha finito). */
  aggiornamentoScarica(): Promise<void>
  aggiornamentoInstalla(): Promise<void>
  aggiornamentoControlla(): Promise<AggiornamentoStato>
  onAggiornamento(cb: (s: AggiornamentoStato) => void): () => void
  /** novità dell'aggiornamento appena installato (null se non c'è niente da mostrare) */
  novitaInstallate(): Promise<NovitaInstallate | null>
  novitaLette(): Promise<void>
  /** Ingrandimento di tutta la finestra (1 = normale), per "Testo grande". */
  setZoom(f: number): void
  // libreria del server (diretta autonoma)
  serverSyncStatus(): Promise<ServerSyncStatus>
  serverSyncList(filter: 'esclusi' | 'tutti', q: string): Promise<ServerTrackRow[]>
  /** Scelta a mano: true = sul server, false = no, null = decide la regola. */
  serverSyncChoice(id: number, choice: boolean | null): Promise<void>
  serverSyncNow(): Promise<string>
  /** Esegue le cancellazioni sul server rimaste in attesa di conferma (più di 20 in una volta). */
  serverSyncConfirmRemove(): Promise<string>
  serverSyncStop(): Promise<void>
  /** Copia la selezione su un disco scelto dall'utente; null se annullato. */
  serverSyncExport(): Promise<string | null>
  onServerSyncStatus(cb: (s: ServerSyncStatus) => void): () => void
  /** Stato della regia per il pannello remoto. */
  sendRemoteState(state: RemoteState): void
  /** Comandi dal pannello remoto: la funzione restituisce la risposta. */
  onRemoteCommand(cb: (cmd: RemoteCommand, by: string) => Promise<unknown>): () => void
}

declare global {
  interface Window {
    radio: RadioApi
  }
}
