import { ANALYSIS_TIMEOUT_MS, analyzeFile } from '../core/analyzer'
import { fingerprintFile } from '../core/fingerprintFile'
import { secondiApplausi } from '../core/liveAudio'
import { DjAnalyzer, DjWorkerError, decodeMono, type DjAvvio } from './djAnalyzer'
import type { RadioDb } from '../core/db'
import { scanFolder, scanLibrary, type ScanProgress } from '../core/scanner'
import type { Track } from '../core/types'
import type { LibraryStatus } from '../shared/api'
import { ControlloCartelle } from './controlloCartelle'

/** I file modificati da meno di così si stanno ancora copiando: si leggono al giro dopo. */
const RECENTE_MS = 5000
/** Dopo quanto si rilegge una cartella con file ancora in copia. */
const RILETTURA_MS = 15000
/** Oltre questi brani nuovi tutti insieme (la prima scansione della libreria) non si passa avanti a nessuno. */
const MAX_PRIORITARI = 3000

/**
 * Gestisce scansione e analisi in background, un file alla volta,
 * per non togliere risorse alla messa in onda.
 */
export class LibraryService {
  private scanning: ScanProgress | null = null
  private analyzing = false
  private fingerprinting = false
  private liveChecking = false
  private djRunning = false
  private dj: DjAnalyzer | null
  private stopRequested = false
  private abort: AbortController | null = null
  private listeners = new Set<(s: LibraryStatus) => void>()
  private chiuso = false
  /** Cresce quando entrano o escono brani: la selezione brani si ricarica. */
  private changes = 0
  private controlli: ControlloCartelle | null = null

  constructor(
    private db: RadioDb,
    private ffmpegPath: string | null,
    djWorkerUrl?: URL,
    /** Errori gravi (registro della regia). */
    private log: (riga: string) => void = () => {},
    /** Modello ONNX della piccola AI dei battiti (Beat This!). */
    beatModelPath = '',
    /** Testa dell'AI della voce affinata sulla libreria (se c'è). */
    voiceHeadPath = '',
    /** Come avviare l'analisi per il Mix DJ (assente = worker_thread). */
    djAvvio?: DjAvvio
  ) {
    this.dj = djWorkerUrl ? new DjAnalyzer(djWorkerUrl, beatModelPath, (w) => this.log(`analisi per il Mix DJ: ${w}`), voiceHeadPath, djAvvio) : null
  }

  private voiceTuning = ''

  /** Stato dell'affinamento notturno dell'AI della voce, per la Libreria. */
  setVoiceTuning(text: string): void {
    this.voiceTuning = text
    this.emit()
  }

  /** L'AI della voce è stata affinata: si rifà la voce dei brani con l'analisi DJ, in sottofondo. */
  voiceHeadChanged(): void {
    this.dj?.reload()
    const n = this.db.redoDjForVoice()
    this.log(`AI della voce affinata: ${n} brani da rianalizzare in sottofondo`)
    this.emit()
    void this.djAll()
  }

  onStatus(cb: (s: LibraryStatus) => void): void {
    this.listeners.add(cb)
  }

  status(): LibraryStatus {
    const fp = this.db.fingerprintStats()
    return {
      ...this.db.libraryStats(),
      scanning: this.scanning,
      analyzing: this.analyzing,
      fingerprints: fp.done,
      fingerprintTotal: fp.total,
      fingerprinting: this.fingerprinting,
      ...(() => {
        const l = this.db.liveStats()
        return { liveChecked: l.done, liveTotal: l.total, liveChecking: this.liveChecking }
      })(),
      ...this.djStatus(),
      changes: this.changes,
      offline: this.controlli?.offline() ?? [],
      ...(this.urgent.size ? { nuovi: this.nuoviStatus() } : {}),
      ...(this.voiceTuning ? { voiceTuning: this.voiceTuning } : {})
    }
  }

