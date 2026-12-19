/**
 * Quali dirette esterne sono in onda: BUTT/Larix (ingresso "esterna" di Liquidsoap) e l'app Radio Esterna
 * (IN ONDA / FUORI ONDA) sono due ingressi diversi e possono essere collegati insieme.
 *
 * 19/12/2026: LindoDJ era collegato con BUTT, RickyDJ è andato IN ONDA con l'app e poi LindoDJ ha chiuso BUTT.
 * Il server trattava i due ingressi come uno solo: la chiusura di BUTT ha "chiuso" tutta la diretta esterna
 * (allarme chiuso, riconoscimento dei brani fermato, titoli della regia sul sito) con RickyDJ ancora in onda.
 * Adesso la diretta esterna finisce solo quando non c'è più nessuno dei due.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

export type IngressoEsterna = 'butt' | 'app'

export interface CambioEsterne {
  /** Prima nessuna esterna, adesso sì: "esterna_collegata". */
  iniziata: boolean
  /** Prima c'era un'esterna, adesso nessuna: "esterna_scollegata". */
  finita: boolean
  /** Chi è in onda adesso (null se nessuno o se non ha nome). */
  dj: string | null
  /** Ingresso che si sente adesso (l'app ha la precedenza su BUTT, come nel mixer), null se nessuno. */
  inOnda: IngressoEsterna | null
}

export class EsterneInOnda {
  private readonly attivi = new Map<IngressoEsterna, string | null>()

  /** Un ingresso è andato in onda (on) o non lo è più. */
  cambia(chi: IngressoEsterna, on: boolean, dj: string | null = null): CambioEsterne {
    const prima = this.attivi.size > 0
    if (on) this.attivi.set(chi, dj || null)
    else this.attivi.delete(chi)
    const dopo = this.attivi.size > 0
    const inOnda = this.inOnda()
    return { iniziata: !prima && dopo, finita: prima && !dopo, dj: inOnda ? (this.attivi.get(inOnda) ?? null) : null, inOnda }
  }

  attiva(chi?: IngressoEsterna): boolean {
    return chi ? this.attivi.has(chi) : this.attivi.size > 0
  }

  /** L'app in onda copre BUTT (nel mixer viene prima). */
  inOnda(): IngressoEsterna | null {
    if (this.attivi.has('app')) return 'app'
    if (this.attivi.has('butt')) return 'butt'
    return null
  }
}

/** Periodo con una diretta esterna in onda (ms); `to` null = ancora in onda. */
export interface PeriodoEsterna {
  from: number
  to: number | null
}

const CONSERVA_MS = 14 * 24 * 3600_000

/**
 * Quando c'è stata una diretta esterna in onda (ultime 2 settimane, salvato su file).
 * Serve alle puntate dei programmi dallo studio: se nel programma c'era un'esterna, il file della regia
 * non è quello andato in onda (19/12/2026, cristian: "non è veritiera quella della regia").
 */
export class StoricoEsterne {
  private periodi: PeriodoEsterna[] = []
  private readonly file: string | null
  private readonly now: () => number

  constructor(file: string | null, now: () => number = () => Date.now()) {
    this.file = file
    this.now = now
    if (file && existsSync(file)) {
      try {
        const v = JSON.parse(readFileSync(file, 'utf8')) as unknown
        if (Array.isArray(v)) {
          this.periodi = v.filter(
            (p): p is PeriodoEsterna =>
              !!p && typeof (p as PeriodoEsterna).from === 'number' && ((p as PeriodoEsterna).to === null || typeof (p as PeriodoEsterna).to === 'number')
          )
        }
      } catch {
        // file rovinato: si riparte
      }
    }
    // rimasto aperto da prima di un riavvio: si chiude adesso (se l'esterna c'è ancora si riapre subito)
    const aperto = this.periodi.find((p) => p.to === null)
    if (aperto) {
      aperto.to = this.now()
      this.salva()
    }
  }

  inizio(): void {
    if (this.periodi.some((p) => p.to === null)) return
    this.periodi.push({ from: this.now(), to: null })
    this.salva()
  }

  fine(): void {
    const aperto = this.periodi.find((p) => p.to === null)
    if (!aperto) return
    aperto.to = this.now()
    this.salva()
  }

  /** C'è stata un'esterna in onda tra `from` e `to` (ms)? */
  cera(from: number, to: number): boolean {
    const adesso = this.now()
    return this.periodi.some((p) => p.from < to && (p.to ?? adesso) > from)
  }

  private salva(): void {
    const limite = this.now() - CONSERVA_MS
    this.periodi = this.periodi.filter((p) => p.to === null || p.to >= limite)
    if (!this.file) return
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.periodi))
      renameSync(`${this.file}.tmp`, this.file)
    } catch {
      // disco pieno o non scrivibile: resta in memoria
    }
  }
}
