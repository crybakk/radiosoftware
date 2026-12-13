import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APERTURA_MAX_MS, Collegamento, type WsFactory } from './collegamento'
import type { StatoServer } from '../shared/api'

type Cb = (...a: never[]) => void

class FintoWs {
  readyState = 0
  bufferedAmount = 0
  terminato = false
  private cb = new Map<string, Cb[]>()
  send(): void {}
  close(): void {
    this.terminate()
  }
  terminate(): void {
    if (this.readyState === 3) return
    this.terminato = true
    this.readyState = 3
    // come la libreria "ws": errore e poi chiusura
    queueMicrotask(() => {
      this.emetti('error', new Error('WebSocket was closed before the connection was established'))
      this.emetti('close', 1006, Buffer.from(''))
    })
  }
  ping(): void {
    queueMicrotask(() => this.emetti('pong'))
  }
  on(ev: string, cb: Cb): void {
    this.cb.set(ev, [...(this.cb.get(ev) ?? []), cb])
  }
  emetti(ev: string, ...a: unknown[]): void {
    for (const f of this.cb.get(ev) ?? []) (f as (...x: unknown[]) => void)(...a)
  }
  apri(): void {
    this.readyState = 1
    this.emetti('open')
  }
}

describe('Radio Esterna: collegamento che resta appeso', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('se il server non risponde mai, dopo il tempo massimo si chiude e si riprova da soli', async () => {
    const aperti: FintoWs[] = []
    const ws: WsFactory = () => {
      const w = new FintoWs()
      aperti.push(w)
      return w
    }
    const stati: StatoServer[] = []
    const c = new Collegamento({ riavviaInvio: () => {}, onStato: (s) => stati.push(s), ws })
    c.avvia('https://radio.example', 'tok')
    expect(aperti).toHaveLength(1)
    expect(c.stato().collegamento).toBe('collegamento')
    // la richiesta resta appesa: niente "open", niente errore
    await vi.advanceTimersByTimeAsync(APERTURA_MAX_MS + 10)
    expect(aperti[0].terminato).toBe(true)
    expect(c.stato().collegamento).toBe('errore')
    expect(c.stato().messaggio).toMatch(/Riprovo da solo/)
    // si riprova da soli (dopo 1 secondo al primo tentativo)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(aperti).toHaveLength(2)
    aperti[1].apri()
    expect(c.stato().collegamento).toBe('collegato')
    // collegato: il limite di apertura non deve più chiudere niente
    await vi.advanceTimersByTimeAsync(APERTURA_MAX_MS * 2)
    expect(aperti[1].terminato).toBe(false)
    c.ferma()
  })

  it('"ferma" durante l\'apertura cancella anche il limite', async () => {
    const aperti: FintoWs[] = []
    const c = new Collegamento({
      riavviaInvio: () => {},
      onStato: () => {},
      ws: () => {
        const w = new FintoWs()
        aperti.push(w)
        return w
      }
    })
    c.avvia('https://radio.example', 'tok')
    c.ferma()
    await vi.advanceTimersByTimeAsync(APERTURA_MAX_MS * 3)
    expect(aperti).toHaveLength(1)
    expect(c.stato().collegamento).toBe('scollegato')
  })
})
