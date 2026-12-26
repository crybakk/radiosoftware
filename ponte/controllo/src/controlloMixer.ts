/**
 * Controllo del mixer (Liquidsoap) ogni 10 secondi (scelta di cristian, 13/12/2026).
 *
 * Liquidsoap si può riavviare da solo (impostazioni audio applicate, preset di Stereo Tool, un crash): riparte
 * "pulito", con la diretta autonoma spenta e la coda vuota, e con microfono, ospiti e app Radio Esterna fuori
 * onda. Il controllo non lo saprebbe e continuerebbe a mostrarli IN ONDA. Qui si legge lo stato del mixer
 * (GET /stato) e, se qualcosa che per il controllo è in onda nel mixer non lo è, si rimanda lo stato del
 * controllo, si scrive nel log e si manda un allarme (una volta per riavvio).
 *
 * Regole:
 * - si guarda solo "in onda per il controllo, spento nel mixer" (il contrario lo gestiscono già i comandi);
 * - lo stato del controllo si legge prima e dopo la domanda al mixer: se è cambiato nel frattempo (qualcuno ha
 *   premuto un tasto) il giro non vale, per non scambiare un comando appena dato per un riavvio;
 * - la diretta autonoma si riaccende subito, ma il brano si rimette solo quando non è in onda un'esterna (durante
 *   le esterne la diretta autonoma è in pausa): un brano solo, e una volta sola per riavvio;
 * - l'app Radio Esterna si considera persa solo se il suo audio arriva al mixer ma non è in onda (senza audio
 *   il mixer non la mette in onda comunque); quando il mixer è ripartito la si rimanda in ogni caso;
 * - diretta autonoma accesa ma senza niente da suonare per due giri di fila (il brano preparato era un file rovinato
 *   o sparito): se ne mette un altro, altrimenti resterebbe muta fino a un "salta" a mano.
 */

/** Risposta di GET /stato di Liquidsoap (solo i campi che servono qui). */
export interface StatoMixer {
  esterna?: boolean
  /** Audio dell'app Radio Esterna che arriva al mixer. */
  app?: boolean
  /** App Radio Esterna in onda nel mixer (IN ONDA e audio). */
  app_onda?: boolean
  autonoma?: boolean
  /** La diretta autonoma ha un brano da suonare (assente nei mixer di prima del 26/12/2026). */
  autonoma_pronta?: boolean
  /** Voci del pannello: [nome, in onda]. */
  voce?: [string, boolean][]
}

/** Quello che per il controllo è in onda. */
export interface StatoControllo {
  autonoma: boolean
  /** Voci (microfono, ospiti) in onda, per nome del posto nel mixer. */
  voci: string[]
  /** IN ONDA dell'app Radio Esterna premuto. */
  app: boolean
  /** App Radio Esterna in onda davvero (con l'audio che arriva). */
  appDavvero: boolean
}

export interface ControlloMixerOpzioni {
  /** GET /stato del mixer; null se non risponde (si riprova al giro dopo). */
  leggi(): Promise<StatoMixer | null>
  controllo(): StatoControllo
  /** Riaccende la diretta autonoma nel mixer, senza brani. */
  riaccendiAutonoma(): Promise<boolean>
  /** Rimette un brano della diretta autonoma nel mixer. */
  riprendiAutonoma(): Promise<boolean>
  /** Diretta autonoma accesa ma senza brani: se ne prepara un altro al posto di quello che non si è aperto. */
  rifornisciAutonoma(): Promise<boolean>
  voce(nome: string): Promise<boolean>
  app(): Promise<boolean>
  /** Allarme (Telegram/email e pannello) con il sistema degli allarmi. */
  allarme(testo: string): void
  log(testo: string): void
}

export const MESSAGGIO_MIXER_RIAVVIATO = '🔁 Il mixer del server si è riavviato: ho rimesso in onda quello che c\'era'

const uguali = (a: StatoControllo, b: StatoControllo): boolean =>
  a.autonoma === b.autonoma && a.app === b.app && a.appDavvero === b.appDavvero && a.voci.join(',') === b.voci.join(',')

