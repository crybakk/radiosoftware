import { describe, expect, it } from 'vitest'
import { cosaSuona, SpokenTrigger, type Timers } from '../src/core/titoloParlato'

function fakeTimers() {
  let next: { cb: () => void; ms: number } | null = null
  const timers: Timers = {
    set: (cb, ms) => (next = { cb, ms }),
    clear: () => (next = null)
  }
  return { timers, fire: () => { const n = next; next = null; n?.cb() }, pending: () => next }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('SpokenTrigger (regia)', () => {
  it('dopo 5 secondi senza brani lo dice al ponte, una volta sola', async () => {
    const t = fakeTimers()
    let n = 0
    const tr = new SpokenTrigger(async () => (n++, true), 5000, t.timers)
    tr.update('niente')
    expect(t.pending()?.ms).toBe(5000)
    t.fire()
    await flush()
    expect(n).toBe(1)
    tr.update('niente')
    expect(t.pending()).toBeNull()
  })
  it('un brano che parte prima dei 5 secondi lo annulla', async () => {
    const t = fakeTimers()
    let n = 0
    const tr = new SpokenTrigger(async () => (n++, true), 5000, t.timers)
    tr.update('niente')
    tr.update('brano')
    expect(t.pending()).toBeNull()
    // finito il brano si ricomincia
    tr.update('niente')
    t.fire()
    await flush()
    expect(n).toBe(1)
  })
  it('se il ponte non risponde si riprova al prossimo aggiornamento', async () => {
    const t = fakeTimers()
    let n = 0
    const tr = new SpokenTrigger(async () => {
      n++
      if (n === 1) throw new Error('ponte giù')
      return true
    }, 5000, t.timers)
    tr.update('niente')
    t.fire()
    await flush()
    tr.update('niente')
    t.fire()
    await flush()
    expect(n).toBe(2)
  })

  it('jingle, spot e annunci: il titolo parlato va subito, una volta sola, e dopo il brano dopo si ricomincia', async () => {
    const t = fakeTimers()
    let n = 0
    const tr = new SpokenTrigger(async () => (n++, true), 5000, t.timers)
    tr.update('brano')
    tr.update('jingle')
    expect(t.pending()?.ms).toBe(0)
    t.fire()
    await flush()
    // secondo jingle attaccato: già mandato
    tr.update('niente')
    tr.update('jingle')
    expect(t.pending()).toBeNull()
    tr.update('brano')
    tr.update('niente')
    expect(t.pending()?.ms).toBe(5000)
    tr.update('jingle')
    expect(t.pending()?.ms).toBe(0)
    t.fire()
    await flush()
    expect(n).toBe(2)
  })
  it('cosa suona: un brano che sfuma sotto al jingle conta ancora come brano', () => {
    const o = (kind: 'music' | 'jingle' | 'spot' | 'news') => ({ track: { kind } })
    expect(cosaSuona([])).toBe('niente')
    expect(cosaSuona([o('jingle')])).toBe('jingle')
    expect(cosaSuona([o('spot'), o('jingle')])).toBe('jingle')
    expect(cosaSuona([o('music'), o('jingle')])).toBe('brano')
    expect(cosaSuona([o('news')])).toBe('brano')
  })
})
