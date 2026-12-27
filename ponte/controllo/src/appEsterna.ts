/**
 * App "Radio Esterna" (Mac e Windows) per le dirette da fuori (scelte di cristian, 24/11/2026).
 *
 * App ⇄ (WebSocket in HTTPS, porta 443, utente del pannello) ⇄ controllo ⇄ (Icecast interno, Ogg/Opus) ⇄ Liquidsoap
 *   - l'app manda l'audio del suo mixer (pezzi WebM/Opus del MediaRecorder) come messaggi binari;
 *   - il controllo li passa a ffmpeg, che li rimette in Ogg senza ricodificarli e li manda all'ingresso
 *     interno di Liquidsoap (porta non pubblicata);
 *   - collegata non vuol dire in onda: chi è fuori prova i livelli e va in onda con IN ONDA (dissolvenza come
 *     le altre esterne); FUORI ONDA torna la regia (o la riserva). La regia non deve accettare.
 *   - titolo in onda: "Programma – riga libera" scritto nell'app; un brano riconosciuto lo sostituisce per la
 *     durata del brano, poi torna il titolo del programma.
 *   - IN ONDA si può chiedere anche "alla fine del brano" (23/12/2026): il server aspetta la fine di quello che
 *     suona (vedi fineBrano.ts) e mette in onda l'app da solo; intanto la regia non fa entrare il brano dopo.
 *   - una sola app alla volta. Se la rete cade mentre è in onda l'app si ricollega e resta in onda; se non torna
 *     entro un minuto si passa fuori onda, così alla prossima apertura non si va in onda senza volerlo.
 *   - ascolto: la regia e il pannello sentono l'app anche fuori onda; l'app sente il ritorno dello studio.
 *
 * Dal 26/11/2026 (linea più robusta sul 4G, scelte di cristian) l'app prova prima il WebRTC (UDP, porte 40000-40049):
 * l'audio passa dal ricevitore automatico (ricevitore.ts: buffer che si regola da solo, pezzi persi ricostruiti)
 * e arriva a Liquidsoap in RTP; nella stessa connessione torna il ritorno in cuffia (regia + voci del pannello,
 * senza l'app) con mezzo secondo di ritardo o meno. Se l'UDP non passa l'app resta sull'HTTPS di sopra.
 * La qualità della linea (verde/giallo/rosso) va all'app, al pannello e alla regia.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type { InCorso } from './fineBrano.ts'
import type { OpusCodec } from './opus.ts'
import type { EsternaStatus, LineaStato } from './protocol.ts'
import { LineaArrivi, Ricevitore } from './ricevitore.ts'
import type { SessionFactory } from './voce.ts'

export interface AppPeer {
  send(data: string): void
  close(code?: number, reason?: string): void
}

interface Proc {
  stdin: NodeJS.WritableStream | null
  on(ev: 'exit', cb: (code: number | null) => void): void
  on(ev: 'error', cb: (e: Error) => void): void
  kill(): void
}
type Spawn = (cmd: string, args: string[], opts: { stdio: ('ignore' | 'pipe')[] }) => Proc

/** Messaggi dall'app (testo JSON). L'audio arriva a parte, in binario. */
export type FromApp =
  | { t: 'hello'; versione?: string; inOnda?: boolean; programId?: string | null; testo?: string; micAperto?: boolean; attesa?: boolean }
  | { t: 'onda'; on: boolean }
  /** In onda alla fine del brano (true) o attesa annullata (false). */
  | { t: 'onda-fine'; on: boolean }
  | { t: 'meta'; programId?: string | null; testo?: string }
  /** Player dell'app (19/12/2026): brano partito (titolo vuoto = musica fermata). */
  | { t: 'brano'; artista?: string; titolo?: string; durata?: number }
  /** Collegamento WebRTC: offerta dell'app (la risposta arriva con rtc-risposta). */
  | { t: 'rtc-offerta'; sdp: string }
  /** L'app chiude il WebRTC (non passa: torna all'HTTPS). */
  | { t: 'rtc-chiudi' }
  /** Microfoni del mixer dell'app: almeno uno aperto (volume sopra il minimo e non muto). */
  | { t: 'mic'; aperto: boolean }

/** Messaggi verso l'app. */
export type ToApp =
  | { t: 'benvenuto'; user: string; ritorno: string; stazione: string }
  | { t: 'stato'; stato: EsternaStatus; regia: boolean }
  /**
   * Cosa suona la radio e tra quanti secondi l'app entrerebbe "alla fine del brano"; null = non si può chiedere.
   * I server vecchi non lo mandano: l'app propone solo IN ONDA subito.
   */
  | { t: 'in-corso'; brano: { titolo: string; tra: number } | null }
  | { t: 'errore'; messaggio: string }
  | { t: 'rtc-risposta'; sdp: string }
  | { t: 'rtc-errore'; messaggio: string }
  /** Il server ha tolto l'app dall'onda (silenzio): l'app smette di voler essere in onda e mostra il motivo. */
  | { t: 'fuori-onda'; messaggio: string }