export class ControlloMixer {
  private readonly o: ControlloMixerOpzioni
  private inCorso = false
  /** Allarme già mandato per questo riavvio (si riarma quando tutto torna a posto). */
  private avvisato = false
  /** Diretta autonoma riaccesa dopo un riavvio, il brano non è ancora nel mixer. */
  private daRiempire = false
  /** Giri di fila in cui la diretta autonoma era accesa ma senza niente da suonare. */
  private giriVuoti = 0
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(o: ControlloMixerOpzioni) {
    this.o = o
  }

  avvia(ogniMs = 10_000): void {
    this.timer ??= setInterval(() => void this.controlla().catch((e: unknown) => this.o.log(`[mixer] controllo non riuscito: ${e instanceof Error ? e.message : String(e)}`)), ogniMs)
    this.timer.unref?.()
  }

  ferma(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Un giro di controllo (uno alla volta). */
  async controlla(): Promise<void> {
    if (this.inCorso) return
    this.inCorso = true
    try {
      await this.giro()
    } finally {
      this.inCorso = false
    }
  }

  private async giro(): Promise<void> {
    const prima = this.o.controllo()
    const mx = await this.o.leggi()
    if (!mx) return
    const c = this.o.controllo()
    if (!uguali(prima, c)) return

    const vociMixer = new Map(mx.voce ?? [])
    const autonomaPersa = c.autonoma && mx.autonoma === false
    const vociPerse = c.voci.filter((n) => vociMixer.get(n) === false)
    const appPersa = c.app && mx.app === true && mx.app_onda === false
    const perso: string[] = []
    if (autonomaPersa) perso.push('diretta autonoma')
    for (const v of vociPerse) perso.push(v === 'voce' ? 'microfono' : v)
    if (appPersa || (perso.length && c.app && !mx.app_onda)) perso.push('app Radio Esterna')

    if (!c.autonoma) this.daRiempire = false
    const inPausa = !!mx.esterna || !!mx.app_onda || c.appDavvero
    if (c.autonoma && mx.autonoma && mx.autonoma_pronta === false && !this.daRiempire && !inPausa) this.giriVuoti++
    else this.giriVuoti = 0
    if (this.giriVuoti >= 2) {
      this.giriVuoti = 0
      this.o.log('[mixer] diretta autonoma accesa ma senza niente da suonare (file rovinato o sparito?): preparo un altro brano')
      if (!(await this.o.rifornisciAutonoma())) this.daRiempire = true
    }
    if (!perso.length && !this.daRiempire) {
      this.avvisato = false
      return
    }

    if (perso.length) {
      this.o.log(`[mixer] lo stato del mixer non coincide con il controllo (spenti nel mixer: ${perso.join(', ')}): lo rimando`)
      if (!this.avvisato) {
        this.avvisato = true
        this.o.allarme(`${MESSAGGIO_MIXER_RIAVVIATO} (${perso.join(', ')}).`)
      }
      if (autonomaPersa) {
        if (await this.o.riaccendiAutonoma()) this.daRiempire = true
        else this.o.log('[mixer] la diretta autonoma non si riaccende: riprovo tra 10 secondi')
      }
      for (const v of vociPerse) if (!(await this.o.voce(v))) this.o.log(`[mixer] ${v}: il mixer non conferma IN ONDA, riprovo tra 10 secondi`)
      if (perso.includes('app Radio Esterna') && !(await this.o.app())) this.o.log('[mixer] app Radio Esterna: il mixer non conferma IN ONDA, riprovo tra 10 secondi')
    }

    // il brano della diretta autonoma: non durante un'esterna (la diretta autonoma è in pausa), un solo brano
    if (this.daRiempire) {
      if (inPausa) return
      if (await this.o.riprendiAutonoma()) {
        this.daRiempire = false
        this.o.log('[mixer] diretta autonoma: brano rimesso nel mixer')
      } else this.o.log('[mixer] diretta autonoma: il brano non entra nel mixer, riprovo tra 10 secondi')
    }
  }
}
