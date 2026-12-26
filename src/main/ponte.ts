import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sanitizeRestoredFile, type RadioDb } from '../core/db'
import { backupDue, parsePonteHost, ritardoAscoltoRegia, PonteClient, ponteControlBase, type PonteAlarm, type PonteBackup, type ListenerStats, type PonteProgram, type PonteState, type SpokenTitleState, type ManagedProgramInput, type ManagedPrograms } from '../core/ponteClient'
import { SpokenTrigger, type InOnda } from '../core/titoloParlato'
import { pickReplay } from '../core/eventActions'
import { replicheInArrivo, type ReplicheCache } from '../core/replicheCache'
import type { PonteSettings, ScheduledEvent, Track } from '../core/types'
import { Uplink, type UplinkLike, type UplinkStatus } from '../core/uplink'
import type { EsternaStatus } from '../../ponte/controllo/src/protocol.ts'
import { RemoteLink, remoteTrack, remoteUrl, type RemoteCommand, type RemoteLinkStatus, type RemoteState } from '../core/remote'

export interface StudioReport {
  mode: 'auto' | 'manual'
  onAir: boolean
  /** Per il titolo parlato: con solo jingle, spot o annunci va subito. */
  suona: InOnda
  artist: string
  title: string
}

export interface PonteStatus {
  uplink: UplinkStatus
  remote: RemoteLinkStatus
  /** Il servizio di controllo risponde? null = non configurato. */
  controlOk: boolean | null
  controlError: string | null
  alarms: PonteAlarm[]
  lastBackup: string | null
  backupError: string | null
  backupRunning: boolean
  /** App Radio Esterna (dirette da fuori), con l'indirizzo per ascoltarla in preascolto. */
  esterna: (EsternaStatus & { ascoltoUrl: string | null }) | null
}

const HEARTBEAT_MS = 15_000
/** Dopo un backup automatico non riuscito si riprova tra un po', non a ogni segnale di vita (il 4G costa). */
const BACKUP_RETRY_MS = 15 * 60_000
export const RESTORE_FILE = 'radio-ripristino.db'

/**
 * Prima di aprire il database: se è stato scaricato un backup da ripristinare lo mette al posto
 * di quello attuale, tenendo da parte la versione precedente.
 */
export function applyPendingRestore(dataDir: string): string | null {
  const pending = join(dataDir, RESTORE_FILE)
  if (!existsSync(pending)) return null
  const current = join(dataDir, 'radio.db')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const kept = join(dataDir, `radio-prima-del-ripristino-${stamp}.db`)
  // trigger e viste di un backup arrivato da fuori non devono mai girare nella regia
  try {
    sanitizeRestoredFile(pending)
  } catch (e) {
    // backup illeggibile: messo da parte, la regia riparte con il database di prima
    renameSync(pending, `${pending}.rifiutato`)
    throw e
  }
  if (existsSync(current)) {
    // le ultime scritture stanno ancora nel file -wal: aprendo e chiudendo entrano nel database messo da parte
    try {
      const db = new DatabaseSync(current)
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } finally {
        db.close()
      }
    } catch {
      // database rovinato: si tiene da parte com'è
    }
    renameSync(current, kept)
    // se un altro programma lo teneva aperto (la regia di prima che si sta ancora chiudendo) il -wal è ancora pieno:
    // va con il suo database, altrimenti si perderebbero le ultime scritture
    if (existsSync(`${current}-wal`)) renameSync(`${current}-wal`, `${kept}-wal`)
  }
  for (const ext of ['-wal', '-shm']) rmSync(current + ext, { force: true })
  renameSync(pending, current)
  return kept
}

/** Tutto ciò che riguarda il ponte dal lato regia: invio audio, segnali di vita, titoli, backup. */
export class PonteService {
  private uplink: UplinkLike
  private settings: PonteSettings | null = null
  private sampleRate = 0
  private capturing = false
  private report: StudioReport = { mode: 'manual', onAir: false, suona: 'niente', artist: '', title: '' }
  private remote: RemoteLink
  /** Esegue nell'interfaccia i comandi che riguardano la messa in onda. */
  runInUi: (cmd: RemoteCommand, by: string) => Promise<unknown> = async () => {
    throw new Error('regia non pronta')
  }
  /** Solo nel motore del server standalone: dati della regia da portare qui (vedi importaDati.ts). */
  importa: { avvia: () => Promise<unknown>; stato: () => unknown } | null = null
  private esterna: EsternaStatus | null = null
  /** Quando è partita questa regia: il ponte capisce così se dopo un aggiornamento si è riaperta davvero. */
  private readonly avvio = new Date().toISOString()
  private status: Omit<PonteStatus, 'uplink' | 'remote' | 'esterna'> = {
    controlOk: null,
    controlError: null,
    alarms: [],
    lastBackup: null,
    backupError: null,
    backupRunning: false
  }
  private timer: ReturnType<typeof setInterval> | null = null
  private listeners = new Set<(s: PonteStatus) => void>()
  private db: RadioDb
  private dataDir: string
  private lastBackupFile: string
  private backupRetryAt = 0
  /** Ritardo di chi ascolta in HLS detto dal server (secondi), null se non lo dice. */
  private ritardoServer: number | null = null

