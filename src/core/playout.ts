import { DEFAULT_MAX_STRETCH, describePlan, isBreak, isShowy, planTransition, type DjLevel, type MixDecision, type MixPlan, type MixStyle } from './djMix'
import { dueEvents, isPunctual, nextOccurrences } from './events'
import { BREAK_NEXT, changePoint, changeSeconds, endPoint as trackEnd, MIN_MUSIC_OVERLAP_SECONDS } from './rotation'

export { MIN_MUSIC_OVERLAP_SECONDS }
import { gainForTrack, type QueueItem, type ScheduledEvent, type Track } from './types'

/** Un lettore audio che suona un singolo brano. */
export interface Player {
  /** Avvia la riproduzione dal punto di inizio (cueIn). Rifiuta se il file non si può leggere. */
  start(): Promise<void>
  /** Posizione corrente nel file, in secondi. */
  position(): number
  /** Sfuma a zero in `seconds` e poi si ferma. */
  fadeOut(seconds: number): void
  stop(): void
  onEnded(cb: () => void): void
}

export interface AudioBackend {
  createPlayer(track: Track, gainDb: number): Player
  /**
   * Mix DJ (facoltativo): avvia `to` agganciato al battito di `from` secondo il piano e prepara l'uscita di `from`
   * (bassi, loop, sfumatura): `from` finisce da solo alla fine del mix. Rifiuta se non si può (si torna al cambio normale).
   */
  startMix?(from: Player, to: Player, plan: MixPlan): Promise<void>
}

/**
 * Secondi di anticipo con cui si prepara il Mix DJ: c'è da misurare dove si trova davvero il brano che esce
 * (un paio di secondi) e poi far partire quello che entra dall'inizio del file, senza volume.
 */
export const DJ_LEAD_SECONDS = 8

/**
 * Secondi dopo il punto del Mix DJ oltre i quali, se il brano che entra non è ancora agganciato, si rinuncia al mix
 * e si fa subito il cambio normale (mai oltre 1,5 secondi prima della fine del brano che esce).
 */
export const DJ_LATE_SECONDS = 2

/**
 * Tempo massimo perché un brano parta davvero (secondi, in più dell'anticipo del Mix DJ). Oltre si lascia perdere e si
 * passa al successivo: un file, la scheda audio o il disco che non rispondono non devono bloccare la regia.
 */
export const START_LIMIT_SECONDS = 30
/** Tempo massimo per le richieste al resto della regia (riempimento coda, eventi). */
export const HOST_LIMIT_SECONDS = 20
/**
 * Preparazione di un evento: più lunga, perché notiziario e voce hanno già i loro limiti (vedi eventActions.ts) e
 * scaduti quelli il resto dell'evento va in onda. Intanto la musica continua.
 */
export const EVENT_LIMIT_SECONDS = 75
/** Tempo massimo per scrivere nel registro di trasmissione (inizio e fine brano). */
export const LOG_LIMIT_SECONDS = 5

/** Errore di tempo scaduto: qualcosa non ha risposto. */
export class TimeoutError extends Error {}

/** Aspetta `p` al massimo `ms` millisecondi; poi rifiuta con TimeoutError (e `p` viene lasciata andare). */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(`${what}: nessuna risposta dopo ${Math.round(ms / 1000)} secondi`)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/** Anticipo del Mix DJ per questo piano: in più il tratto di B prima del punto da cui entra (al massimo 20 s). */
export function djLeadSeconds(plan: MixPlan): number {
  return DJ_LEAD_SECONDS + Math.min(60, Math.max(0, plan.bStart - plan.bIn) / Math.max(0.5, plan.rate))
}

/** Servizi esterni al motore: database, rotazione, registro. */
export interface PlayoutHost {
  /**
   * Restituisce `count` brani da accodare in automatico, dati i brani già in coda e il loro orario stimato di
   * partenza; `from` = quando partirà il primo brano da scegliere (fine della coda).
   */
  fillQueue(upcoming: { track: Track; at: Date }[], count: number, endBy?: Date, from?: Date): Promise<Track[]>
  logStart(track: Track, at: Date): Promise<number>
  logEnd(logId: number, at: Date, playedSeconds: number): Promise<void>
  /**
   * Trasforma le azioni di un evento in passi per il motore. Le azioni che non
   * riguardano la coda (regole di rotazione, comandi esterni) le esegue l'host.
   */
  expandEvent(event: ScheduledEvent): Promise<EngineStep[]>
  /** Problemi da scrivere nel registro della regia (facoltativo). */
  warn?(text: string): void
  /**
   * Prepara il file del prossimo brano poco prima che serva (facoltativo): lo legge dal disco, così una cartella
   * sincronizzata (Synology Drive, OneDrive) o un disco lento hanno il tempo di renderlo disponibile.
   */
  prepare?(track: Track): void
}

/** Secondi prima del cambio in cui si prepara il file del prossimo brano. */
export const PREPARE_AHEAD_SECONDS = 60
/** Annuncio a orario: entra in anticipo (alla fine del brano in onda) se il brano finisce entro questi secondi dall'ora. */
export const PUNCTUAL_EARLY_SECONDS = 60
/**
 * Annuncio a orario: si prepara (voce sintetica) quando mancano questi secondi al cambio dopo cui andrà in onda,
 * così è pronto in tempo anche se la voce ci mette un po' (Google su 4G).
 */
export const PUNCTUAL_PREPARE_SECONDS = 90
/** Da quanti secondi prima dell'annuncio a orario la regia controlla che la coda arrivi all'ora con un cambio. */
export const REFIT_WINDOW_SECONDS = 15 * 60
/** Il cambio con cui entra l'annuncio può cadere fino a questi secondi dall'ora. */
export const REFIT_TOLERANCE_SECONDS = 20
/** La rotazione sceglie i brani per arrivare all'ora dell'annuncio quando mancano meno di questi secondi. */
export const PUNCTUAL_FILL_HORIZON_SECONDS = 45 * 60

/** Passo eseguito dal motore per conto di un evento. */
export type EngineStep =
  | { kind: 'tracks'; tracks: Track[]; placement: 'front' | 'append' | 'replace' }
  | { kind: 'mode'; mode: PlayoutMode }
  | { kind: 'clear' }
  | { kind: 'stop' }
  | { kind: 'error'; message: string }

export type PlayoutMode = 'auto' | 'manual'

export interface PlayoutOptions {
  crossfadeSeconds: number
  targetLoudness: number
  autoQueueLength: number
  /** Mix DJ acceso per tutti i cambi automatici (impostato dagli eventi). */
  djMix?: boolean
  /** Variazione massima di velocità nel Mix DJ (0.06 = ±6%). */
  djMaxStretch?: number
  /** Passaggi permessi nel Mix DJ (assente = tutti). */
  djStyles?: MixStyle[]
  /** Livello del Mix DJ, da conservativo a remix (assente = "dj"). */
  djLevel?: DjLevel
}

