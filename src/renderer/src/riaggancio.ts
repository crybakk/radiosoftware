/**
 * Una scheda audio che non c'è (RodeCaster spento, staccato o acceso dopo la regia) si riprova da sola finché non
 * torna. Prima si provava una volta sola: l'audio per il server restava muto, e l'uscita restava sulla scheda di
 * Windows, finché non si toccavano le impostazioni o si riapriva la regia.
 */
export interface Riaggancio {
  /** Si riprova subito (scheda staccata, elenco delle schede cambiato). */
  subito(): void
  ferma(): void
}

export function riaggancia(apri: () => Promise<void>, esito: { ok(): void; errore(e: unknown): void }, ogniMs = 5000): Riaggancio {
  let timer: ReturnType<typeof setTimeout> | null = null
  let fermo = false
  let inCorso = false
  let ancora = false
  const prova = (): void => {
    if (fermo) return
    if (inCorso) {
      ancora = true
      return
    }
    if (timer) clearTimeout(timer)
    timer = null
    inCorso = true
    ancora = false
    void apri()
      .then(
        () => {
          if (!fermo) esito.ok()
        },
        (e: unknown) => {
          if (fermo) return
          esito.errore(e)
          timer = setTimeout(prova, ogniMs)
        }
      )
      .finally(() => {
        inCorso = false
        if (ancora) prova()
      })
  }
  prova()
  return {
    subito: prova,
    ferma: () => {
      fermo = true
      if (timer) clearTimeout(timer)
    }
  }
}