  constructor(
    db: RadioDb,
    dataDir: string,
    ffmpegPath: string | null,
    log: (riga: string) => void = () => {},
    /** Invio al ponte (nella regia: in un processo a parte, vedi uplinkProcesso.ts). */
    uplink?: UplinkLike,
    /** Mixer a cui mandare l'audio, se non è allo stesso indirizzo del controllo (motore del server: rete Docker). */
    private readonly mixerHost?: string
  ) {
    this.db = db
    this.dataDir = dataDir
    this.uplink = uplink ?? new Uplink(ffmpegPath ?? 'ffmpeg', log)
    this.uplink.onStatus(() => this.emit())
    this.remote = new RemoteLink(
      async (cmd, by) => {
        // la ricerca la fa direttamente il database, il resto lo esegue il motore di messa in onda
        if (cmd.type === 'search') return this.db.searchTracks({ text: String(cmd.q ?? '').slice(0, 200), limit: 50 }).tracks.map(remoteTrack)
        if (cmd.type === 'importaRegia' || cmd.type === 'importaStato') {
          if (!this.importa) throw new Error('si può fare solo nel server standalone')
          return cmd.type === 'importaRegia' ? this.importa.avvia() : this.importa.stato()
        }
        // le impostazioni si cambiano solo dalla pagina Musica, che le controlla prima (serverMotore.ts)
        if (cmd.type === 'salvaImpostazioni' || cmd.type === 'rifaiCoda') throw new Error('comando non permesso')
        return this.runInUi(cmd, by)
      },
      () => this.emit(),
      undefined,
      {
        onEsterna: (e) => {
          this.esterna = e
          this.emit()
        }
      }
    )
    this.lastBackupFile = join(dataDir, 'ultimo-backup.txt')
    try {
      this.status.lastBackup = readFileSync(this.lastBackupFile, 'utf8').trim() || null
    } catch {
      // nessun backup fatto finora
    }
  }

