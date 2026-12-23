/**
 * Cosa suona adesso la radio e quando finisce: serve all'app Radio Esterna per andare in onda alla fine del brano
 * invece che subito (richiesta di cristian, 23/12/2026).
 *
 * I tempi sono quelli del mixer del server (Liquidsoap), cioè quando il suono passa di lì:
 *   - diretta autonoma e musica di riserva le suona il server, quindi si sa già;
 *   - la regia manda il suo stato ogni secondo, ma lo stato arriva prima dell'audio (che passa dal buffer SRT):
 *     al tempo che manca si aggiunge quel ritardo.
 */
import type { RemoteState } from './protocol.ts'

export interface InCorso {
  /** Cambia a ogni brano (anche se lo stesso brano riparte). */
  chiave: string
  titolo: string
  /** Quando finisce, nel mixer (ms); null se non si sa. */
  finisce: number | null
  /** Quanto dopo la notizia di un cambio di brano il cambio si sente nel mixer (ms). */
  ritardo: number
}

/** Ritardo del collegamento SRT se la regia non lo dice (regie vecchie): il valore di base della regia. */
export const RITARDO_SRT_MS = 2000
/**
 * Quello che si aggiunge al ritardo SRT: codifica in regia e buffer del ponte (SRT_RIEMPIMENTO_SECONDI). Misurato con
 * Liquidsoap 2.3.3 il 23/12/2026: 1,1 secondi, con SRT a 2 e a 4 secondi.
 */
const RITARDO_PONTE_MS = 1100
/** Stato della regia più vecchio di così: non si sa più cosa suona. */
const STATO_VECCHIO_MS = 6000

export const titoloBrano = (artist: string, title: string): string => (artist && title ? `${artist} – ${title}` : title || artist)

/** Fine del brano in onda dalla regia, dagli stati che manda (arrivano a scatti: vale la stima più precisa). */
export class BranoRegia {
  private cur: InCorso | null = null
  private id: number | null = null
  private n = 0
  private visto = -Infinity

  stato(s: RemoteState, now: number): void {
    this.visto = now
    const a = s.onAir
    if (!a) {
      this.cur = null
      this.id = null
      return
    }
    const srt = Number.isFinite(s.ritardoAudio) && s.ritardoAudio! >= 0 ? Math.min(10, s.ritardoAudio!) * 1000 : RITARDO_SRT_MS
    const ritardo = srt + RITARDO_PONTE_MS
    const nota = Number(a.duration) > 0 && Number.isFinite(a.remaining)
    const stima = nota ? now + Math.max(0, a.remaining) * 1000 + ritardo : null
    let finisce = stima
    const prima = this.cur?.finisce ?? null
    if (this.cur && a.id === this.id) {
      // un messaggio in ritardo sposta la stima in avanti, mai indietro: vale la più vicina. Molto più avanti = il
      // brano è ripartito o è stato fermato e ripreso
      if (stima !== null && prima !== null && stima - prima < 3000) finisce = Math.min(prima, stima)
    } else this.n++
    this.id = a.id
    this.cur = { chiave: `regia:${this.n}`, titolo: titoloBrano(a.artist, a.title), finisce, ritardo }
  }

  /** null = la regia non sta suonando niente; undefined = non si sa (stato che non arriva più). */
  adesso(now: number): InCorso | null | undefined {
    return now - this.visto > STATO_VECCHIO_MS ? undefined : this.cur
  }
}

/** Cosa si sente adesso: stesso ordine di precedenza del mixer (esterna, diretta autonoma, regia, riserva). */
export function inCorsoAdesso(s: {
  /** BUTT/Larix in onda: non si sa quando finisce quello che sta suonando. */
  altraEsterna: boolean
  autonomaAttiva: boolean
  autonoma: InCorso | null
  /** L'audio della regia arriva al mixer. */
  studio: boolean
  regia: InCorso | null | undefined
  riserva: InCorso | null
  now: number
}): InCorso | null | undefined {
  if (s.altraEsterna) return undefined
  const c = s.autonomaAttiva ? s.autonoma : s.studio ? s.regia : s.riserva
  // già finito secondo i conti (per esempio un brano messo in pausa da un'altra esterna): non si sa più
  if (c && c.finisce !== null && c.finisce + 2000 < s.now) return { ...c, finisce: null }
  return c
}