  /**
   * Tiene d'occhio le cartelle della libreria: brani copiati (pochi secondi dopo la fine della copia),
   * chiavette USB e dischi staccati o ricollegati (ogni 30 secondi) e un controllo completo ogni 10 minuti.
   */
  avviaControlli(): void {
    if (this.controlli || this.chiuso) return
    this.controlli = new ControlloCartelle({
      folders: () => this.db.listFolders(),
      scanFolder: (dir) => this.scanFolder(dir),
      scanAll: () => this.scan(),
      noto: (p) => this.db.fileState(p),
      cartellaNota: (d) => this.db.hasTracksUnder(d),
      onOffline: () => {
        this.changes++
        this.emit()
      },
      log: this.log
    })
    this.controlli.start()
  }

  /** Cartella aggiunta alla libreria: si legge subito e la si tiene d'occhio. */
  folderAdded(dir: string): void {
    void this.scanFolder(dir)
    this.foldersChanged()
  }

  /** Cartelle della libreria aggiunte o tolte: si allineano gli osservatori. */
  foldersChanged(): void {
    void this.controlli?.sync()
  }

  private emit(): void {
    const s = this.status()
    for (const l of this.listeners) l(s)
  }

  /** Scansione di tutta la libreria (pulsante "Aggiorna libreria", all'avvio e ogni tanto da sola). */
  scan(): Promise<void> {
    return this.accoda(null)
  }

  /** Scansione veloce di una sola cartella (e sottocartelle) dentro la libreria: i brani appena copiati. */
  scanFolder(dir: string): Promise<void> {
    return this.accoda(dir)
  }

  private queue: Promise<void> = Promise.resolve()
  private queued = new Map<string, Promise<void>>()