export interface AppEsternaDeps {
  /** POST all'HTTP interno di Liquidsoap; true se ha risposto ok. */
  lq: (path: string, body: unknown) => Promise<boolean>
  /** Indirizzo dell'ingresso interno, es. icecast://source:password@liquidsoap:9011/app (null = spento). */
  icecastUrl: string | null
  /** Titolo del programma dall'id (null se non esiste). */
  programTitle: (id: string) => string | null
  stationName: string
  /** L'esterna dell'app è davvero in onda (in onda + audio che arriva) o non più. */
  onAir: (on: boolean, user: string, titolo: string) => void
  /** Nuovo titolo in onda (per /api/nowplaying). */
  onTitle?: (titolo: string) => void
  /** Stato cambiato (pannelli e regia). */
  onChange?: (s: EsternaStatus) => void
  /** La regia dello studio è collegata (per l'app). */
  studioConnected?: () => boolean
  ffmpeg?: string
  spawn?: Spawn
  log?: (s: string) => void
  /** Attesa prima di passare fuori onda quando l'app sparisce mentre è in onda (ms). */
  offDelayMs?: number
  now?: () => number
  /** WebRTC per l'app (assente = solo HTTPS, come prima del 26/11/2026). */
  rtc?: {
    factory: SessionFactory
    codec: OpusCodec | null
    /** Pacchetto RTP pulito verso Liquidsoap. */
    sendAudio(pkt: Buffer): void
    /** false nei test: niente orologio del ricevitore. */
    timer?: boolean
  }
  /** Audio dell'app che arriva al server (HTTPS o WebRTC), per le statistiche del collegamento. */
  onAudio?: (on: boolean) => void
  /** Brano del player dell'app partito, in onda (titolo per /api/nowplaying). */
  onBranoInizio?: (b: { artist: string; title: string; duration: number }) => void
  /**
   * Brano del player dell'app suonato davvero (almeno BRANO_MIN_S secondi, non un jingle): va nel registro
   * dei brani e da lì nel report SIAE.
   */
  onBranoSuonato?: (b: { artist: string; title: string; duration: number; at: string }) => void
  /** Cosa si sente adesso alla radio: null = niente, undefined = non si sa (vedi fineBrano.ts). */
  inCorso?: () => InCorso | null | undefined
  /** Avviso a chi gestisce la radio (bot Telegram/email). */
  avvisa?: (testo: string) => void
}

/** Un brano del player va nel registro solo dopo questi secondi (premuto per sbaglio e fermato non conta). */
export const BRANO_MIN_S = 30
/** Sotto questa durata è un jingle o una sigla: niente registro SIAE (solo musica, scelta del 15/11/2026). */
export const BRANO_JINGLE_S = 60

/**
 * App IN ONDA in silenzio (scelta 2 di cristian, 19/12/2026). Liquidsoap avvisa dopo SILENZIO_LQ_S secondi senza audio
 * dall'app (app_silenzio) e quando torna (app_voce).
 *   - microfoni aperti nell'app: dopo SILENZIO_MIC_APERTO_MS fuori onda (torna la regia o la riserva) e l'app scrive
 *     "Sei fuori onda: non arriva la tua voce";
 *   - microfoni chiusi: subito l'avviso a chi gestisce la radio, dopo SILENZIO_MIC_CHIUSO_MS fuori onda.
 */
export const SILENZIO_LQ_S = 10
export const SILENZIO_MIC_APERTO_MS = 30_000
export const SILENZIO_MIC_CHIUSO_MS = 90_000

/** L'app entra con una dissolvenza di 1 secondo (ponte.liq): si comincia sull'ultimo secondo del brano. */
export const DISSOLVENZA_MS = 1000
/** "Alla fine del brano" si propone solo se manca al massimo questo (non per una replica di un'ora). */
export const ATTESA_MAX_MS = 15 * 60_000
/** Linea caduta proprio a fine brano: se torna entro questo tempo si entra lo stesso, se no a fine del prossimo. */
export const ATTESA_LINEA_MS = 5000

/** Byte al massimo in attesa verso ffmpeg: oltre si scartano (ffmpeg bloccato). */
const MAX_PENDING_BYTES = 2 * 1024 * 1024
const MAX_TESTO = 200

export function ffmpegArgs(url: string): string[] {
  return [
    '-hide_banner', '-loglevel', 'error',
    '-fflags', '+nobuffer+genpts',
    '-f', 'webm', '-i', 'pipe:0',
    // l'Opus del browser passa così com'è, senza ricodifica
    '-map', '0:a:0', '-c:a', 'copy',
    // metodo SOURCE delle vecchie versioni di Icecast: è quello che l'ingresso di Liquidsoap accetta da sempre
    '-content_type', 'audio/ogg', '-legacy_icecast', '1',
    // pagine Ogg corte e inviate subito: con quelle da 1 secondo (predefinite) l'audio arrivava a scatti
    '-flush_packets', '1', '-f', 'ogg', '-page_duration', '100000', url
  ]
}

