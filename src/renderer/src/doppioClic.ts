// Doppio clic sulle righe degli elenchi della pagina In onda (richiesta di cristian, 14/12/2026, come RadioDJ):
// in coda = va in onda subito, nel selettore a destra = va in coda. I clic sui pulsanti della riga non contano.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'

/** Vero se il doppio clic è caduto su un pulsante, un campo o un link della riga (che hanno già la loro azione). */
export function suUnComando(target: EventTarget | null): boolean {
  const el = target as { closest?: (s: string) => unknown } | null
  return !!el?.closest?.('button, input, select, textarea, a, label')
}

/**
 * Per i pulsanti che agiscono subito sulla messa in onda: il secondo clic di un doppio clic non conta (AVANTI saltava due
 * brani, "+ Coda" metteva il brano due volte). Vale anche per la tastiera, dove i clic non si contano (detail 0).
 */
export const clicSingolo =
  (azione: () => void) =>
  (e: { detail: number }): void => {
    if (e.detail < 2) azione()
  }

/**
 * Gestore del doppio clic su una riga con un breve segno che l'azione è avvenuta (la riga si illumina per un attimo):
 * chi non è esperto deve vedere che il doppio clic ha funzionato.
 */
export function useDoppioClic<K extends string | number>(azione: (chiave: K) => void): {
  fatto: K | null
  gestore: (chiave: K) => (e: MouseEvent) => void
} {
  const [fatto, setFatto] = useState<K | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const gestore = useCallback(
    (chiave: K) => (e: MouseEvent) => {
      if (suUnComando(e.target)) return
      // niente testo selezionato dal doppio clic
      window.getSelection?.()?.removeAllRanges()
      azione(chiave)
      setFatto(chiave)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setFatto(null), 900)
    },
    [azione]
  )
  return { fatto, gestore }
}
