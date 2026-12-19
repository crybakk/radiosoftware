/**
 * Quali dirette esterne sono in onda: BUTT/Larix (ingresso "esterna" di Liquidsoap) e l'app Radio Esterna
 * (IN ONDA / FUORI ONDA) sono due ingressi diversi e possono essere collegati insieme.
 *
 * 19/12/2026: LindoDJ era collegato con BUTT, RickyDJ è andato IN ONDA con l'app e poi LindoDJ ha chiuso BUTT.
 * Il server trattava i due ingressi come uno solo: la chiusura di BUTT ha "chiuso" tutta la diretta esterna
 * (allarme chiuso, riconoscimento dei brani fermato, titoli della regia sul sito) con RickyDJ ancora in onda.
 * Adesso la diretta esterna finisce solo quando non c'è più nessuno dei due.
 */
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