/** Toglie a capo e caratteri di controllo e taglia la riga libera. */
export function pulisciTesto(s: unknown): string {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TESTO)
}

/** Titolo in onda: "Programma – riga libera", oppure uno solo dei due, oppure "In diretta". */
export function componiTitolo(programma: string | null, testo: string): string {
  if (programma && testo) return `${programma} – ${testo}`
  return programma || testo || 'In diretta'
}

interface Conn {
  peer: AppPeer
  user: string
  ritorno: string
  proc: Proc | null
  pending: number
  rtc: (Awaited<ReturnType<SessionFactory>>) | null
  rtcApertura: object | null
}

export class AppEsterna {
  private readonly d: AppEsternaDeps
  private readonly spawn: Spawn
  private readonly log: (s: string) => void
  private readonly now: () => number
  private conn: Conn | null = null
  /** Ultimo utente collegato (resta durante una caduta della rete, per il ritorno in onda). */
  private user: string | null = null
  private inOnda = false
  /** Contatore delle richieste IN ONDA / FUORI ONDA (il nuovo tentativo di un fuori onda vale solo se è l'ultima). */
  private ondaRichieste = 0
  /** Ultimo comando IN ONDA / FUORI ONDA dato al mixer (vale l'ultimo). */
  private ultimaOnda = false
  /** Audio dell'app collegato all'ingresso HTTPS di Liquidsoap (eventi di Liquidsoap). */
  private audioHttps = false
  /** Audio dell'app che arriva in WebRTC. */
  private audioRtc = false
  /** Uno dei due. */
  private audio = false
  private readonly ricevitore: Ricevitore | null
  private readonly arrivi = new LineaArrivi()
  private lineaRtc: LineaStato | null = null
  private lineaTimer: ReturnType<typeof setInterval> | null = null
  private lineaHttps: LineaStato | null = null
  private effective = false
  private since: number | null = null
  private programId: string | null = null
  private testo = ''
  private ascolto = randomBytes(18).toString('base64url')
  private offTimer: ReturnType<typeof setTimeout> | null = null
  private songTimer: ReturnType<typeof setTimeout> | null = null
  private song: { artist: string; title: string } | null = null
  /** Brano del player dell'app: fino a quando suona (ms) e attesa per scriverlo nel registro. */
  private playerFino = 0
  private playerTimer: ReturnType<typeof setTimeout> | null = null
  /** Microfoni dell'app aperti (le versioni che non lo dicono contano come aperti). */
  private micAperto = true
  /** Silenzio dall'app: da quando (ms), null se l'audio c'è. */
  private silenzioDa: number | null = null
  private silenzioTimer: ReturnType<typeof setInterval> | null = null
  private silenzioAvvisato = false
  /** Aspetta la fine del brano per andare in onda (null = no). */
  private attesa: { chiave: string; titolo: string; finisce: number; ritardo: number; cambiato: boolean; scatta: boolean } | null = null
  private branoTimer: ReturnType<typeof setInterval> | null = null
  /** Ultimo "in-corso" mandato all'app. */
  private branoDetto: { chiave: string; entra: number } | null = null

  constructor(d: AppEsternaDeps) {
    this.d = d
    this.spawn = d.spawn ?? ((cmd, args, opts) => nodeSpawn(cmd, args, opts) as unknown as Proc)
    this.log = d.log ?? ((s) => console.log(`[radio esterna] ${s}`))
    this.now = d.now ?? (() => Date.now())
    this.ricevitore = d.rtc
      ? new Ricevitore({
          codec: d.rtc.codec,
          send: (pkt) => d.rtc!.sendAudio(pkt),
          rinvio: (ssrc, seqs) => this.conn?.rtc?.chiediRinvio?.(ssrc, seqs),
          onLinea: (l) => this.rtcLinea(l),
          now: this.now,
          timer: d.rtc.timer
        })
      : null
  }

  enabled(): boolean {
    return !!this.d.icecastUrl
  }

  titolo(): string {
    return componiTitolo(this.programId ? this.d.programTitle(this.programId) : null, this.testo)
  }

  status(): EsternaStatus {
    return {
      collegata: this.conn !== null,
      audio: this.audio,
      user: this.conn?.user ?? (this.inOnda ? this.user : null),
      inOnda: this.inOnda,
      inOndaDavvero: this.effective,
      attesa: this.attesa ? { titolo: this.attesa.titolo, tra: this.traSecondi(this.attesa.finisce) } : null,
      titolo: this.titolo(),
      programId: this.programId,
      since: this.since ? new Date(this.since).toISOString() : null,
      ascolto: this.conn || this.inOnda ? this.ascolto : null,
      via: this.conn?.rtc ? 'webrtc' : this.conn ? 'https' : null,
      linea: !this.conn ? null : this.conn.rtc ? this.lineaRtc : this.lineaHttps
    }
  }

  /** Token per ascoltare l'app (regia e pannello). */
  validAscolto(t: string | null): boolean {
    return !!t && t === this.ascolto && (this.conn !== null || this.inOnda)
  }

