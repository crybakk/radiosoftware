/**
 * Errori sfuggiti (scelta di cristian, 13/12/2026): un errore imprevisto non deve far cadere il controllo, che
 * tiene in piedi microfono, ospiti, Radio Esterna, registrazioni e diretta autonoma.
 *
 * - Promessa rifiutata senza nessuno che la gestisca (unhandledRejection): si scrive nel log e si va avanti.
 *   È sempre sicuro: la promessa è già finita, nessun codice è rimasto a metà.
 * - Eccezione sfuggita (uncaughtException): si scrive nel log e si va avanti, perché qui quasi sempre arriva da
 *   un timer o da un evento (un file, una connessione) e riguarda solo quell'operazione. Si riparte invece
 *   (uscita con errore: Docker riavvia il controllo in pochi secondi, "restart: unless-stopped") quando andare
 *   avanti non è sicuro:
 *   - durante l'avvio (il controllo sarebbe a metà: porte non aperte, dati non letti);
 *   - con la memoria o i file aperti finiti (ENOMEM, EMFILE, ENFILE): il processo non si riprende da solo;
 *   - con più di 5 errori in un minuto: qualcosa si ripete in continuazione e il processo non è più affidabile.
 *   Una registrazione in corso, dopo il riavvio, continua nella stessa puntata (vedi puntate.ts).
 */

export interface OpzioniErroriImprevisti {
  log: (testo: string, errore: unknown) => void
  esci: (codice: number) => void
  now?: () => number
  /** Errori in un minuto oltre i quali si riparte. */
  massimoAlMinuto?: number
}

const CODICI_GRAVI = new Set(['ENOMEM', 'EMFILE', 'ENFILE', 'ERR_OUT_OF_MEMORY'])

/** Decide se dopo un'eccezione sfuggita si può andare avanti; registra l'errore. */
export class ErroriImprevisti {
  private readonly o: OpzioniErroriImprevisti
  private avviato = false
  private recenti: number[] = []
  private uscita = false

  constructor(o: OpzioniErroriImprevisti) {
    this.o = o
  }

  /** Il controllo ha finito di partire (porte aperte): da qui in poi si va avanti dopo un errore. */
  pronto(): void {
    this.avviato = true
  }

  promessaNonGestita(motivo: unknown): void {
    this.o.log('[errore] promessa non gestita (il controllo va avanti)', motivo)
  }

  /** true = si va avanti, false = si riparte. */
  eccezione(err: unknown): boolean {
    const now = (this.o.now ?? Date.now)()
    this.recenti = this.recenti.filter((t) => now - t < 60_000)
    this.recenti.push(now)
    const codice = (err as { code?: unknown } | null)?.code
    let motivo = ''
    if (!this.avviato) motivo = 'durante l\'avvio'
    else if (typeof codice === 'string' && CODICI_GRAVI.has(codice)) motivo = `risorse del server finite (${codice})`
    else if (this.recenti.length > (this.o.massimoAlMinuto ?? 5)) motivo = `${this.recenti.length} errori nell'ultimo minuto`
    if (!motivo) {
      this.o.log('[errore] imprevisto (il controllo va avanti)', err)
      return true
    }
    this.o.log(`[errore] imprevisto ${motivo}: il controllo riparte`, err)
    if (!this.uscita) {
      this.uscita = true
      this.o.esci(1)
    }
    return false
  }

  /** Collega i due eventi del processo. */
  installa(proc: Pick<NodeJS.Process, 'on'> = process): void {
    proc.on('unhandledRejection', (motivo: unknown) => this.promessaNonGestita(motivo))
    proc.on('uncaughtException', (err: Error) => void this.eccezione(err))
  }
}
