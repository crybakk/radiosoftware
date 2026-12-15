/**
 * Lato processo principale dell'invio al ponte in un processo a parte (uplinkWorker.ts): stessa interfaccia di
 * Uplink. Se il processo cade si riavvia da solo e riprende l'invio; la finestra della regia riceve una porta nuova.
 */
import type { UplinkConfig, UplinkLike, UplinkStatus } from '../core/uplink'
import type { UplinkNotizia, UplinkOrdine } from './uplinkWorker'

/** Il processo figlio, come lo dà utilityProcess.fork (sostituibile nelle prove). */
export interface FiglioUplink {
  postMessage(m: UplinkOrdine, transfer?: unknown[]): void
  on(ev: 'message', fn: (m: UplinkNotizia) => void): unknown
  on(ev: 'exit', fn: (code: number) => void): unknown
  kill(): boolean
}

export interface UplinkProcessoOpts {
  avvia: () => FiglioUplink
  ffmpeg: string
  log: (riga: string) => void
  /** Processo (ri)partito: va data una porta nuova alla finestra della regia. */
  nuovoFiglio?: (figlio: FiglioUplink) => void
  /** Attesa prima di riavviare il processo caduto (ms). */
  riavvioMs?: number
}

const SPENTO: UplinkStatus = { state: 'spento', message: 'Collegamento al server spento', connectedSince: null, reconnects: 0, retryIn: null, retryAt: null, kbps: 0 }

export class UplinkProcesso implements UplinkLike {
  private figlio: FiglioUplink | null = null
  private stato: UplinkStatus = { ...SPENTO }
  private ascolta = new Set<(s: UplinkStatus) => void>()
  /** Ultimo ordine di avvio (per ripartire dopo una caduta del processo). */
  private avvio: { config: UplinkConfig; sampleRate: number } | null = null
  private chiuso = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private o: UplinkProcessoOpts) {}

  /** Il processo figlio attuale (lo crea se non c'è). */
  figlioAttuale(): FiglioUplink {
    if (this.figlio) return this.figlio
    const f = this.o.avvia()
    this.figlio = f
    f.on('message', (m) => {
      if (this.figlio !== f) return
      if (m.type === 'stato') this.imposta(m.stato)
      else if (m.type === 'registro') this.o.log(m.riga)
    })
    f.on('exit', (code) => {
      if (this.figlio !== f) return
      this.figlio = null
      if (this.chiuso) return
      this.o.log(`processo di invio al server chiuso (codice ${code}): riparte da solo`)
      const reconnects = this.stato.reconnects
      this.imposta({ ...SPENTO, state: this.avvio ? 'riconnessione' : 'spento', message: this.avvio ? 'Collegamento al server…' : SPENTO.message, reconnects })
      this.timer = setTimeout(() => {
        this.timer = null
        if (this.chiuso) return
        this.figlioAttuale()
        if (this.avvio) this.manda({ type: 'avvia', ffmpeg: this.o.ffmpeg, ...this.avvio })
      }, this.o.riavvioMs ?? 1000)
    })
    this.o.nuovoFiglio?.(f)
    return f
  }

  private manda(m: UplinkOrdine): void {
    try {
      this.figlioAttuale().postMessage(m)
    } catch {
      // processo appena caduto: riparte da solo
    }
  }

  private imposta(s: UplinkStatus): void {
    this.stato = s
    for (const l of this.ascolta) l(s)
  }

  start(config: UplinkConfig, sampleRate: number): void {
    this.avvio = { config, sampleRate }
    this.manda({ type: 'avvia', ffmpeg: this.o.ffmpeg, config, sampleRate })
  }

  stop(): void {
    this.avvio = null
    if (this.figlio) this.manda({ type: 'ferma' })
    this.imposta({ ...SPENTO, reconnects: this.stato.reconnects })
  }

  /** Audio arrivato al processo principale (la finestra non ha ancora la sua porta). */
  write(pcm: Uint8Array): void {
    if (!this.avvio || !this.figlio) return
    this.manda({ type: 'pcm', data: pcm })
  }

  getStatus(): UplinkStatus {
    const s = this.stato
    return { ...s, retryIn: s.retryAt ? Math.max(0, Math.ceil((Date.parse(s.retryAt) - Date.now()) / 1000)) : null }
  }

  onStatus(cb: (s: UplinkStatus) => void): () => void {
    this.ascolta.add(cb)
    return () => this.ascolta.delete(cb)
  }

  /** La regia si chiude. */
  chiudi(): void {
    this.chiuso = true
    if (this.timer) clearTimeout(this.timer)
    this.figlio?.kill()
    this.figlio = null
  }
}