  /** Token dell'app collegata per il ritorno dello studio. */
  validRitorno(t: string | null): boolean {
    return !!t && !!this.conn && t === this.conn.ritorno
  }

  /** Nuova connessione dell'app (utente del pannello già controllato, ruolo da conduttore in su). */
  attach(peer: AppPeer, user: string): { message: (data: Buffer, binary: boolean) => void; close: () => void } {
    if (!this.enabled()) {
      this.sendTo(peer, { t: 'errore', messaggio: 'La radio non è ancora pronta per Radio Esterna: chi gestisce la radio deve aggiornare il server dal pannello.' })
      peer.close(4010, 'ingresso spento')
      return { message: () => {}, close: () => {} }
    }
    const old = this.conn
    if (old && old.user.toLowerCase() !== user.toLowerCase()) {
      this.sendTo(peer, { t: 'errore', messaggio: `Radio Esterna è già collegata da ${old.user}: si può collegare una sola persona da fuori alla volta.` })
      peer.close(4009, 'già collegata')
      return { message: () => {}, close: () => {} }
    }
    // stessa persona (rete cambiata, app riaperta): la nuova connessione prende il posto della vecchia
    if (old) {
      this.conn = null
      this.stopAudio(old)
      this.rtcChiudi(old, false)
      old.peer.close(4000, 'sostituita da una nuova connessione')
    }
    // un altro utente prende il posto di chi era in onda ed è sparito
    if (this.inOnda && this.user && this.user.toLowerCase() !== user.toLowerCase()) void this.setOnda(false)
    if (this.user && this.user.toLowerCase() !== user.toLowerCase()) this.attesa = null
    if (this.offTimer) clearTimeout(this.offTimer)
    this.offTimer = null
    if (!this.inOnda) this.ascolto = randomBytes(18).toString('base64url')
    const c: Conn = { peer, user, ritorno: randomBytes(18).toString('base64url'), proc: null, pending: 0, rtc: null, rtcApertura: null }
    this.conn = c
    this.user = user
    this.arrivi.reset()
    this.lineaHttps = null
    if (!this.lineaTimer) {
      this.lineaTimer = setInterval(() => this.lineaHttpsTick(), 2000)
      this.lineaTimer.unref?.()
    }
    this.log(`${user} si è collegato`)
    this.sendTo(peer, { t: 'benvenuto', user, ritorno: c.ritorno, stazione: this.d.stationName })
    this.emit()
    this.branoDetto = null
    if (this.d.inCorso && !this.branoTimer) {
      this.branoTimer = setInterval(() => this.controllaBrano(), 200)
      this.branoTimer.unref?.()
    }
    return {
      message: (data, binary) => {
        if (this.conn !== c) return
        if (binary) return this.audioChunk(c, data)
        let msg: FromApp
        try {
          msg = JSON.parse(data.toString('utf8')) as FromApp
        } catch {
          return
        }
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return
        if (msg.t === 'hello') {
          if (typeof msg.micAperto === 'boolean') this.micAperto = msg.micAperto
          if (msg.programId !== undefined || msg.testo !== undefined) this.setMeta(msg.programId, msg.testo)
          // dopo una caduta: l'app dice se chi è fuori vuole ancora essere in onda
          // o se stava aspettando la fine del brano (se intanto è entrato in onda da solo, ci resta)
          if (msg.attesa === true) {
            if (this.inOnda || this.attesa) this.emit()
            else this.aspettaFineBrano()
            return
          }
          if (msg.attesa === false) this.attesa = null
          if (typeof msg.inOnda === 'boolean' && msg.inOnda !== this.inOnda) void this.setOnda(msg.inOnda)
          else this.emit()
        } else if (msg.t === 'onda') {
          void this.setOnda(msg.on === true)
        } else if (msg.t === 'onda-fine') {
          if (msg.on === true) this.aspettaFineBrano()
          // annullata proprio mentre entrava: vale l'ultima cosa premuta, fuori onda
          else void this.setOnda(false)
        } else if (msg.t === 'meta') {
          this.setMeta(msg.programId, msg.testo)
        } else if (msg.t === 'brano') {
          this.branoApp(msg)
        } else if (msg.t === 'rtc-offerta') {
          void this.rtcApri(c, typeof msg.sdp === 'string' ? msg.sdp : '')
        } else if (msg.t === 'rtc-chiudi') {
          this.rtcChiudi(c)
        } else if (msg.t === 'mic') {
          this.micAperto = msg.aperto !== false
          this.controllaSilenzio()
        }
      },
      close: () => {
        if (this.conn !== c) return
        this.conn = null
        this.stopAudio(c)
        this.rtcChiudi(c, false)
        this.lineaHttps = null
        if (this.lineaTimer) clearInterval(this.lineaTimer)
        this.lineaTimer = null
        this.log(`${c.user} si è scollegato${this.inOnda ? ': resta in onda per un minuto, se torna' : ''}`)
        if (!this.attesa && this.branoTimer) {
          clearInterval(this.branoTimer)
          this.branoTimer = null
        }
        if (this.inOnda || this.attesa) {
          this.offTimer = setTimeout(() => {
            this.offTimer = null
            if (this.conn) return
            if (this.branoTimer) clearInterval(this.branoTimer)
            this.branoTimer = null
            if (this.attesa) {
              this.log('l\'app non è tornata: non aspetta più la fine del brano')
              this.attesa = null
              this.emit()
            }
            if (this.inOnda) {
              this.log('l\'app non è tornata: fuori onda')
              void this.setOnda(false)
            }
          }, this.d.offDelayMs ?? 60_000)
        }
        this.emit()
      }
    }
  }