/** Stato del Mix DJ per l'interfaccia. */
export interface DjState {
  /** Acceso per tutti i cambi automatici. */
  always: boolean
  /** Acceso per il prossimo cambio soltanto. */
  once: boolean
  /** Passaggio scelto dalla regia per il prossimo cambio (null = lo sceglie la regia da sola). */
  style: MixStyle | null
  /** Il prossimo cambio: Mix DJ possibile o motivo per cui sarà una dissolvenza. null = niente in coda. */
  next: { ok: boolean; text: string } | null
  /** Un Mix DJ è in corso. */
  mixing: boolean
}

export interface OnAirInfo {
  uid: string
  track: Track
  origin: QueueItem['origin']
  position: number
  /** Secondi alla fine dell'audio. */
  remaining: number
  /** Secondi al punto di mix (quando partirà il successivo). */
  toMix: number
  fading: boolean
}

export interface PlayoutSnapshot {
  mode: PlayoutMode
  /** Brani in onda: l'ultimo è quello principale, gli altri stanno sfumando. */
  onAir: OnAirInfo[]
  queue: (QueueItem & { eta: string })[]
  carts: { uid: string; track: Track; position: number; remaining: number }[]
  lastError: string | null
  dj: DjState
}

interface Slot {
  item: QueueItem
  player: Player
  logId: number | null
  startedAt: Date
  mixTriggered: boolean
  fading: boolean
  ended: boolean
  /** Sta uscendo con un Mix DJ: finisce da solo. */
  mixingOut?: boolean
  /** Il Mix DJ non è riuscito: per questo brano vale il cambio normale. */
  noDj?: boolean
  /** Quando è finito (per il registro, se la fine arriva prima che l'inizio sia scritto). */
  endedAt?: Date
  /** Quando finisce la sfumatura in corso (ms, orologio del motore). */
  fadeUntil?: number
}

/** Mix DJ in preparazione (il brano che entra aspetta l'aggancio al battito): si può annullare con "Avanti". */
interface DjStarting {
  /** Annulla la preparazione: il brano torna in testa alla coda per il cambio normale. */
  abort(): void
  /** Si risolve quando la preparazione è finita (riuscita, non riuscita o annullata). */
  done: Promise<void>
}

/** Identifica un jingle della cartwall (i brani della libreria per id, gli altri per file). */
function cartKey(t: Track): string {
  return t.id > 0 ? `id:${t.id}` : `file:${t.path}`
}

let uidCounter = 0
export function newUid(): string {
  uidCounter++
  return `${Date.now().toString(36)}-${uidCounter.toString(36)}`
}

/**
 * Motore di messa in onda. Non dipende da Electron né dal browser: l'audio passa
 * dall'AudioBackend, il tempo dall'orologio, così si può testare con un tempo finto.
 */
export class PlayoutEngine {
  private mode: PlayoutMode = 'manual'
  private queue: QueueItem[] = []
  private slots: Slot[] = []
  private carts: Slot[] = []
  private events: ScheduledEvent[] = []
  private lastEventCheck: Date
  /** Occorrenze già eseguite (id evento @ orario), per non ripeterle se l'orologio torna indietro. */
  private firedEvents = new Map<string, number>()
  private starting = false
  /** Il cambio di brano in corso (null = nessuno): gli eventi lo aspettano prima di toccare la coda. */
  private startingTask: Promise<void> | null = null
  /** Mix DJ in preparazione (null = nessuno). */
  private djStarting: DjStarting | null = null
  /**
   * Eventi in preparazione, uno dopo l'altro nell'ordine in cui sono scattati. La preparazione (voce sintetica,
   * notiziario, playlist) non ferma il giro del motore: i cambi brano e il riempimento della coda continuano.
   */
  private eventChain: Promise<void> = Promise.resolve()
  /** Cresce a ogni STOP della regia: gli eventi che si stavano preparando non vanno in onda. */
  private eventsCancelled = 0
  /** Jingle della cartwall che stanno caricando. */
  private cartsStarting = new Set<string>()
  /** Cresce a ogni "Ferma jingle": quelli che stavano caricando non vanno in onda. */
  private cartsGeneration = 0
  private filling = false
  /** Annunci a orario che si stanno preparando (voce sintetica). */
  private punctualPreparing = 0
  /** Chi è fuori (Radio Esterna) va in onda alla fine del brano: il successivo non entra prima. */
  private esternaAttende = false
  /** Cresce a ogni cambio di rotazione: un riempimento partito prima non mette in coda brani della fascia vecchia. */
  private fillGeneration = 0
  /** Prossimi annunci a orario, tutti quelli della stessa ora (undefined = da ricalcolare), e quando sono stati cercati. */
  private punctual: { events: ScheduledEvent[]; at: Date } | null | undefined
  private punctualCheckedAt = 0
  private lastError: string | null = null
  /** Tolleranza degli eventi soft: uid del brano evento da proteggere -> ora limite. */
  private eventDeadlines = new Map<string, Date>()
  /** Vero dopo STOP: nessun brano riparte da solo finché la regia non lo chiede. */
  private stopped = false
  /** Cresce a ogni STOP: un brano che stava caricando quando è stato premuto non va in onda. */
  private generation = 0
  private listeners = new Set<(s: PlayoutSnapshot) => void>()
  /** Mix DJ per il prossimo cambio soltanto (pulsante in regia). */
  private djOnce = false
  /** Passaggio scelto a mano per il prossimo cambio. */
  private djStyle: MixStyle | null = null
  /** Ultimo passaggio fatto e cambi DJ da quello vistoso più recente (per variare). */
  private djLast: MixStyle | null = null
  private djSinceShowy = Infinity
  /** Da chiamare quando finisce il brano in onda, senza farne partire altri (aggiornamento della regia). */
  private closing: (() => void) | null = null
  /** closing è già stato chiamato. */
  private closed = false

  constructor(
    private backend: AudioBackend,
    private host: PlayoutHost,
    private options: PlayoutOptions,
    private now: () => Date = () => new Date()
  ) {
    this.lastEventCheck = now()
  }

  // ---------- configurazione ----------

  /** Radio Esterna aspetta la fine del brano (vero) o non più (falso): vedi esternaAttende. */
  setEsternaAttende(on: boolean): void {
    this.esternaAttende = on
  }

  setOptions(o: Partial<PlayoutOptions>): void {
    this.options = { ...this.options, ...o }
  }

