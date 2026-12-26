/**
 * Player dei file del computer (19/12/2026): un brano alla volta, nel mix che va in onda (passa dal limitatore
 * come i microfoni) e in cuffia. Il file lo legge il processo principale e arriva qui come blob.
 */
import { guadagno } from '../../shared/mixer'

const api = window.esterna

export interface StatoLettore {
  /** Brano caricato (anche se in pausa), null se non c'è niente. */
  id: string | null
  suona: boolean
  /** Secondi. */
  posizione: number
  durata: number
  /** Sta caricando il file. */
  carica: boolean
  errore: string | null
}

/** Dissolvenza quando si ferma un brano a metà (secondi). */
const DISSOLVENZA_S = 0.6

export class Lettore {
  private readonly el = new Audio()
  private readonly sorgente: MediaElementAudioSourceNode
  /** Volume scelto. */
  private readonly volume: GainNode
  /** Dissolvenza di partenza e di arresto. */
  private readonly fade: GainNode
  readonly analizzatore: AnalyserNode
  /** Musica in cuffia (spenta con le casse e il microfono aperto, come lo studio). */
  readonly cuffia: GainNode
  /** Uscita a parte (canale USB del RodeCaster), null = in onda dall'app e in cuffia. */
  private uscitaId: string | null = null
  private readonly versoUscita: MediaStreamAudioDestinationNode
  private readonly fuori = new Audio() as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
  private url: string | null = null
  private s: StatoLettore = { id: null, suona: false, posizione: 0, durata: 0, carica: false, errore: null }
  private richiesta = 0
  private fermaTimer: ReturnType<typeof setTimeout> | null = null
  /** Il brano è arrivato alla fine da solo. */
  onFine: (id: string) => void = () => {}
  onCambio: () => void = () => {}

  constructor(
    private readonly ctx: AudioContext,
    onda: AudioNode,
    uscitaCuffia: AudioNode
  ) {
    this.el.preload = 'auto'
    this.sorgente = ctx.createMediaElementSource(this.el)
    this.volume = ctx.createGain()
    this.fade = ctx.createGain()
    this.analizzatore = ctx.createAnalyser()
    this.analizzatore.fftSize = 2048
    this.cuffia = ctx.createGain()
    this.sorgente.connect(this.fade)
    this.fade.connect(this.volume)
    this.volume.connect(this.analizzatore)
    this.cuffia.connect(uscitaCuffia)
    this.versoUscita = ctx.createMediaStreamDestination()
    this.fuori.srcObject = this.versoUscita.stream
    this.onda = onda
    this.collega()
    this.el.addEventListener('ended', () => {
      // "Ferma" premuto proprio sulla fine: il brano si sta già chiudendo e non ne deve partire un altro
      if (this.fermaTimer) return
      const id = this.s.id
      this.cambia({ suona: false, posizione: this.s.durata })
      if (id) this.onFine(id)
    })
    this.el.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(this.el.duration)) this.cambia({ durata: this.el.duration })
    })
    this.el.addEventListener('error', () => {
      const { id, suona } = this.s
      if (!id) return
      this.cambia({ suona: false, carica: false, errore: 'Questo file non si riesce a suonare: forse è rovinato.' })
      // rovinato a metà: per chi ascolta il brano è finito qui, si passa al successivo (se previsto)
      if (suona && !this.fermaTimer) this.onFine(id)
    })
  }

  private readonly onda: AudioNode

  private collega(): void {
    for (const n of [this.onda, this.cuffia, this.versoUscita]) {
      try {
        this.volume.disconnect(n)
      } catch {
        // non era collegato
      }
    }
    if (this.uscitaId) {
      this.volume.connect(this.versoUscita)
    } else {
      this.volume.connect(this.onda)
      this.volume.connect(this.cuffia)
    }
  }

  /**
   * Dove va la musica (19/12/2026): null = in onda dall'app (e in cuffia); un'uscita = solo lì (il canale USB del
   * RodeCaster, che la rimanda alla radio insieme ai microfoni, regolata dal suo cursore).
   */
  async setUscita(id: string | null): Promise<void> {
    const nuovo = id || null
    if (nuovo === this.uscitaId) return
    this.uscitaId = nuovo
    this.collega()
    if (nuovo) {
      if (this.fuori.setSinkId) await this.fuori.setSinkId(nuovo).catch(() => {})
      void this.fuori.play().catch(() => {})
    } else {
      this.fuori.pause()
    }
  }

  private cambia(p: Partial<StatoLettore>): void {
    this.s = { ...this.s, ...p }
    this.onCambio()
  }

  stato(): StatoLettore {
    return { ...this.s, posizione: this.s.id ? this.el.currentTime : 0 }
  }

  setVolume(db: number): void {
    this.volume.gain.setTargetAtTime(guadagno(db), this.ctx.currentTime, 0.03)
  }

  /** Suona un brano dall'inizio (se ne suonava un altro, quello si ferma subito). */
  async suona(id: string): Promise<void> {
    const n = ++this.richiesta
    if (this.fermaTimer) clearTimeout(this.fermaTimer)
    this.fermaTimer = null
    this.el.pause()
    this.cambia({ id, suona: false, posizione: 0, durata: 0, carica: true, errore: null })
    let dati: ArrayBuffer
    try {
      dati = await api.leggiBrano(id)
    } catch (e) {
      if (n !== this.richiesta) return
      this.cambia({ carica: false, errore: (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
      return
    }
    if (n !== this.richiesta) return
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = URL.createObjectURL(new Blob([dati]))
    this.el.src = this.url
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {})
    if (n !== this.richiesta) return
    this.fade.gain.cancelScheduledValues(this.ctx.currentTime)
    this.fade.gain.setValueAtTime(1, this.ctx.currentTime)
    try {
      await this.el.play()
    } catch {
      if (n === this.richiesta) this.cambia({ carica: false, errore: 'Questo file non si riesce a suonare: forse è rovinato o di un formato strano.' })
      return
    }
    if (n === this.richiesta) this.cambia({ suona: true, carica: false })
  }

  /** Ferma con una breve dissolvenza (subito = senza). */
  ferma(subito = false): void {
    this.richiesta++
    const fine = (): void => {
      this.fermaTimer = null
      this.el.pause()
      this.el.removeAttribute('src')
      this.el.load()
      if (this.url) URL.revokeObjectURL(this.url)
      this.url = null
      this.cambia({ id: null, suona: false, posizione: 0, durata: 0, carica: false })
    }
    if (subito || this.el.paused) return fine()
    const t = this.ctx.currentTime
    this.fade.gain.cancelScheduledValues(t)
    this.fade.gain.setValueAtTime(this.fade.gain.value, t)
    this.fade.gain.linearRampToValueAtTime(0, t + DISSOLVENZA_S)
    this.cambia({ suona: false })
    if (this.fermaTimer) clearTimeout(this.fermaTimer)
    this.fermaTimer = setTimeout(fine, DISSOLVENZA_S * 1000 + 50)
  }
}