  private audioChunk(c: Conn, data: Buffer): void {
    // in WebRTC l'audio HTTPS non serve più (l'app smette di mandarlo appena il WebRTC è collegato)
    if (c.rtc && this.audioRtc) return
    this.arrivi.push(this.now())
    if (!c.proc) {
      // un pezzo che non è l'inizio di un file WebM (app che riprende a metà) non si può leggere: si aspetta l'inizio
      if (data.length < 4 || data.readUInt32BE(0) !== 0x1a45dfa3) return
      this.startAudio(c)
    }
    const stdin = c.proc?.stdin
    if (!stdin) return
    if (c.pending > MAX_PENDING_BYTES) return
    c.pending += data.length
    stdin.write(data, () => {
      c.pending -= data.length
    })
  }

  private startAudio(c: Conn): void {
    const url = this.d.icecastUrl
    if (!url) return
    const p = this.spawn(this.d.ffmpeg ?? 'ffmpeg', ffmpegArgs(url), { stdio: ['pipe', 'ignore', 'ignore'] })
    c.proc = p
    c.pending = 0
    p.stdin?.on('error', () => {})
    p.on('error', (e) => {
      this.log(`ffmpeg non avviato: ${e.message}`)
      if (c.proc === p) c.proc = null
    })
    p.on('exit', (code) => {
      if (c.proc !== p) return
      c.proc = null
      // il prossimo pezzo con l'inizio del file (l'app ricomincia da capo quando si ricollega) lo riapre
      this.log(`audio dell'app interrotto (ffmpeg ${code})`)
      if (this.conn === c) this.sendTo(c.peer, { t: 'errore', messaggio: 'riavvio dell\'audio' })
      if (this.conn === c) c.peer.close(4011, 'audio interrotto')
    })
  }

  private stopAudio(c: Conn): void {
    const p = c.proc
    c.proc = null
    if (!p) return
    try {
      p.stdin?.end()
    } catch {
      // già chiuso
    }
    setTimeout(() => p.kill(), 1000)
  }

  private setMeta(programId: unknown, testo: unknown): void {
    const id = typeof programId === 'string' && programId && this.d.programTitle(programId) !== null ? programId : null
    const t = pulisciTesto(testo)
    if (id === this.programId && t === this.testo) return this.emit()
    this.programId = id
    this.testo = t
    if (!this.song) void this.sendTitle()
    this.emit()
  }

  /** Titolo in onda a Liquidsoap (e alle app degli ascoltatori). */
  private async sendTitle(): Promise<void> {
    const s = this.song
    const meta = s ? { artist: s.artist, title: s.title } : { artist: '', title: this.titolo() }
    await this.d.lq('/app/metadata', meta)
    if (this.effective && !s) this.d.onTitle?.(this.titolo())
  }

  /** Brano riconosciuto durante l'esterna: titolo e artista per i secondi che restano, poi torna il programma. */
  brano(artist: string, title: string, remainingSec: number): void {
    if (!this.effective) return
    if (this.songTimer) clearTimeout(this.songTimer)
    this.song = { artist, title }
    void this.sendTitle()
    this.songTimer = setTimeout(() => {
      this.songTimer = null
      this.song = null
      void this.sendTitle()
    }, Math.max(15, Math.min(15 * 60, remainingSec)) * 1000)
  }

  /** Il player dell'app sta suonando un brano (il riconoscimento intanto si ferma: il brano lo dice l'app). */
  playerAttivo(): boolean {
    return this.playerFino > this.now()
  }

  /** Brano partito (o fermato) dal player dell'app. */
  private branoApp(m: { artista?: unknown; titolo?: unknown; durata?: unknown }): void {
    if (this.playerTimer) clearTimeout(this.playerTimer)
    this.playerTimer = null
    const title = pulisciTesto(m.titolo)
    const artist = pulisciTesto(m.artista)
    const d = Number(m.durata)
    const duration = Number.isFinite(d) && d > 0 ? Math.min(d, 3 * 3600) : 0
    if (!title || !this.effective) {
      this.playerFino = 0
      // musica fermata: torna il titolo del programma
      if (this.song) {
        if (this.songTimer) clearTimeout(this.songTimer)
        this.songTimer = null
        this.song = null
        void this.sendTitle()
      }
      return
    }
    const at = new Date(this.now()).toISOString()
    // durata non nota: si considera in corso per 10 minuti (o finché l'app dice che è finito)
    this.playerFino = this.now() + (duration || 600) * 1000
    this.brano(artist, title, duration || 600)
    this.d.onBranoInizio?.({ artist, title, duration })
    this.log(`${this.user ?? '?'} suona dal player: ${artist ? `${artist} - ` : ''}${title}`)
    if (duration && duration < BRANO_JINGLE_S) return
    this.playerTimer = setTimeout(() => {
      this.playerTimer = null
      if (this.effective) this.d.onBranoSuonato?.({ artist, title, duration, at })
    }, BRANO_MIN_S * 1000)
  }

