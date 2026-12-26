import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { riaggancia } from '../src/renderer/src/riaggancio'

describe('scheda audio che manca: si riprova da sola', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('RodeCaster acceso dopo la regia: si collega senza toccare niente, poi non riprova più', async () => {
    let acceso = false
    let prove = 0
    const esiti: string[] = []
    const r = riaggancia(
      async () => {
        prove++
        if (!acceso) throw new Error('non trovata')
      },
      { ok: () => esiti.push('ok'), errore: () => esiti.push('errore') }
    )
    await vi.advanceTimersByTimeAsync(11_000)
    expect(esiti).toEqual(['errore', 'errore', 'errore'])
    acceso = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(esiti.at(-1)).toBe('ok')
    const n = prove
    await vi.advanceTimersByTimeAsync(60_000)
    expect(prove).toBe(n)
    r.subito()
    await vi.advanceTimersByTimeAsync(0)
    expect(prove).toBe(n + 1)
    r.ferma()
  })

  it('mai due prove insieme; fermata non riprova e non dice più niente', async () => {
    let insieme = 0
    let massimo = 0
    const esiti: string[] = []
    const r = riaggancia(
      async () => {
        massimo = Math.max(massimo, ++insieme)
        await new Promise((ok) => setTimeout(ok, 1000))
        insieme--
        throw new Error('no')
      },
      { ok: () => esiti.push('ok'), errore: () => esiti.push('errore') }
    )
    r.subito()
    r.subito()
    await vi.advanceTimersByTimeAsync(2500)
    expect(massimo).toBe(1)
    r.ferma()
    const n = esiti.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(esiti.length).toBe(n)
    expect(insieme).toBe(0)
  })
})
