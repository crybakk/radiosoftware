import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Collegamento, RIENTRO_MAX_MS } from './collegamento'

type Cb = (...a: any[]) => void
class FintoWs {
  readyState = 0
  bufferedAmount = 0
  inviati: any[] = []
  private cb = new Map<string, Cb[]>()
  send(d: string): void {
    this.inviati.push(JSON.parse(d))
  }
  close(): void {
    this.readyState = 3
  }
  terminate(): void {
    this.readyState = 3
  }
  ping(): void {
    this.emetti('pong')
  }
  on(ev: string, cb: Cb): void {
    this.cb.set(ev, [...(this.cb.get(ev) ?? []), cb])
  }
  emetti(ev: string, ...a: unknown[]): void {
    for (const f of this.cb.get(ev) ?? []) f(...a)
  }
  apri(): void {
    this.readyState = 1
    this.emetti('open')
  }
  cade(): void {
    this.readyState = 3
    this.emetti('close', 1006, Buffer.from(''))
  }
  arriva(m: unknown): void {
    this.emetti('message', Buffer.from(JSON.stringify(m)), false)
  }
  stato(s: object): void {
    this.arriva({ t: 'stato', stato: { inOnda: false, attesa: null, ...s }, regia: true })
  }
}

describe('Radio Esterna: in onda alla fine del brano (23/12/2026)', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 0 }))
  afterEach(() => vi.useRealTimers())

  function setup() {
    const ws: FintoWs[] = []
    let entrati = 0
    const c = new Collegamento({ riavviaInvio: () => {}, onStato: () => {}, onEntrato: () => entrati++, ws: () => (ws.push(new FintoWs()), ws.at(-1)! as never) })
    c.avvia('https://radio.example', 'tok')
    ws[0].apri()
    const ricollega = (dopo = 60_000): FintoWs => {
      ws.at(-1)!.cade()
      vi.advanceTimersByTime(dopo)
      ws.at(-1)!.apri()
      return ws.at(-1)!
    }
    return { c, ws, entrati: () => entrati, ricollega }
  }

  it('entrata da sola: da lì, se cade la rete, rientra in onda', () => {
    const t = setup()
    t.ws[0].arriva({ t: 'in-corso', brano: { titolo: 'Uno', tra: 30 } })
    expect(t.c.stato().brano).toEqual({ titolo: 'Uno', alle: 30_000 })
    t.c.ondaFine(true)
    expect(t.ws[0].inviati.at(-1)).toEqual({ t: 'onda-fine', on: true })
    t.ws[0].stato({ attesa: { titolo: 'Uno', tra: 30 } })
    expect(t.c.stato().attesa).toEqual({ titolo: 'Uno', alle: 30_000 })
    expect(t.entrati()).toBe(0)
    t.ws[0].stato({ inOnda: true })
    t.ws[0].stato({ inOnda: true })
    expect(t.entrati()).toBe(1)
    expect(t.c.stato().attesa).toBeNull()
    expect(t.ricollega().inviati[0]).toMatchObject({ t: 'hello', inOnda: true, attesa: false })
  })

  it('rete caduta mentre aspetta: al ritorno aspetta ancora, ma non dopo 10 minuti', () => {
    const t = setup()
    t.c.ondaFine(true)
    t.ws[0].stato({ attesa: { titolo: 'Uno', tra: 30 } })
    const w = t.ricollega()
    expect(w.inviati[0]).toMatchObject({ inOnda: false, attesa: true })
    // il primo stato dopo il ritorno può non avere ancora l'attesa
    w.stato({})
    w.stato({ attesa: { titolo: 'Uno', tra: 10 } })
    const x = t.ricollega(1000)
    expect(x.inviati[0]).toMatchObject({ attesa: true })
    x.cade()
    vi.setSystemTime(Date.now() + RIENTRO_MAX_MS + 1000)
    vi.advanceTimersByTime(10_000)
    t.ws.at(-1)!.apri()
    expect(t.ws.at(-1)!.inviati[0]).toMatchObject({ inOnda: false, attesa: false })
  })

  it('annullata, anche con la rete caduta: al ritorno non aspetta più', () => {
    const t = setup()
    t.c.ondaFine(true)
    t.ws[0].stato({ attesa: { titolo: 'Uno', tra: 30 } })
    t.ws[0].cade()
    t.c.ondaFine(false)
    expect(t.c.stato().attesa).toBeNull()
    vi.advanceTimersByTime(5000)
    t.ws.at(-1)!.apri()
    expect(t.ws.at(-1)!.inviati[0]).toMatchObject({ inOnda: false, attesa: false })
    // un IN ONDA normale non conta come entrata a fine brano
    t.c.onda(true)
    t.ws.at(-1)!.stato({ inOnda: true })
    expect(t.entrati()).toBe(0)
  })

  it('senza collegamento non si può chiedere; server vecchio: nessun brano proposto', () => {
    const t = setup()
    t.ws[0].arriva({ t: 'stato', stato: { inOnda: false }, regia: true })
    expect(t.c.stato()).toMatchObject({ brano: null, attesa: null })
    t.ws[0].cade()
    expect(() => t.c.ondaFine(true)).toThrow('Non sei collegato')
  })
})