  // ---------- in onda alla fine del brano (23/12/2026) ----------

  /** Secondi all'entrata in onda, se il brano finisce in quel momento (null = non si sa). */
  private traSecondi(finisce: number): number | null {
    return Number.isFinite(finisce) ? Math.max(0, Math.round((finisce - DISSOLVENZA_MS - this.now()) / 100) / 10) : null
  }

  private aspettaFineBrano(): void {
    if (!this.conn || this.inOnda) return this.emit()
    const c = this.d.inCorso?.()
    // il brano è appena finito e non suona più niente: si entra
    if (c === null) return void this.setOnda(true)
    if (!c || c.finisce === null || c.finisce - this.now() > ATTESA_MAX_MS) {
      this.attesa = null
      this.sendTo(this.conn.peer, { t: 'fuori-onda', messaggio: 'Adesso non si sa quando finisce il brano: premi IN ONDA e scegli "Subito".' })
      return this.emit()
    }
    this.attesa = { chiave: c.chiave, titolo: c.titolo, finisce: c.finisce, ritardo: c.ritardo, cambiato: false, scatta: false }
    this.log(`${this.user ?? '?'}: in onda alla fine di "${c.titolo}", tra ${Math.round(this.traSecondi(c.finisce) ?? 0)} secondi`)
    this.emit()
  }

  /** Più volte al secondo: dice all'app cosa suona e, se sta aspettando, la mette in onda a fine brano. */
  controllaBrano(): void {
    const c = this.d.inCorso?.()
    this.dilloBrano(c)
    const a = this.attesa
    if (!a || a.scatta) return
    const now = this.now()
    const prima = a.finisce
    if (c === null || (c && c.chiave !== a.chiave)) {
      // brano finito o cambiato prima del previsto ("Avanti", STOP, regia vecchia che mixa il brano dopo)
      if (!a.cambiato) a.finisce = Math.min(a.finisce, now + a.ritardo)
      a.cambiato = true
    } else if (c && c.finisce !== null && !a.cambiato) a.finisce = c.finisce
    if (now < a.finisce - DISSOLVENZA_MS) {
      if (Math.abs(a.finisce - prima) > 500) this.emit()
      return
    }
    if (this.conn && this.audio) {
      a.scatta = true
      void this.setOnda(true)
      return
    }
    // la linea di chi è fuori è caduta proprio adesso: entrare vorrebbe dire coprire il brano dopo a metà
    if (now > a.finisce + ATTESA_LINEA_MS && c && c.chiave !== a.chiave) {
      this.log('a fine brano l\'audio dell\'app non arriva: si aspetta la fine del prossimo')
      this.attesa = { chiave: c.chiave, titolo: c.titolo, finisce: c.finisce ?? Infinity, ritardo: c.ritardo, cambiato: false, scatta: false }
      this.emit()
    }
  }

  private dilloBrano(c: InCorso | null | undefined): void {
    if (!this.conn) return
    const entra = c && c.finisce !== null ? c.finisce - DISSOLVENZA_MS : null
    const nuovo = c && entra !== null && entra > this.now() && entra - this.now() < ATTESA_MAX_MS ? { chiave: c.chiave, entra } : null
    const v = this.branoDetto
    if (nuovo ? v?.chiave === nuovo.chiave && Math.abs(v.entra - nuovo.entra) < 700 : !v) return
    this.branoDetto = nuovo
    this.sendTo(this.conn.peer, { t: 'in-corso', brano: nuovo ? { titolo: c!.titolo, tra: (nuovo.entra - this.now()) / 1000 } : null })
  }

  /** Comandi IN ONDA / FUORI ONDA al mixer, uno alla volta e nell'ordine in cui sono stati premuti. */
  private filaOnda: Promise<unknown> = Promise.resolve()

  /**
   * Manda al mixer il comando quando quello prima ha finito: premuti uno subito dopo l'altro (linea lenta, dito
   * veloce) due comandi insieme potrebbero arrivare al contrario, e chi ha premuto FUORI ONDA restare in onda.
   */
  private mandaOnda(on: boolean): Promise<boolean> {
    const p = this.filaOnda.then(() => this.d.lq('/app/onda', { on }))
    this.filaOnda = p.catch(() => false)
    return p
  }