  onStatus(cb: (s: PonteStatus) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  getStatus(): PonteStatus {
    return { ...this.status, uplink: this.uplink.getStatus(), remote: this.remote.getStatus(), esterna: this.esternaInfo() }
  }

  /** Stato dell'app Radio Esterna con l'indirizzo per ascoltarla (solo se è collegata o in onda). */
  private esternaInfo(): PonteStatus['esterna'] {
    const e = this.esterna
    if (!e || this.remote.getStatus().state !== 'collegato') return null
    const p = this.settings
    const url = e.ascolto && p ? `${ponteControlBase(p.host, p.controlPort, p.controlHttps)}/api/esterna/ascolta?t=${encodeURIComponent(e.ascolto)}` : null
    return { ...e, ascoltoUrl: url }
  }

  private emit(): void {
    const s = this.getStatus()
    for (const l of this.listeners) l(s)
  }

  client(): PonteClient | null {
    const p = this.settings
    if (!p || !p.host.trim() || !p.controlToken) return null
    return new PonteClient(p.host, p.controlPort, p.controlToken, p.controlHttps)
  }

  private srtHost(): string {
    if (this.mixerHost) return this.mixerHost
    return parsePonteHost(this.settings?.host ?? '').hostname
  }

  /**
   * Secondi dopo i quali chi ascolta in HLS sente quello che la regia manda in onda adesso: gli annunci lo
   * aggiungono all'ora che dicono (scelta di cristian, 07/12/2026). 0 se la regia non trasmette al server.
   */
  listenerDelaySeconds(): number {
    if (!this.settings?.enabled) return 0
    return ritardoAscoltoRegia(this.ritardoServer, this.settings.latencyMs)
  }

  applySettings(p: PonteSettings): void {
    this.settings = p
    this.syncUplink()
    if (p.remoteControl && p.host.trim() && p.controlToken) this.remote.start(remoteUrl(p.host, p.controlPort, p.controlHttps), p.controlToken)
    else this.remote.stop()
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), HEARTBEAT_MS)
      void this.tick()
    }
  }

  /** L'interfaccia ha avviato (o fermato) la cattura dell'audio da inviare. */
  setCapture(active: boolean, sampleRate: number): void {
    this.capturing = active
    this.sampleRate = sampleRate
    this.syncUplink()
  }

  private syncUplink(): void {
    const p = this.settings
    if (p?.enabled && this.srtHost() && this.capturing && this.sampleRate > 0) {
      this.uplink.start(
        { host: this.srtHost(), srtPort: p.srtPort, passphrase: p.passphrase, latencyMs: p.latencyMs, bitrateKbps: p.bitrateKbps },
        this.sampleRate
      )
    } else if (this.uplink.getStatus().state !== 'spento') {
      this.uplink.stop()
    }
  }

  writePcm(pcm: Uint8Array): void {
    this.uplink.write(pcm)
  }

  setReport(r: StudioReport): void {
    this.report = r
    this.spoken.update(r.suona)
  }

  /** Dopo 5 secondi senza brani il ponte manda il titolo parlato (programma e conduttore). */
  private spoken = new SpokenTrigger(async () => {
    const c = this.client()
    if (!c || !this.settings?.sendMetadata || !this.settings.enabled) return true
    await c.spoken()
    return true
  })

  /** Titolo parlato: anteprima e testo libero (null = ponte non configurato o non raggiungibile). */
  async spokenTitle(): Promise<SpokenTitleState | null> {
    const c = this.client()
    if (!c) return null
    return c.spokenTitle().catch(() => null)
  }

  async setSpokenText(testo: string): Promise<SpokenTitleState> {
    const c = this.client()
    if (!c) throw new Error('ponte non configurato')
    return c.setSpokenText(testo)
  }

  /** Stato della regia per il pannello remoto. */
  sendRemoteState(state: RemoteState): void {
    this.remote.sendState({ ...state, uplink: this.uplink.getStatus().state, ritardoAudio: (this.settings?.latencyMs ?? 0) / 1000 })
  }

  /** Un brano è andato in onda: titolo agli Icecast (non per jingle e spot). */
  onTrackStart(track: Track): void {
    const c = this.client()
    if (!c || !this.settings?.sendMetadata || !this.settings.enabled) return
    if (track.kind === 'jingle' || track.kind === 'spot') return
    c.metadata(track.artist, track.title, Math.max(0, (track.cueOut || track.duration) - track.cueIn)).catch(() => {
      // non è grave: il prossimo brano riproverà
    })
  }

  private async tick(): Promise<void> {
    // titolo parlato non arrivato al ponte: si riprova
    this.spoken.update(this.report.suona)
    const c = this.client()
    if (!c) {
      if (this.status.controlOk !== null) {
        this.status = { ...this.status, controlOk: null, controlError: null, alarms: [] }
        this.emit()
      }
      return
    }
    try {
      const up = this.uplink.getStatus()
      const { alarms, maxTrackMinutes, minTrackSeconds, ritardoAscolto } = await c.heartbeat({
        ...this.report,
        avvio: this.avvio,
        uplink: up.state,
        uplinkMessage: up.message,
        reconnects: up.reconnects
      })
      // durata massima dei brani (premixati): si sceglie nel pannello del server, la regia la segue
      if (maxTrackMinutes !== null && maxTrackMinutes !== this.db.getSettings().maxTrackMinutes) {
        this.db.saveSettings({ maxTrackMinutes })
      }
      // durata minima netta (intro, interludi): anche questa dal pannello
      if (minTrackSeconds !== null && minTrackSeconds !== this.db.getSettings().minTrackSeconds) {
        this.db.saveSettings({ minTrackSeconds })
      }
      this.ritardoServer = ritardoAscolto
      this.status = { ...this.status, controlOk: true, controlError: null, alarms }
    } catch (e) {
      this.status = { ...this.status, controlOk: false, controlError: e instanceof Error ? e.message : String(e) }
    }
    this.emit()
    const last = this.status.lastBackup ? new Date(this.status.lastBackup) : null
    if (this.settings && backupDue(new Date(), this.settings.backupHour, last) && !this.status.backupRunning && Date.now() >= this.backupRetryAt) {
      await this.backupNow().catch(() => {
        this.backupRetryAt = Date.now() + BACKUP_RETRY_MS
      })
    }
  }

  /**
   * La regia si chiude per aggiornarsi: lo dice al ponte (avviso su Telegram al posto dell'allarme).
   * Un ponte irraggiungibile, o vecchio che non conosce l'avviso, non ferma l'aggiornamento.
   */
  async annunciaAggiornamento(versione: string): Promise<void> {
    await this.client()?.updating(versione, this.avvio).catch(() => undefined)
  }

  async backupNow(): Promise<string> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    this.status = { ...this.status, backupRunning: true }
    this.emit()
    const tmp = join(this.dataDir, `.backup-${Date.now()}.db`)
    try {
      this.db.backupTo(tmp)
      const name = await c.uploadBackup(readFileSync(tmp))
      const at = new Date().toISOString()
      writeFileSync(this.lastBackupFile, at)
      this.status = { ...this.status, lastBackup: at, backupError: null }
      return name
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.status = { ...this.status, backupError: msg }
      throw new Error(msg)
    } finally {
      rmSync(tmp, { force: true })
      this.status = { ...this.status, backupRunning: false }
      this.emit()
    }
  }

  async listBackups(): Promise<PonteBackup[]> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    return c.listBackups()
  }

  /** Scarica il backup scelto; verrà messo al posto del database al prossimo avvio. */
  async prepareRestore(name: string): Promise<void> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    const data = await c.downloadBackup(name)
    // controllo minimo: dev'essere un database SQLite
    if (Buffer.from(data.subarray(0, 15)).toString('latin1') !== 'SQLite format 3') throw new Error('Il file scaricato non è un database valido')
    writeFileSync(join(this.dataDir, RESTORE_FILE), data)
  }

  /** Dati della regia di oggi caricati dal pannello (server standalone). */
  scaricaDatiRegia(): Promise<Uint8Array> {
    return this.need().downloadDatiRegia()
  }

  async remoteState(): Promise<PonteState> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    return c.state()
  }

  async listenerStats(periodo: 'giorno' | 'settimana' | 'mese', data: string): Promise<ListenerStats> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    return c.listenerStats(periodo, data)
  }

  async listenerExport(formato: 'excel' | 'pdf', periodo: 'giorno' | 'settimana' | 'mese', data: string): Promise<{ name: string; data: Buffer }> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    return c.listenerExport(formato, periodo, data)
  }

  /** Programmi del server con le puntate pubblicate (repliche). */
  async listPrograms(): Promise<PonteProgram[]> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    return c.listPrograms()
  }

  private need(): PonteClient {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token (scheda Collegamento)')
    return c
  }

  /** Gestione dei programmi del server dalla regia. */
  managePrograms(): Promise<ManagedPrograms> {
    return this.need().managePrograms()
  }
  saveProgram(p: ManagedProgramInput): Promise<ManagedPrograms> {
    return this.need().saveProgram(p)
  }
  deleteProgram(id: string): Promise<ManagedPrograms> {
    return this.need().deleteProgram(id)
  }
  programArt(id: string): Promise<string | null> {
    return this.need().programArt(id)
  }
  setProgramArt(id: string, data: Uint8Array): Promise<ManagedPrograms> {
    return this.need().setProgramArt(id, data)
  }

  /** Brano per la replica di una puntata (la più recente del programma se manca episodeId). */
  async replayTrack(programId: string, episodeId?: string): Promise<Track | null> {
    const t = pickReplay(await this.listPrograms(), programId, episodeId)
    // se la puntata è già stata scaricata sul PC va in onda da lì (niente buchi se cade il 4G)
    return t && this.repliche ? this.repliche.perLaMessaInOnda(t) : t
  }

  /** Puntate scaricate in anticipo per le repliche (vedi replicheCache.ts). */
  repliche: ReplicheCache | null = null

  /** Scarica sul PC le puntate delle repliche programmate nelle prossime ore. */
  async preparaRepliche(events: ScheduledEvent[], now = new Date()): Promise<void> {
    const cache = this.repliche
    if (!cache) return
    cache.pulisci(now.getTime())
    const prossime = replicheInArrivo(events, now)
    if (!prossime.length || !this.client()) return
    const programmi = await this.listPrograms()
    for (const r of prossime) {
      const t = pickReplay(programmi, r.programId, r.episodeId)
      if (!t || cache.pronto(t.path)) continue
      // una alla volta: la linea serve prima di tutto alla diretta
      await cache.scarica(t.path, t.title.replace(/^Replica: /, '')).catch(() => undefined)
    }
  }

  async testNotification(): Promise<{ ok: boolean; results: { channel: string; ok: boolean; error?: string }[] }> {
    const c = this.client()
    if (!c) throw new Error('Ponte non configurato: servono indirizzo e token')
    return c.testNotification()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.uplink.stop()
    this.remote.stop()
  }
}