  setEvents(events: ScheduledEvent[]): void {
    this.events = events
    this.punctual = undefined
  }

  subscribe(cb: (s: PlayoutSnapshot) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  // ---------- comandi ----------

  setMode(mode: PlayoutMode): void {
    this.mode = mode
    if (mode === 'auto') this.stopped = false
    this.emit()
  }

  getMode(): PlayoutMode {
    return this.mode
  }

  /** Mix DJ per il solo prossimo cambio (si spegne da solo dopo il cambio), con un passaggio scelto o automatico. */
  setDjOnce(on: boolean, style: MixStyle | null = null): void {
    this.djOnce = on
    this.djStyle = on ? style : null
    this.emit()
  }

  /** Avvia il primo brano in coda se non c'è nulla in onda. */
  async play(): Promise<void> {
    this.stopped = false
    // STOP e subito PLAY con un brano ancora in caricamento: si aspetta che quel caricamento sia annullato
    if (this.starting && !(await this.waitStarting())) return
    if (!this.current()) await this.startNext()
  }

  /**
   * Sfuma il brano in onda e passa subito al successivo. Se si stava preparando un Mix DJ (il brano che entra aspetta
   * il battito) la preparazione si annulla: il successivo parte subito con il cambio normale, senza silenzio.
   */
  async next(): Promise<void> {
    this.stopped = false
    if (this.djStarting) await this.abortDjStart()
    // sfuma tutto quello che suona: anche il brano che stava già uscendo (dissolvenza lunga o Mix DJ in corso),
    // altrimenti il successivo entrerebbe sopra a due brani insieme
    for (const s of [...this.slots]) this.fade(s, this.options.crossfadeSeconds)
    if (!this.starting) return this.startNext()
    // un brano sta già caricando (cambio appena partito, o AVANTI premuto due volte): il successivo è lui. Se invece
    // non parte (STOP premuto un attimo prima, file rovinato) si riprova, così il comando non va perso
    if ((await this.waitStarting()) && !this.current()) await this.startNext()
  }

  /** Aspetta il cambio di brano in corso. Falso se intanto è stato premuto STOP: il comando non vale più. */
  private async waitStarting(): Promise<boolean> {
    const gen = this.generation
    while (this.startingTask) await this.startingTask
    return gen === this.generation
  }

  /** Ferma tutto con una breve sfumatura e passa in manuale. Annulla anche gli eventi che si stavano preparando. */
  stop(): void {
    this.eventsCancelled++
    this.halt()
  }

  /** STOP senza annullare gli eventi in preparazione (usato dall'azione "Ferma tutto" di un evento). */
  private halt(): void {
    this.mode = 'manual'
    this.stopped = true
    this.generation++
    this.eventDeadlines.clear()
    for (const s of this.slots) this.fade(s, 1)
    this.emit()
  }

  /**
   * Il brano in onda è l'ultimo: suona fino alla fine, non ne parte un altro e si chiama `then` (una volta sola).
   * La modalità non cambia, così alla riapertura la regia riprende com'era. Chi manda in onda qualcosa a mano
   * (Avanti, "suona adesso") o un evento che taglia il brano sposta la fine a quello nuovo.
   */
  closeAfterCurrent(then: () => void): void {
    this.closing = then
    this.closed = false
  }

  /** Annulla closeAfterCurrent: la messa in onda continua (o riparte) come sempre. */
  cancelClose(): void {
    this.closing = null
  }

  enqueue(track: Track, index?: number, origin: QueueItem['origin'] = 'manual'): QueueItem {
    const item: QueueItem = { uid: newUid(), track, origin }
    const i = index == null ? this.queue.length : Math.max(0, Math.min(index, this.queue.length))
    this.queue.splice(i, 0, item)
    this.emit()
    return item
  }

  remove(uid: string): void {
    this.queue = this.queue.filter((q) => q.uid !== uid)
    this.eventDeadlines.delete(uid)
    this.emit()
  }

  move(uid: string, delta: number): void {
    const i = this.queue.findIndex((q) => q.uid === uid)
    if (i < 0) return
    const j = Math.max(0, Math.min(this.queue.length - 1, i + delta))
    const [item] = this.queue.splice(i, 1)
    this.queue.splice(j, 0, item)
    this.emit()
  }

  /**
   * Doppio clic su un brano in coda (14/12/2026): va in onda adesso. Sale in cima alla coda e parte come con AVANTI
   * (il brano in onda sfuma); se non suona nulla parte come con PLAY. Se un altro brano sta caricando si aspetta
   * che sia partito: il comando non va perso e va in onda quello scelto.
   */
  async playNow(uid: string): Promise<void> {
    if (this.djStarting) await this.abortDjStart()
    if (this.starting && !(await this.waitStarting())) return
    const i = this.queue.findIndex((q) => q.uid === uid)
    if (i < 0) return
    if (i > 0) {
      const [item] = this.queue.splice(i, 1)
      this.queue.unshift(item)
    }
    if (this.current()) await this.next()
    else await this.play()
  }

  clearQueue(): void {
    this.queue = []
    this.eventDeadlines.clear()
    this.emit()
  }

  /**
   * Cambio di rotazione: toglie dalla coda i brani messi dalla rotazione automatica (quelli della fascia vecchia),
   * così la coda si riempie subito con la fascia nuova. Restano i brani messi a mano e quelli degli eventi.
   * Il prossimo brano resta se il cambio è vicino (è già pronto in memoria per il passaggio).
   * Restituisce quanti brani ha tolto.
   */
  clearAutoQueue(): number {
    this.fillGeneration++
    const cur = this.current()
    const keep = cur && this.queue[0]?.origin === 'auto' && this.secondsToChange(cur) <= PREPARE_AHEAD_SECONDS ? this.queue[0].uid : null
    const before = this.queue.length
    this.queue = this.queue.filter((q) => q.origin !== 'auto' || q.uid === keep)
    const removed = before - this.queue.length
    if (removed) this.emit()
    return removed
  }

  /**
   * Suona un jingle dalla cartwall, sopra a quello che è in onda.
   * Se lo stesso jingle sta già suonando (o sta partendo) il clic viene ignorato: niente due copie sovrapposte.
   */
  async playCart(track: Track): Promise<void> {
    const generation = this.cartsGeneration
    const key = `${generation}:${cartKey(track)}`
    if (this.cartsStarting.has(key) || this.carts.some((c) => !c.ended && !c.fading && cartKey(c.item.track) === cartKey(track))) return
    const item: QueueItem = { uid: newUid(), track, origin: 'manual' }
    this.cartsStarting.add(key)
    try {
      const slot = await this.launch(item, this.carts, undefined, 0, () => generation !== this.cartsGeneration)
      if (!slot) this.emit()
    } finally {
      this.cartsStarting.delete(key)
    }
  }

  stopCarts(): void {
    this.cartsGeneration++
    for (const c of this.carts) this.fade(c, 0.5)
    this.emit()
  }

  // ---------- ciclo ----------

  /** Da chiamare spesso (ogni 100-250 ms). */
  async tick(): Promise<void> {
    const now = this.now()

    // 1. eventi a orario
    // Se l'orologio del PC torna indietro un evento già eseguito non deve scattare di nuovo:
    // ogni occorrenza (evento + orario) parte una volta sola.
    const due = dueEvents(this.events, this.lastEventCheck, now)
    this.lastEventCheck = now
    for (const [key, at] of this.firedEvents) if (at < now.getTime() - 10 * 60_000) this.firedEvents.delete(key)
    for (const { event, at } of due) {
      const key = `${event.id}@${at.getTime()}`
      if (this.firedEvents.has(key)) continue
      this.firedEvents.set(key, at.getTime())
      // non si aspetta: l'evento si prepara mentre il giro continua, i suoi brani entrano in coda quando è pronto
      void this.runEvent(event, now)
    }

    // 1a. annuncio a orario: entra al cambio di brano più vicino all'ora (al massimo un minuto prima). Si prepara
    // (voce sintetica) un minuto e mezzo prima di quel cambio, così è in coda in tempo e non scivola dopo il brano seguente.
    const np = this.nextPunctual(now)
    if (np && this.mode === 'auto') {
      const left = (np.at.getTime() - now.getTime()) / 1000
      const keyOf = (e: ScheduledEvent): string => `${e.id}@${np.at.getTime()}`
      const waiting = np.events.filter((e) => !this.firedEvents.has(keyOf(e)))
      const cur = this.current()
      if (cur && left > 0 && waiting.length) {
        // il prossimo è l'annuncio: il brano in onda suona fino alla fine (gli annunci non si mixano)
        const change = this.secondsToChange(cur, BREAK_NEXT)
        // se anche il brano dopo finisce prima dell'ora (o più vicino all'ora), l'annuncio va dopo quello
        const nextEnds = this.queue[0] ? change + changeSeconds(this.queue[0].track, BREAK_NEXT) : Infinity
        // un jingle corto in testa alla coda: l'annuncio va prima di lui (se aspettasse la sua fine non ci sarebbe
        // il tempo di preparare la voce e partirebbe la canzone dopo)
        const shortBreak = !!this.queue[0] && isBreak(this.queue[0].track) && nextEnds - change < PUNCTUAL_PREPARE_SECONDS
        if (change <= PUNCTUAL_PREPARE_SECONDS && left - change <= PUNCTUAL_EARLY_SECONDS && (shortBreak || Math.abs(left - change) < Math.abs(nextEnds - left))) {
          // più annunci alla stessa ora vanno tutti insieme, uno dopo l'altro
          for (const e of waiting) {
            this.firedEvents.set(keyOf(e), np.at.getTime())
            void this.runEvent(e, now)
          }
        }
      }
      // la coda arriva all'ora con un cambio vicino? se no si rifà (una volta per brano in onda)
      if (cur && left > 0 && left <= REFIT_WINDOW_SECONDS && np.events.some((e) => !this.firedEvents.has(keyOf(e)))) this.refitForPunctual(cur, np.at)
    }

    // 1b. tolleranza scaduta: l'evento in testa alla coda non aspetta oltre (se un altro brano sta partendo proprio
    // adesso si aspetta che sia partito, altrimenti l'evento resterebbe dietro a tutto quel brano)
    const head = this.queue[0]
    const deadline = head ? this.eventDeadlines.get(head.uid) : undefined
    if (head && deadline && now >= deadline && !this.starting) {
      this.eventDeadlines.delete(head.uid)
      if (head.origin === 'event' && this.current()) await this.next()
    }

    // 2. passaggio al brano successivo al punto di mix
    const cur = this.current()
    // Un brano di durata sconosciuta (non analizzato) passa al successivo solo quando finisce davvero.
    // Mentre si prepara un annuncio a orario il brano in onda non lascia il posto al successivo (né con il Mix DJ):
    // l'annuncio entra appena pronto, alla fine del brano, invece che dopo la canzone seguente. Lo stesso se chi è
    // fuori aspetta la fine del brano per andare in onda: se poi non entra, a brano finito parte il successivo (punto 3).
    if (cur && !this.closing && !cur.mixTriggered && !cur.fading && this.knownLength(cur.item.track) && !this.punctualPreparing && !this.esternaAttende) {
      const pos = cur.player.position()
      const dj = this.djPlan(cur)
      if (dj?.ok && pos >= dj.plan.aStart - djLeadSeconds(dj.plan)) {
        cur.mixTriggered = true
        await this.startDjMix(cur, dj.plan)
      } else if (!dj?.ok && pos >= this.mixPoint(cur.item.track, this.queue[0]?.track)) {
        // Il cambio si segna come fatto solo quando parte davvero qualcosa: con la coda vuota (riempimento lento o
        // non riuscito) o in manuale si riprova al giro dopo, così se la coda si riempie o si passa in automatico
        // prima della fine il brano dopo entra con la sfumatura invece che a canzone finita, dopo un silenzio.
        if (this.queue.length && (this.mode === 'auto' || this.queue[0].origin === 'event') && !this.starting) {
          cur.mixTriggered = true
          // un cambio senza effetti conta per il prossimo passaggio vistoso del Mix DJ
          if (this.djWanted()) this.djSinceShowy++
          const toBreak = !!this.queue[0] && isBreak(this.queue[0].track)
          await this.startNext()
          // sfumatura incrociata: la canzone che esce sfuma fino alla sua fine mentre entra la successiva
          if (cur.item.track.kind === 'music' && !toBreak && this.current() !== cur) {
            this.fade(cur, Math.max(0.5, this.endPoint(cur.item.track) - cur.player.position()))
          }
        }
      }
    }

    // 2b. il prossimo brano (e quello dopo, se il prossimo non partisse) si prepara un minuto prima
    // (file letto dal disco in memoria: niente attese al cambio)
    const curNow = this.current()
    if (this.host.prepare && this.queue.length && (curNow ? this.secondsToChange(curNow) : 0) <= PREPARE_AHEAD_SECONDS) {
      for (const nextItem of this.queue.slice(0, 2)) {
        if (this.prepared.has(nextItem.uid)) continue
        this.prepared.add(nextItem.uid)
        if (this.prepared.size > 50) this.prepared.delete(this.prepared.values().next().value as string)
        try {
          this.host.prepare(nextItem.track)
        } catch {
          // solo un aiuto: la messa in onda va avanti comunque
        }
      }
    }

    // 2c. ultimo brano prima di chiudere: finito quello, si avvisa e non parte altro
    if (this.closing && !this.closed && !this.starting && !this.slots.length) {
      this.closed = true
      this.closing()
    }

    // 3. in automatico non si resta mai muti
    if (this.mode === 'auto' && !this.closing && !this.current() && !this.starting) await this.startNext()

    // 4. riempimento della coda in automatico
    if (this.mode === 'auto' && this.queue.length < this.options.autoQueueLength && !this.filling) {
      this.filling = true
      const generation = this.fillGeneration
      try {
        const etas = this.etasAndEnd()
        const upcoming = this.queue.map((q, i) => ({ track: q.track, at: etas[i] }))
        const tracks = await withTimeout(
          this.host.fillQueue(upcoming, this.options.autoQueueLength - this.queue.length, this.fillEndBy(now), etas[etas.length - 1]),
          HOST_LIMIT_SECONDS * 1000,
          'scelta dei brani da accodare'
        )
        if (generation === this.fillGeneration) for (const t of tracks) this.queue.push({ uid: newUid(), track: t, origin: 'auto' })
      } catch (err) {
        // coda non riempita: si riprova al prossimo giro, la messa in onda continua con quello che c'è
        this.warn(`riempimento della coda non riuscito: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        this.filling = false
      }
    }

    this.emit()
  }

  snapshot(): PlayoutSnapshot {
    const etas = this.etas()
    const live = this.slots.filter((s) => !s.ended)
    const cur = this.current()
    const djNow = cur && !cur.mixTriggered ? this.djPlan(cur) : null
    return {
      mode: this.mode,
      onAir: live.map((s) => {
        const pos = s.player.position()
        return {
          uid: s.item.uid,
          track: s.item.track,
          origin: s.item.origin,
          position: pos,
          remaining: Math.max(0, this.endPoint(s.item.track) - pos),
          toMix: Math.max(0, (s === cur && djNow?.ok ? djNow.plan.aStart : this.mixPoint(s.item.track, s === cur ? this.queue[0]?.track : undefined)) - pos),
          fading: s.fading || !!s.mixingOut
        }
      }),
      queue: this.queue.map((q, i) => ({ ...q, eta: etas[i].toISOString() })),
      carts: this.carts
        .filter((c) => !c.ended)
        .map((c) => {
          const pos = c.player.position()
          return {
            uid: c.item.uid,
            track: c.item.track,
            position: pos,
            remaining: Math.max(0, this.endPoint(c.item.track) - pos)
          }
        }),
      lastError: this.lastError,
      dj: this.djState()
    }
  }

  /**
   * Esegue subito un evento (usato dagli orari e dal tasto "Prova" nell'interfaccia). Gli eventi si preparano uno
   * alla volta, nell'ordine in cui sono arrivati; la promessa si risolve quando i brani dell'evento sono in coda.
   * Uno STOP della regia premuto mentre l'evento si prepara lo annulla.
   */
  runEvent(event: ScheduledEvent, now: Date = this.now()): Promise<void> {
    const cancelled = this.eventsCancelled
    const run = this.eventChain.then(() => this.applyEvent(event, now, cancelled))
    // un evento non riuscito non deve bloccare quelli dopo
    this.eventChain = run.catch(() => undefined)
    if (isPunctual(event)) {
      this.punctualPreparing++
      const done = (): void => {
        this.punctualPreparing--
      }
      run.then(done, done)
    }
    return run
  }

  private async applyEvent(event: ScheduledEvent, now: Date, cancelled: number): Promise<void> {
    if (cancelled !== this.eventsCancelled) return
    let steps: EngineStep[]
    try {
      steps = await withTimeout(this.host.expandEvent(event), EVENT_LIMIT_SECONDS * 1000, 'preparazione dell\'evento')
    } catch (err) {
      if (cancelled !== this.eventsCancelled) return
      this.lastError = `Evento "${event.label || event.time}": ${err instanceof Error ? err.message : String(err)}`
      this.emit()
      return
    }
    // STOP premuto mentre l'evento si preparava: non va in onda
    if (cancelled !== this.eventsCancelled) return
    // un evento "hard" non aspetta il Mix DJ in preparazione: lo annulla e va in onda subito
    if (event.mode === 'hard' && this.djStarting) await this.abortDjStart()
    // un cambio di brano in corso finisce prima che l'evento tocchi la coda (i suoi brani vanno davanti agli altri)
    while (this.startingTask) await this.startingTask
    if (cancelled !== this.eventsCancelled) return
    this.stopped = false
    let insertAt = 0
    while (insertAt < this.queue.length && this.queue[insertAt].origin === 'event') insertAt++
    let queuedFront = false
    let stopped = false
    let protect: string | null = null
    for (const step of steps) {
      switch (step.kind) {
        case 'error':
          this.lastError = `Evento "${event.label || event.time}": ${step.message}`
          break
        case 'mode':
          this.mode = step.mode
          break
        case 'clear':
          this.queue = []
          this.eventDeadlines.clear()
          protect = null
          insertAt = 0
          break
        case 'stop':
          this.halt()
          stopped = true
          break
        case 'tracks': {
          const items = step.tracks.map(
            (track): QueueItem => ({ uid: newUid(), track, origin: 'event', eventLabel: event.label || undefined })
          )
          if (!items.length) break
          if (step.placement === 'append') {
            for (const it of items) this.queue.push({ ...it, origin: 'manual' })
          } else {
            if (step.placement === 'replace') {
              this.queue = []
              this.eventDeadlines.clear()
              protect = null
              insertAt = 0
            }
            protect ??= items[0].uid
            this.queue.splice(insertAt, 0, ...items)
            insertAt += items.length
            queuedFront = true
          }
          break
        }
      }
    }
    if (queuedFront && !stopped) {
      const cur = this.current()
      if (!cur) {
        // gli eventi partono anche se la regia è ferma
        await this.startNext()
      } else if (event.mode === 'hard') {
        await this.next()
      } else if (event.toleranceSeconds > 0 && protect) {
        this.eventDeadlines.set(protect, new Date(now.getTime() + event.toleranceSeconds * 1000))
      }
    }
    // Un "Ferma tutto" dell'evento seguito da brani dell'evento: i brani partono
    // alla fine della sfumatura, come previsto dall'evento.
    if (stopped && queuedFront) this.stopped = false
    this.emit()
  }

  // ---------- interni ----------

  private current(): Slot | undefined {
    for (let i = this.slots.length - 1; i >= 0; i--) {
      const s = this.slots[i]
      if (!s.ended && !s.fading && !s.mixingOut) return s
    }
    return undefined
  }

  /** Il prossimo cambio sarà un Mix DJ? Solo dove il cambio avviene da solo, o se l'ha chiesto la regia. */
  private djWanted(): boolean {
    const next = this.queue[0]
    if (!next || !this.backend.startMix) return false
    if (this.djOnce) return true
    return !!this.options.djMix && (this.mode === 'auto' || next.origin === 'event')
  }

  /** Piano del Mix DJ dal brano in onda al primo in coda; null se il Mix DJ non è richiesto. */
  private djPlan(cur: Slot): MixDecision | null {
    if (cur.noDj || !this.djWanted()) return null
    const d = planTransition(cur.item.track, this.queue[0].track, {
      maxStretch: this.options.djMaxStretch ?? DEFAULT_MAX_STRETCH,
      allowed: this.options.djStyles,
      force: this.djOnce ? this.djStyle : null,
      sinceShowy: this.djSinceShowy,
      last: this.djLast,
      level: this.options.djLevel
    })
    // il punto del mix è già passato (Mix DJ chiesto all'ultimo momento): cambio normale
    if (d.ok && cur.player.position() > d.plan.aStart - 0.5) return { ok: false, reason: 'chiesto troppo tardi per questo brano' }
    return d
  }

  private djState(): DjState {
    const cur = this.current()
    let next: DjState['next'] = null
    if (this.queue[0] && (this.djOnce || this.options.djMix)) {
      const d = cur && !cur.mixTriggered ? this.djPlan(cur) : null
      if (d?.ok) next = { ok: true, text: describePlan(d.plan) }
      else if (d) next = { ok: false, text: `Dissolvenza normale: ${d.reason}` }
      else if (cur && !this.djWanted()) next = { ok: false, text: 'In manuale il Mix DJ vale solo con "Mixa il prossimo"' }
    }
    return {
      always: !!this.options.djMix,
      once: this.djOnce,
      style: this.djOnce ? this.djStyle : null,
      next,
      mixing: this.slots.some((s) => s.mixingOut && !s.ended)
    }
  }

  /** Segna un cambio di brano in corso mentre `fn` lavora (gli eventi lo aspettano). */
  private async busy(fn: () => Promise<void>): Promise<void> {
    this.starting = true
    let done!: () => void
    this.startingTask = new Promise<void>((r) => (done = r))
    try {
      await fn()
    } finally {
      this.starting = false
      this.startingTask = null
      done()
      this.emit()
    }
  }

  /** Annulla il Mix DJ in preparazione (se c'è) e aspetta che il brano sia tornato in testa alla coda. */
  private async abortDjStart(): Promise<void> {
    const dj = this.djStarting
    if (!dj) return
    dj.abort()
    await dj.done
  }

  /** Avvia il Mix DJ; se non riesce (o viene annullato con "Avanti") il brano torna in testa alla coda e vale il cambio normale. */
  private async startDjMix(cur: Slot, plan: MixPlan): Promise<void> {
    if (this.starting || !this.backend.startMix) return
    let aborted = false
    let rejectAbort!: (e: Error) => void
    const abortPromise = new Promise<never>((_, reject) => (rejectAbort = reject))
    abortPromise.catch(() => undefined)
    let settled!: () => void
    const token: DjStarting = {
      abort: () => {
        if (aborted) return
        aborted = true
        rejectAbort(new Error('Mix DJ annullato'))
      },
      done: new Promise<void>((r) => (settled = r))
    }
    this.djStarting = token
    // Guardia: se poco dopo il punto del mix il brano che entra non è ancora agganciato (disco lento, PC occupato)
    // si rinuncia subito al Mix DJ e si fa il cambio normale finché il brano che esce suona ancora. Prima si
    // aspettava fino a 20-38 secondi e, se intanto il brano finiva, in onda restava il silenzio.
    const limite = Math.max(plan.aStart + 0.3, Math.min(plan.aStart + DJ_LATE_SECONDS, this.endPoint(cur.item.track) - 1.5))
    let tardi = false
    const guardia = setInterval(() => {
      let pos: number
      try {
        pos = cur.player.position()
      } catch {
        return
      }
      if (aborted || (!cur.ended && pos < limite)) return
      tardi = true
      token.abort()
    }, 250)
    try {
      await this.busy(async () => {
        const gen = this.generation
        const item = this.queue.shift()!
        this.eventDeadlines.delete(item.uid)
        let mixStart: Promise<void> | null = null
        const slot = await this.launch(
          item,
          this.slots,
          (p) => {
            mixStart = this.backend.startMix!(cur.player, p, plan)
            return Promise.race([mixStart, abortPromise])
          },
          djLeadSeconds(plan),
          () => aborted
        )
        if (slot) {
          cur.mixingOut = true
          this.djOnce = false
          this.djStyle = null
          this.djLast = plan.style
          this.djSinceShowy = isShowy(plan.style) ? 0 : this.djSinceShowy + 1
        } else if (aborted) {
          // annullato con "Avanti" (o dalla guardia): il brano parte subito con il cambio normale
          if (tardi) this.warn(`Mix DJ non pronto in tempo per "${item.track.artist} - ${item.track.title}": cambio normale`)
          this.queue.unshift(item)
          cur.noDj = true
          // se il brano che esce non viene sfumato subito (evento "hard" senza brani davanti) il cambio normale
          // al punto di mix deve restare possibile
          cur.mixTriggered = false
          // la regia audio, rinunciando al mix, rimette normale il brano che esce: la sua sfumatura va ripresa
          const pending = mixStart as Promise<void> | null
          if (pending) {
            const refade = (): void => {
              if (cur.ended || !cur.fading) return
              const left = cur.fadeUntil != null ? (cur.fadeUntil - this.now().getTime()) / 1000 : this.options.crossfadeSeconds
              try {
                cur.player.fadeOut(Math.max(0.3, left))
              } catch {
                // già fermo
              }
            }
            pending.then(refade, refade)
          }
        } else if (gen === this.generation) {
          this.queue.unshift(item)
          cur.noDj = true
          cur.mixTriggered = false
          if (this.lastError) this.lastError = `Mix DJ non riuscito, cambio normale (${this.lastError})`
        } else {
          this.queue.unshift(item)
        }
      })
    } finally {
      clearInterval(guardia)
      if (this.djStarting === token) this.djStarting = null
      settled()
    }
  }

  /**
   * Dove parte il brano successivo. Le canzoni si sovrappongono sempre almeno MIN_MUSIC_OVERLAP_SECONDS, anche
   * quelle che finiscono secche (punto di mix = fine) o non ancora analizzate: niente "una in coda all'altra".
   * Jingle e spot invece non si sovrappongono mai: entrano a brano finito e il brano dopo aspetta la loro fine.
   */
  private mixPoint(t: Track, next?: Track): number {
    return changePoint(t, next)
  }

  /** Falso per i brani di cui non si conosce la fine (durata 0, non ancora analizzati). */
  private knownLength(t: Track): boolean {
    return this.endPoint(t) > t.cueIn
  }

  private endPoint(t: Track): number {
    return trackEnd(t)
  }

  /** Orario stimato di partenza di ogni brano in coda. */
  private etas(): Date[] {
    return this.etasAndEnd().slice(0, -1)
  }

  /** Come etas(), con in fondo l'orario stimato di fine dell'ultimo brano in coda. */
  private etasAndEnd(): Date[] {
    const now = this.now().getTime()
    const cur = this.current()
    let t = now
    /** Con il Mix DJ il primo brano in coda entra dal suo primo "uno" (bStart), dopo `bIn` secondi: finisce prima o dopo. */
    let djShift = 0
    if (cur) {
      const dj = cur.mixTriggered ? null : this.djPlan(cur)
      const at = dj?.ok ? dj.plan.aStart : this.mixPoint(cur.item.track, this.queue[0]?.track)
      t += Math.max(0, at - cur.player.position()) * 1000
      if (dj?.ok && this.queue[0]) djShift = (dj.plan.bIn - Math.max(0, dj.plan.bStart - this.queue[0].track.cueIn)) * 1000
    }
    const out = this.queue.map((q, i) => {
      const at = new Date(t)
      // stesse regole dei cambi veri: sovrapposizione minima tra canzoni, jingle e annunci a brano finito
      t += changeSeconds(q.track, this.queue[i + 1]?.track) * 1000 + (i === 0 ? djShift : 0)
      return at
    })
    out.push(new Date(t))
    return out
  }

  /**
   * Quando partirà, più o meno, quello che mette in onda l'evento (stesse regole di runEvent):
   * serve agli annunci con la voce, che dicono l'ora in cui vanno in onda e non quella in cui scatta l'evento.
   */
  eventStartEstimate(event: ScheduledEvent): Date {
    const now = this.now()
    if (!this.current() || event.mode === 'hard' || event.actions.some((a) => a.type === 'stop')) return now
    // i brani dell'evento vanno dopo quelli degli eventi già in coda (o in testa, se l'evento svuota la coda)
    const clears = event.actions.some((a) => a.type === 'clear' || ((a.type === 'playlist' || a.type === 'myPlaylist') && a.placement === 'replace'))
    let insertAt = 0
    if (!clears) while (insertAt < this.queue.length && this.queue[insertAt].origin === 'event') insertAt++
    let at = this.etasAndEnd()[insertAt].getTime()
    if (event.toleranceSeconds > 0) at = Math.min(at, now.getTime() + event.toleranceSeconds * 1000)
    return new Date(Math.max(now.getTime(), at))
  }

  private fade(slot: Slot, seconds: number): void {
    if (slot.ended) return
    const until = this.now().getTime() + seconds * 1000
    // sta già sfumando: si accorcia soltanto (STOP o AVANTI durante una dissolvenza lunga), mai si allunga
    if (slot.fading && slot.fadeUntil != null && until >= slot.fadeUntil) return
    slot.fading = true
    slot.fadeUntil = until
    slot.player.fadeOut(seconds)
  }

  private async startNext(): Promise<void> {
    if (this.starting) return
    await this.busy(async () => {
      // prova fino a 3 brani: se un file è sparito o rovinato passa al successivo
      const gen = this.generation
      for (let attempt = 0; attempt < 3 && this.queue.length; attempt++) {
        const item = this.queue.shift()!
        this.eventDeadlines.delete(item.uid)
        const slot = await this.launch(item, this.slots)
        if (slot) break
        if (gen !== this.generation) {
          // STOP premuto mentre il brano caricava: non va in onda, torna in testa alla coda
          this.queue.unshift(item)
          break
        }
      }
    })
  }

  /** Brani in coda il cui file è già stato preparato. */
  private prepared = new Set<string>()

  /** Prossimi annunci a orario, quelli della stessa ora insieme (ricercati ogni 30 s, o quando quelli trovati sono passati). */
  private nextPunctual(now: Date): { events: ScheduledEvent[]; at: Date } | null {
    const t = now.getTime()
    if (this.punctual === undefined || t - this.punctualCheckedAt > 30_000 || t < this.punctualCheckedAt || (this.punctual && this.punctual.at.getTime() <= t)) {
      const next = nextOccurrences(this.events.filter(isPunctual), now, 20)
      const at = next[0]?.at
      this.punctual = at ? { at, events: next.filter((o) => o.at.getTime() === at.getTime()).map((o) => o.event) } : null
      this.punctualCheckedAt = t
    }
    return this.punctual
  }

  /** Ora a cui la rotazione deve far finire un brano: il prossimo annuncio a orario, se è vicino. */
  private fillEndBy(now: Date): Date | undefined {
    const np = this.nextPunctual(now)
    return np && np.at.getTime() - now.getTime() <= PUNCTUAL_FILL_HORIZON_SECONDS * 1000 ? np.at : undefined
  }

  /** Secondi da adesso al cambio con il prossimo brano (Mix DJ o punto di mix). */
  private secondsToChange(cur: Slot, next?: Pick<Track, 'kind'>): number {
    if (cur.mixTriggered) return 0
    if (next) return Math.max(0, this.mixPoint(cur.item.track, next as Track) - cur.player.position())
    const dj = this.djPlan(cur)
    const at = dj?.ok ? dj.plan.aStart - djLeadSeconds(dj.plan) : this.mixPoint(cur.item.track, this.queue[0]?.track)
    return Math.max(0, at - cur.player.position())
  }

  /** Brano in onda per cui la coda è già stata rifatta per l'annuncio a orario. */
  private refitFor: string | null = null

  /**
   * Annuncio a orario vicino: se secondo gli orari stimati nessun cambio di brano cade vicino all'ora (un brano della
   * coda la scavalca), si tolgono i brani automatici da quello in poi e la rotazione li risceglie della lunghezza
   * giusta. Si fa una volta per brano in onda: a ogni cambio gli orari sono più precisi (Mix DJ, sfumature).
   */
  private refitForPunctual(cur: Slot, at: Date): void {
    if (this.refitFor === cur.item.uid || this.filling) return
    const hour = at.getTime()
    const tol = REFIT_TOLERANCE_SECONDS * 1000
    const times = this.etasAndEnd()
    // orario di fine di ogni elemento se dopo venisse l'annuncio (a brano finito)
    const cutAt = (i: number): number =>
      i < 0
        ? this.now().getTime() + this.secondsToChange(cur, BREAK_NEXT) * 1000
        : times[i + 1].getTime() + (changeSeconds(this.queue[i].track, BREAK_NEXT) - changeSeconds(this.queue[i].track, this.queue[i + 1]?.track)) * 1000
    const early = PUNCTUAL_EARLY_SECONDS * 1000
    // un cambio buono c'è già (o la coda non arriva ancora all'ora: la rotazione sceglierà i brani giusti)
    for (let i = -1; i < this.queue.length; i++) {
      const end = cutAt(i)
      if (end >= hour - early && end <= hour + tol) return
      if (end > hour + tol) {
        if (i < 0) return // è il brano in onda a scavalcare l'ora: senza sfumarlo non si può fare altro
        // il primo brano della coda già pronto in memoria resta se il cambio è vicino
        const keepFirst = i === 0 && this.secondsToChange(cur) <= PREPARE_AHEAD_SECONDS
        const from = keepFirst ? 1 : i
        const drop = this.queue.slice(from).filter((q) => q.origin === 'auto')
        this.refitFor = cur.item.uid
        if (!drop.length) return
        const gone = new Set(drop.map((q) => q.uid))
        this.queue = this.queue.filter((q) => !gone.has(q.uid))
        this.fillGeneration++
        return
      }
    }
  }

  private warn(text: string): void {
    try {
      this.host.warn?.(text)
    } catch {
      // il registro non deve mai fermare la messa in onda
    }
  }

  private async launch(
    item: QueueItem,
    list: Slot[],
    start: (p: Player) => Promise<void> = (p) => p.start(),
    /** Secondi in più concessi (anticipo del Mix DJ: il brano "parte" all'aggancio). */
    leadSeconds = 0,
    /** Vero se la partenza è stata annullata (Mix DJ interrotto con "Avanti"): il brano non va in onda. */
    aborted: () => boolean = () => false
  ): Promise<Slot | null> {
    const player = this.backend.createPlayer(item.track, gainForTrack(item.track, this.options.targetLoudness))
    const slot: Slot = {
      item,
      player,
      logId: null,
      startedAt: this.now(),
      mixTriggered: false,
      fading: false,
      ended: false
    }
    player.onEnded(() => void this.finish(slot, list))
    const gen = this.generation
    const stale = (): boolean => list === this.slots && gen !== this.generation
    try {
      await withTimeout(start(player), (START_LIMIT_SECONDS + leadSeconds) * 1000, 'partenza del brano')
    } catch (err) {
      if (aborted()) {
        // annullato: il lettore si ferma (se partisse dopo non deve sovrapporsi), nessun errore da mostrare
        slot.ended = true
        try {
          player.stop()
        } catch {
          // già fermo
        }
        return null
      }
      if (err instanceof TimeoutError) {
        // il brano non è partito in tempo: lo si ferma (se partisse dopo non deve sovrapporsi) e si va avanti
        slot.ended = true
        try {
          player.stop()
        } catch {
          // già fermo
        }
        this.warn(`"${item.track.artist} - ${item.track.title}" non è partito in tempo (${err.message}): si passa al successivo (${item.track.path})`)
      }
      if (!slot.ended) {
        // avvio non riuscito: il lettore si libera comunque (file aperto, nodi audio), non andrà mai in onda
        slot.ended = true
        try {
          player.stop()
        } catch {
          // già fermo
        }
      }
      if (stale()) return null
      this.lastError = `Impossibile riprodurre "${item.track.artist} - ${item.track.title}": ${
        err instanceof Error ? err.message : String(err)
      }`
      if (!(err instanceof TimeoutError)) this.warn(`${this.lastError} (${item.track.path})`)
      return null
    }
    if (stale() || aborted()) {
      // STOP premuto durante il caricamento (o Mix DJ annullato proprio mentre partiva)
      slot.ended = true
      player.stop()
      return null
    }
    slot.startedAt = this.now()
    list.push(slot)
    this.lastError = null
    try {
      slot.logId = await withTimeout(this.host.logStart(item.track, slot.startedAt), LOG_LIMIT_SECONDS * 1000, 'registro di trasmissione')
    } catch {
      // il registro non deve mai fermare la messa in onda
    }
    // brano corto finito mentre il registro scriveva l'inizio: la fine va scritta adesso
    if (slot.ended && slot.endedAt) void this.logEnd(slot, slot.endedAt)
    return slot
  }

  /** Scrive nel registro la fine del brano (mai bloccante per la messa in onda). */
  private async logEnd(slot: Slot, end: Date): Promise<void> {
    if (slot.logId == null) return
    try {
      await withTimeout(this.host.logEnd(slot.logId, end, (end.getTime() - slot.startedAt.getTime()) / 1000), LOG_LIMIT_SECONDS * 1000, 'registro di trasmissione')
    } catch {
      // ignorato
    }
  }

  private async finish(slot: Slot, list: Slot[]): Promise<void> {
    if (slot.ended) return
    slot.ended = true
    const i = list.indexOf(slot)
    if (i >= 0) list.splice(i, 1)
    const end = this.now()
    slot.endedAt = end
    await this.logEnd(slot, end)
    // In manuale, se un evento è in testa alla coda parte comunque.
    if (
      list === this.slots &&
      !this.stopped &&
      !this.closing &&
      !this.current() &&
      this.mode === 'manual' &&
      this.queue[0]?.origin === 'event'
    ) {
      await this.startNext()
    }
    this.emit()
  }

  private emit(): void {
    if (!this.listeners.size) return
    const s = this.snapshot()
    for (const l of this.listeners) l(s)
  }
}

/**
 * Dopo un riavvio o un blackout: se la regia era in AUTOMATICO riparte in automatico
 * (e quindi riprende a suonare da sola, la radio non resta muta); se era in MANUALE resta in manuale.
 * Da quel momento salva la modalità a ogni cambio (tasto, pannello remoto, evento, STOP).
 * Restituisce la funzione che smette di seguire i cambi.
 */
export function restoreAndPersistMode(
  engine: PlayoutEngine,
  saved: PlayoutMode,
  save: (mode: PlayoutMode) => void
): () => void {
  if (saved === 'auto' && engine.getMode() !== 'auto') engine.setMode('auto')
  let last = saved
  const check = (mode: PlayoutMode): void => {
    if (mode === last) return
    last = mode
    save(mode)
  }
  // cambiata a mano prima che le impostazioni fossero lette
  check(engine.getMode())
  return engine.subscribe((s) => check(s.mode))
}