  /** IN ONDA / FUORI ONDA. */
  async setOnda(on: boolean, ritenta = false): Promise<void> {
    if (!on) this.attesa = null
    if (on && !this.conn) return
    const richiesta = ++this.ondaRichieste
    this.ultimaOnda = on
    const ok = await this.mandaOnda(on)
    if (on) this.attesa = null
    if (!ok) {
      if (!ritenta) this.log(`il mixer non ha confermato ${on ? 'IN ONDA' : 'FUORI ONDA'}`)
      if (this.conn && !ritenta) this.sendTo(this.conn.peer, { t: 'errore', messaggio: `Il server non ha confermato ${on ? 'IN ONDA' : 'FUORI ONDA'}: riprova.` })
      // fuori onda non confermato: si riprova finché il mixer conferma, la regia deve tornare (inOnda resta true fino
      // alla conferma, quindi il controllo va fatto sulle richieste: se nel frattempo ne è arrivata un'altra, vale quella)
      if (!on) setTimeout(() => void (richiesta === this.ondaRichieste ? this.setOnda(false, true) : null), 3000)
      this.emit()
      return
    }
    if (on !== this.inOnda) this.log(`${this.user ?? '?'}: ${on ? 'IN ONDA' : 'fuori onda'}`)
    this.inOnda = on
    if (!on && this.offTimer) {
      clearTimeout(this.offTimer)
      this.offTimer = null
    }
    // il titolo si rimanda quando si entra in onda (dopo la dissolvenza): così è quello giusto anche dopo una caduta
    if (on) setTimeout(() => void this.sendTitle(), 1500)
    this.update()
  }

  /** Per il confronto con lo stato del mixer: IN ONDA premuto, e in onda davvero (con l'audio che arriva). */
  onda(): { inOnda: boolean; davvero: boolean } {
    return { inOnda: this.inOnda, davvero: this.effective }
  }

  /**
   * Il mixer si è riavviato e ha perso l'IN ONDA dell'app: lo si rimanda (anche se l'app in questo momento è
   * scollegata e sta tornando). true = il mixer ha confermato (o l'app nel frattempo è andata fuori onda).
   */
  async riallinea(): Promise<boolean> {
    if (!this.inOnda) return true
    const richiesta = this.ondaRichieste
    const ok = await this.mandaOnda(true)
    // nel frattempo è arrivato un altro comando (FUORI ONDA): vale quello, che si rimanda perché il nostro
    // IN ONDA potrebbe essere arrivato al mixer dopo
    if (richiesta !== this.ondaRichieste) {
      if (!this.ultimaOnda) void this.setOnda(false, true)
      return true
    }
    if (ok) setTimeout(() => void this.sendTitle(), 1500)
    return ok
  }

  /** Eventi di Liquidsoap: l'app manda silenzio da SILENZIO_LQ_S secondi (true) o di nuovo audio (false). */
  setSilenzio(on: boolean): void {
    if (!on) {
      this.silenzioDa = null
      this.silenzioAvvisato = false
      if (this.silenzioTimer) clearInterval(this.silenzioTimer)
      this.silenzioTimer = null
      return
    }
    if (this.silenzioDa !== null) return
    this.silenzioDa = this.now() - SILENZIO_LQ_S * 1000
    this.silenzioTimer = setInterval(() => this.controllaSilenzio(), 2000)
    this.silenzioTimer.unref?.()
    this.controllaSilenzio()
  }

  private controllaSilenzio(): void {
    if (this.silenzioDa === null) return
    // conta solo mentre l'app è davvero in onda
    if (!this.effective) {
      this.silenzioDa = this.now()
      this.silenzioAvvisato = false
      return
    }
    const da = this.now() - this.silenzioDa
    const chi = this.user ?? 'chi è fuori'
    if (!this.micAperto && !this.silenzioAvvisato) {
      this.silenzioAvvisato = true
      this.d.avvisa?.(`🔇 Radio Esterna (${chi}) è in onda con i microfoni chiusi: silenzio. Tra ${Math.round(SILENZIO_MIC_CHIUSO_MS / 1000)} secondi torna la regia o la musica di riserva.`)
    }
    const limite = this.micAperto ? SILENZIO_MIC_APERTO_MS : SILENZIO_MIC_CHIUSO_MS
    if (da < limite) return
    const messaggio = this.micAperto
      ? 'Sei fuori onda: non arriva la tua voce. Controlla il microfono e premi di nuovo IN ONDA.'
      : 'Sei fuori onda: i microfoni sono chiusi da troppo tempo. Aprili e premi di nuovo IN ONDA.'
    this.log(`${chi}: ${Math.round(da / 1000)} secondi di silenzio con i microfoni ${this.micAperto ? 'aperti' : 'chiusi'}: fuori onda`)
    this.d.avvisa?.(`🔇 Radio Esterna (${chi}) tolta dall'onda: ${Math.round(da / 1000)} secondi di silenzio con i microfoni ${this.micAperto ? 'aperti' : 'chiusi'}.`)
    this.setSilenzio(false)
    if (this.conn) this.sendTo(this.conn.peer, { t: 'fuori-onda', messaggio })
    void this.setOnda(false)
  }

  /** Evento di Liquidsoap: l'audio dell'app arriva (o non arriva più) all'ingresso HTTPS interno. */
  setAudio(on: boolean): void {
    this.audioHttps = on
    this.aggiornaAudio()
  }