  /** Una scansione alla volta, senza doppioni in attesa (null = tutta la libreria). */
  private accoda(dir: string | null): Promise<void> {
    const key = dir === null ? '\u0000tutta' : dir
    const already = this.queued.get(key) ?? (dir !== null ? this.queued.get('\u0000tutta') : undefined)
    if (already) return already
    const p = this.queue.then(async () => {
      this.queued.delete(key)
      if (this.chiuso) return
      try {
        await this.esegui(dir)
      } catch (err) {
        this.log(`scansione della libreria non riuscita: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
    this.queued.set(key, p)
    this.queue = p
    return p
  }

  private async esegui(dir: string | null): Promise<void> {
    this.scanning = { folder: dir ?? '', seen: 0, added: 0, updated: 0, errors: 0, disabled: 0, done: false }
    this.emit()
    let res: Awaited<ReturnType<typeof scanFolder>> = null
    try {
      // lo stato (con i conteggi della libreria) al massimo una volta al secondo: con 20.000 brani erano centinaia
      // di conteggi per ogni controllo della libreria
      let lastEmit = 0
      const onProgress = (p: ScanProgress): void => {
        this.scanning = p
        if (!p.done && Date.now() - lastEmit < 1000) return
        lastEmit = Date.now()
        this.emit()
      }
      res = dir === null ? await scanLibrary(this.db, onProgress, undefined, { recentMs: RECENTE_MS }) : await scanFolder(this.db, dir, onProgress, { recentMs: RECENTE_MS })
    } finally {
      this.scanning = null
      if (res && (res.added || res.updated || res.disabled)) this.changes++
      this.emit()
    }
    if (!res) return
    // file che si stavano ancora copiando: la cartella si rilegge tra poco (per la libreria intera basta il controllo
    // delle cartelle, che se ne accorge alla fine della copia)
    if (res.recent && dir !== null) this.later(() => void this.scanFolder(dir), RILETTURA_MS)
    if (res.ids.length) {
      // brani arrivati a mano (non con la prima scansione di tutta la libreria): pronti per primi
      if (res.ids.length <= MAX_PRIORITARI) {
        this.prepara(res.ids)
        this.onNewTracks(res.ids)
        return
      }
    }
    void this.analyzeAll()
  }

  /** Brani nuovi: ricerca dei dati su MusicBrainz (impostata da fuori). */
  onNewTracks: (ids: number[]) => void = () => {}

  private timers = new Set<ReturnType<typeof setTimeout>>()
  private later(fn: () => void, ms: number): void {
    if (this.chiuso) return
    const t = setTimeout(() => {
      this.timers.delete(t)
      fn()
    }, ms)
    this.timers.add(t)
  }

  // ---------- brani appena arrivati: preparati per primi ----------

  private urgent = new Set<number>()
  private urgentRunning = false

  /**
   * Prepara subito questi brani (inizio/fine, impronta, live, analisi da DJ) prima del resto della libreria:
   * il lavoro di fondo si ferma (il brano a metà resta da fare) e riprende dopo.
   */
  prepara(ids: number[]): void {
    if (this.chiuso || !ids.length) return
    for (const id of ids) this.urgent.add(id)
    this.emit()
    void this.corsiaVeloce()
  }

  private busy(): boolean {
    return this.analyzing || this.fingerprinting || this.liveChecking || this.djRunning
  }

  private async corsiaVeloce(): Promise<void> {
    if (this.urgentRunning) return // i brani in più li prende il giro in corso
    this.urgentRunning = true
    try {
      this.interrompi()
      while (this.busy()) await new Promise((r) => setTimeout(r, 50))
      if (this.chiuso || !this.ffmpegPath) return
      this.stopRequested = false
      const abort = (this.abort = new AbortController())
      const solo = (): number[] => [...this.urgent]
      try {
        // si rifà il giro se nel frattempo sono arrivati altri brani
        for (let n = -1; n !== this.urgent.size && !this.stopRequested; ) {
          n = this.urgent.size
          this.analyzing = true
          this.emit()
          await this.ciclo((k) => this.db.pendingAnalysis(k, solo()), (t) => this.analizzaUno(t, abort.signal))
          this.analyzing = false
          this.fingerprinting = true
          this.emit()
          await this.ciclo((k) => this.db.pendingFingerprint(k, solo()), (t) => this.improntaUno(t))
          this.fingerprinting = false
          this.liveChecking = true
          this.emit()
          await this.ciclo((k) => this.db.pendingLive(k, solo()), (t) => this.liveUno(t, abort.signal))
          this.liveChecking = false
          if (this.dj) {
            this.djRunning = true
            this.djCrashes = 0
            this.emit()
            await this.ciclo((k) => this.db.pendingDj(k, solo()), (t) => this.djUno(t, abort.signal))
            this.djRunning = false
            this.dj.close()
          }
        }
      } finally {
        this.analyzing = this.fingerprinting = this.liveChecking = this.djRunning = false
        if (this.abort === abort) this.abort = null
      }
    } finally {
      this.urgentRunning = false
      this.urgent.clear()
      this.emit()
      // riprende il resto della libreria
      if (!this.chiuso) void this.analyzeAll()
    }
  }

  /** Brani appena arrivati e quanti sono già pronti (per la Libreria). */
  private nuoviStatus(): LibraryStatus['nuovi'] {
    if (!this.urgent.size) return undefined
    return { ...this.db.prontezza([...this.urgent]), inCorso: true }
  }

  // ---------- lavoro di fondo, un brano alla volta ----------

  /** Giro su una coda di brani; `uno` dice false per fermarsi (analisi interrotta). */
  /** Cosa sta facendo la libreria adesso (per il registro, quando la regia si ferma). */
  attivita(): string {
    const cosa: string[] = []
    if (this.scanning) cosa.push(this.scanning.folder ? 'rilettura di una cartella della libreria' : 'controllo di tutta la libreria')
    if (this.analyzing) cosa.push('analisi dei brani')
    if (this.fingerprinting) cosa.push('impronte audio')
    if (this.liveChecking) cosa.push('ricerca dei live')
    if (this.djRunning) cosa.push('analisi per il Mix DJ')
    return cosa.join(', ')
  }

  /** Fino a quando il lavoro in sottofondo resta in pausa (cambio di brano vicino). */
  private pausaFino = 0

  /**
   * Mette in pausa il lavoro in sottofondo per `ms` millisecondi (il brano a metà finisce): attorno ai cambi di brano
   * disco e processori servono alla messa in onda.
   */
  pausaFondo(ms: number): void {
    this.pausaFino = Math.max(this.pausaFino, Date.now() + ms)
  }

  private async attendiPausa(): Promise<void> {
    while (!this.stopRequested && !this.chiuso && Date.now() < this.pausaFino) {
      await new Promise((r) => setTimeout(r, Math.min(1000, this.pausaFino - Date.now())))
    }
  }

  private async ciclo(pending: (limit: number) => Track[], uno: (t: Track) => Promise<boolean>): Promise<void> {
    let lastEmit = 0
    for (;;) {
      const batch = pending(20)
      if (!batch.length || this.stopRequested) break
      for (const t of batch) {
        // i brani appena copiati (corsia veloce) non aspettano: servono in onda tra poco
        if (!this.urgentRunning) await this.attendiPausa()
        if (this.stopRequested) return
        if (!(await uno(t))) return
        if (Date.now() - lastEmit > 1000) {
          lastEmit = Date.now()
          this.emit()
        }
      }
    }
  }

  private async analizzaUno(t: Track, signal: AbortSignal): Promise<boolean> {
    if (!this.ffmpegPath) return false
    try {
      // tempo massimo: 60 s o tre volte la durata del brano
      const timeout = Math.max(ANALYSIS_TIMEOUT_MS, 3 * t.duration * 1000)
      // per la musica si tolgono anche parlato, applausi e tracce fantasma all'inizio e alla fine
      const r = await analyzeFile(this.ffmpegPath, t.path, signal, timeout, t.kind === 'music')
      this.db.saveAnalysis(t.id, r)
    } catch {
      // analisi interrotta da stop(): il brano resta da analizzare
      if (signal.aborted) return false
      if (!(t.duration > 0)) {
        // né i tag né ffmpeg sanno quanto dura: non è un brano da mandare in onda.
        // Viene disabilitato come un file sparito, una nuova scansione lo riprova.
        this.db.markMissing(t.id)
        return true
      }
      // brano già analizzato con il calcolo vecchio e ora illeggibile: restano i punti che aveva
      if (t.cueOut > t.cueIn) {
        this.db.saveAnalysis(t.id, { duration: t.duration, loudness: t.loudness, cueIn: t.cueIn, cueOut: t.cueOut, mixPoint: t.mixPoint })
        return true
      }
      // file illeggibile: lo segniamo come analizzato con i dati del tag, per non riprovarlo all'infinito
      this.db.saveAnalysis(t.id, {
        duration: t.duration,
        loudness: null,
        cueIn: 0,
        cueOut: t.duration,
        mixPoint: t.duration
      })
    }
    return true
  }

  private async improntaUno(t: Track): Promise<boolean> {
    if (!this.ffmpegPath) return false
    try {
      this.db.saveFingerprint(t.id, await fingerprintFile(this.ffmpegPath, t.path))
    } catch {
      // file illeggibile: niente impronta finché il file non cambia
      this.db.saveFingerprint(t.id, null)
    }
    return true
  }

  private async liveUno(t: Track, signal: AbortSignal): Promise<boolean> {
    if (!this.ffmpegPath) return false
    try {
      this.db.saveLive(t.id, await secondiApplausi(this.ffmpegPath, t.path, signal, t.duration))
    } catch {
      if (signal.aborted) return false
      // file illeggibile: non si riprova finché il file non cambia
      this.db.saveLive(t.id, null)
    }
    return true
  }

  private djCrashes = 0

  private async djUno(t: Track, signal: AbortSignal): Promise<boolean> {
    if (!this.ffmpegPath || !this.dj) return false
    try {
      const pcm = await decodeMono(this.ffmpegPath, t.path, signal)
      this.db.saveDj(t.id, await this.dj.analyze(pcm, t.cueIn, t.cueOut))
      this.djCrashes = 0
    } catch (err) {
      if (signal.aborted) return false
      if (err instanceof DjWorkerError) {
        // il thread di analisi non parte: il brano resta da analizzare (non è "senza ritmo")
        if (++this.djCrashes >= 3) {
          this.log(`analisi per il Mix DJ ferma: il thread di analisi non parte (${err.message})`)
          this.stopRequested = true
          return false
        }
        return true
      }
      // file illeggibile o analisi fallita: niente Mix DJ per questo brano finché il file non cambia
      this.db.saveDj(t.id, null)
    }
    return true
  }

  /** Il lavoro di fondo non parte mentre si preparano i brani appena arrivati o quando la regia si chiude. */
  private fermo(): boolean {
    return this.urgentRunning || this.chiuso || !this.ffmpegPath
  }

  /** Analizza tutti i brani non ancora analizzati. */
  async analyzeAll(): Promise<void> {
    if (this.analyzing || this.fermo()) return
    this.analyzing = true
    this.stopRequested = false
    const abort = (this.abort = new AbortController())
    this.emit()
    try {
      await this.ciclo((k) => this.db.pendingAnalysis(k), (t) => this.analizzaUno(t, abort.signal))
    } finally {
      if (this.abort === abort) this.abort = null
      this.analyzing = false
      this.emit()
    }
    await this.fingerprintAll()
  }

  /**
   * Impronte audio della musica (per riconoscere i brani nelle dirette esterne), dopo l'analisi.
   * Circa mezzo secondo a brano, un brano alla volta.
   */
  async fingerprintAll(): Promise<void> {
    if (this.fingerprinting || this.analyzing || this.fermo()) return
    this.fingerprinting = true
    this.stopRequested = false
    this.emit()
    try {
      await this.ciclo((k) => this.db.pendingFingerprint(k), (t) => this.improntaUno(t))
    } finally {
      this.fingerprinting = false
      this.emit()
    }
    await this.liveAll()
  }

  /**
   * Live riconosciuti dal suono (applausi all'inizio o alla fine), dopo le impronte.
   * Legge solo i primi e gli ultimi secondi di ogni brano, uno alla volta.
   */
  async liveAll(): Promise<void> {
    if (this.liveChecking || this.fingerprinting || this.analyzing || this.fermo()) return
    this.liveChecking = true
    this.stopRequested = false
    const abort = (this.abort = new AbortController())
    this.emit()
    try {
      await this.ciclo((k) => this.db.pendingLive(k), (t) => this.liveUno(t, abort.signal))
    } finally {
      if (this.abort === abort) this.abort = null
      this.liveChecking = false
      this.emit()
    }
    await this.djAll()
  }

  private djStatus(): { djDone: number; djTotal: number; djAnalyzing: boolean } {
    const s = this.db.djStats()
    return { djDone: s.done, djTotal: s.total, djAnalyzing: this.djRunning }
  }

  /**
   * Analisi "da DJ" della musica (BPM, battiti, tonalità, energia, intro/outro), dopo i live.
   * Qualche secondo a brano, un brano alla volta, in un thread separato.
   */
  async djAll(): Promise<void> {
    if (!this.dj || this.djRunning || this.liveChecking || this.analyzing || this.fingerprinting || this.fermo()) return
    this.djRunning = true
    this.stopRequested = false
    this.djCrashes = 0
    const abort = (this.abort = new AbortController())
    this.emit()
    try {
      await this.ciclo((k) => this.db.pendingDj(k), (t) => this.djUno(t, abort.signal))
    } finally {
      if (this.abort === abort) this.abort = null
      this.djRunning = false
      this.dj.close()
      this.emit()
    }
  }

  /** Ferma il lavoro in corso (il brano a metà resta da fare). */
  private interrompi(): void {
    this.stopRequested = true
    this.abort?.abort()
  }

  /** La regia si chiude: si ferma tutto e non riparte più niente. */
  stop(): void {
    this.chiuso = true
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.controlli?.stop()
    this.interrompi()
  }
}
