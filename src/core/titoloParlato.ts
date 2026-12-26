/**
 * Titolo parlato dal lato regia: dopo 5 secondi senza brani in onda la regia lo dice al ponte, che manda
 * come titolo il programma in corso e il conduttore (o il nome della radio). Scelte di cristian, 24/11/2026.
 * Con un jingle, uno spot o un annuncio in onda da solo il titolo parlato va subito (richiesta di cristian, 26/12/2026).
 */

import type { TrackKind } from './types'

/** Secondi senza brani prima del titolo parlato. */
export const PARLATO_ATTESA_MS = 5000

export interface Timers {
  set: (cb: () => void, ms: number) => unknown
  clear: (t: unknown) => void
}

const realTimers: Timers = {
  set: (cb, ms) => setTimeout(cb, ms),
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>)
}

/** Cosa suona la regia: un brano (o notiziario, replica), solo jingle/spot/annunci, niente. */
export type InOnda = 'brano' | 'jingle' | 'niente'

/** I jingle della cartwall non contano (suonano sopra al brano); con un brano che sta ancora sfumando vale il brano. */
export function cosaSuona(onAir: { track: { kind: TrackKind } }[]): InOnda {
  if (!onAir.length) return 'niente'
  return onAir.every((o) => o.track.kind === 'jingle' || o.track.kind === 'spot') ? 'jingle' : 'brano'
}

/** Decide quando dire al ponte che non suona niente. */
export class SpokenTrigger {
  private timer: unknown = null
  private sent = false
  private waiting: InOnda | null = null

  constructor(
    private fire: () => Promise<boolean>,
    private delayMs = PARLATO_ATTESA_MS,
    private timers: Timers = realTimers
  ) {}

  /**
   * Da chiamare a ogni cambiamento dello stato della regia e a ogni segnale di vita (così, se il ponte non
   * rispondeva, si riprova).
   */
  update(inOnda: InOnda): void {
    if (inOnda === 'brano') {
      this.cancel()
      this.sent = false
      return
    }
    // un jingle partito durante i 5 secondi di attesa: si manda subito
    if (inOnda === 'jingle' && this.waiting === 'niente') this.cancel()
    if (this.sent || this.timer !== null) return
    this.waiting = inOnda
    this.timer = this.timers.set(() => {
      this.timer = null
      this.waiting = null
      this.sent = true
      void this.fire()
        .catch(() => false)
        .then((ok) => {
          if (!ok) this.sent = false
        })
    }, inOnda === 'jingle' ? 0 : this.delayMs)
  }

  cancel(): void {
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = null
    this.waiting = null
  }
}