  private aggiornaAudio(): void {
    const on = this.audioHttps || this.audioRtc
    if (on === this.audio) return
    this.audio = on
    this.d.onAudio?.(on)
    this.update()
  }

  // ---------- WebRTC ----------

  private async rtcApri(c: Conn, sdp: string): Promise<void> {
    if (!this.d.rtc || !this.ricevitore) {
      this.sendTo(c.peer, { t: 'rtc-errore', messaggio: 'il server non ha il WebRTC per l\'app: si usa l\'HTTPS' })
      return
    }
    this.rtcChiudi(c, false)
    const ticket = {}
    c.rtcApertura = ticket
    try {
      const s = await this.d.rtc.factory(sdp, {
        onVoice: (pkt) => {
          if (c.rtc === s && this.conn === c) this.ricevitore!.push(pkt)
        },
        onEnd: () => {
          if (c.rtc !== s) return
          this.log(`${c.user}: WebRTC caduto`)
          this.rtcChiudi(c)
        }
      })
      if (c.rtcApertura !== ticket || this.conn !== c) {
        s.close()
        return
      }
      c.rtcApertura = null
      c.rtc = s
      this.ricevitore.apri()
      this.lineaRtc = null
      this.log(`${c.user}: audio in WebRTC`)
      this.sendTo(c.peer, { t: 'rtc-risposta', sdp: s.answer })
      this.emit()
    } catch (e) {
      if (c.rtcApertura === ticket) c.rtcApertura = null
      this.sendTo(c.peer, { t: 'rtc-errore', messaggio: e instanceof Error ? e.message : String(e) })
    }
  }

  private rtcChiudi(c: Conn, notify = true): void {
    c.rtcApertura = null
    const s = c.rtc
    if (!s) return
    c.rtc = null
    s.close()
    this.ricevitore?.chiudi()
    this.lineaRtc = null
    this.audioRtc = false
    this.aggiornaAudio()
    if (notify) this.emit()
  }

  private rtcLinea(l: LineaStato): void {
    this.lineaRtc = l
    this.audioRtc = !!this.conn?.rtc && l.livello !== 'assente'
    // arriva in WebRTC: il flusso HTTPS (se c'era ancora) si chiude, Liquidsoap usa già quello WebRTC
    if (this.audioRtc && this.conn?.proc) this.stopAudio(this.conn)
    this.aggiornaAudio()
    this.emit()
  }

  /** Ritorno in cuffia da Liquidsoap (regia + voci, senza l'app) verso l'app collegata in WebRTC. */
  ritornoRtc(pkt: Buffer): void {
    this.conn?.rtc?.sendReturn(pkt)
  }

  /** Linea dell'HTTPS: si guarda ogni 2 secondi se i pezzi d'audio arrivano regolari. */
  private lineaHttpsTick(): void {
    const c = this.conn
    const l = c && !c.rtc ? this.arrivi.stato(this.now()) : null
    if (l?.livello === this.lineaHttps?.livello && l?.buchi === this.lineaHttps?.buchi) return
    this.lineaHttps = l
    this.emit()
  }

  /** Stato letto da Liquidsoap all'avvio del controllo: l'app resta fuori onda finché qualcuno non preme IN ONDA. */
  sync(audio: boolean): void {
    this.audioHttps = audio
    this.audio = audio || this.audioRtc
    // dopo un riavvio del controllo nessuno sa chi era in onda: si spegne. Ma se l'app si è già ricollegata e ha
    // chiesto di tornare in onda (rientro entro 10 minuti, vedi hello), non la si toglie: prima questo arrivava
    // dopo il rientro e spegneva il mixer mentre il server la credeva in onda (scelta 1 di cristian, 19/12/2026)
    if (this.inOnda) void this.mandaOnda(true)
    else void this.mandaOnda(false)
    this.update()
  }

  private update(): void {
    const eff = this.inOnda && this.audio
    if (eff !== this.effective) {
      this.effective = eff
      if (eff) this.since ??= this.now()
      if (!this.inOnda) this.since = null
      if (!eff && this.songTimer) {
        clearTimeout(this.songTimer)
        this.songTimer = null
        this.song = null
      }
      if (!eff) {
        if (this.playerTimer) clearTimeout(this.playerTimer)
        this.playerTimer = null
        this.playerFino = 0
      }
      this.d.onAir(eff, this.user ?? '', this.titolo())
    }
    if (!this.inOnda) this.since = null
    this.emit()
  }

  private emit(): void {
    const s = this.status()
    this.d.onChange?.(s)
    if (this.conn) this.sendTo(this.conn.peer, { t: 'stato', stato: s, regia: this.d.studioConnected?.() ?? false })
  }

  /** Regia collegata o scollegata: l'app lo mostra. */
  studioChanged(): void {
    this.emit()
  }

  private sendTo(peer: AppPeer, m: ToApp): void {
    try {
      peer.send(JSON.stringify(m))
    } catch {
      // connessione già chiusa
    }
  }
}
