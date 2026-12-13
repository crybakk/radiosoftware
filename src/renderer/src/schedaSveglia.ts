/**
 * Scheda audio sospesa da Windows (risparmio energetico, RodeCaster ricollegato, uscita cambiata): la si risveglia
 * subito e, se non risponde, si riprova ogni pochi secondi finché non torna. Prima si provava una volta sola: il
 * 12/12/2026 la regia è rimasta muta più di 4 minuti perché quell'unico tentativo non è mai finito.
 */
export interface ContestoAudio {
  state: string
  resume(): Promise<void>
  addEventListener(ev: 'statechange', cb: () => void): void
  removeEventListener(ev: 'statechange', cb: () => void): void
}

export function tieniSveglia(ctx: ContestoAudio, log: (riga: string) => void, ogniMs = 3000, avvisoMs = 15_000, now: () => number = Date.now): () => void {
  let da: number | null = null
  let avvisato = false
  let timer: ReturnType<typeof setInterval> | null = null
  const prova = (): void => {
    // un tentativo che non finisce mai non deve impedire i successivi
    void ctx.resume().catch(() => undefined)
  }
  const ferma = (): void => {
    if (timer) clearInterval(timer)
    timer = null
  }
  const onState = (): void => {
    if (ctx.state === 'running') {
      if (da !== null) {
        const s = Math.round((now() - da) / 1000)
        log(`scheda audio di nuovo attiva${s >= 1 ? ` dopo ${s} secondi` : ''}`)
      }
      da = null
      avvisato = false
      ferma()
      return
    }
    log(`scheda audio: stato "${ctx.state}"`)
    if (ctx.state !== 'suspended' || timer) return
    da = now()
    prova()
    timer = setInterval(() => {
      if (ctx.state === 'running') return onState()
      if (ctx.state !== 'suspended') return ferma()
      const inizio = da ?? now()
      if (!avvisato && now() - inizio >= avvisoMs) {
        avvisato = true
        log(`la scheda audio non si risveglia da ${Math.round((now() - inizio) / 1000)} secondi: controlla che il RodeCaster sia acceso e collegato`)
      }
      prova()
    }, ogniMs)
  }
  ctx.addEventListener('statechange', onState)
  return () => {
    ferma()
    ctx.removeEventListener('statechange', onState)
  }
}
