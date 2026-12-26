// Player dei file del computer (renderer/src/lettore.ts) con un Web Audio finto: comandi uno sopra l'altro.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

class Nodo {
  gain = { value: 1, setTargetAtTime: () => {}, cancelScheduledValues: () => {}, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }
  fftSize = 0
  stream = {}
  connect(): void {}
  disconnect(): void {}
}
const ctx = {
  state: 'running',
  currentTime: 0,
  createGain: () => new Nodo(),
  createAnalyser: () => new Nodo(),
  createMediaElementSource: () => new Nodo(),
  createMediaStreamDestination: () => new Nodo(),
  resume: async () => {}
}
class FintoAudio {
  static tutti: FintoAudio[] = []
  paused = true
  src = ''
  currentTime = 0
  duration = 60
  ascolti = new Map<string, () => void>()
  constructor() {
    FintoAudio.tutti.push(this)
  }
  play = async (): Promise<void> => {
    this.paused = false
  }
  pause(): void {
    this.paused = true
  }
  removeAttribute(): void {
    this.src = ''
  }
  load(): void {}
  addEventListener(e: string, f: () => void): void {
    this.ascolti.set(e, f)
  }
}
const leggiBrano = vi.fn(async (_id: string) => new ArrayBuffer(1))

beforeAll(() => {
  vi.stubGlobal('window', { esterna: { leggiBrano: (id: string) => leggiBrano(id) } })
  vi.stubGlobal('Audio', FintoAudio)
})
afterAll(() => {
  vi.unstubAllGlobals()
})
beforeEach(() => {
  FintoAudio.tutti = []
  leggiBrano.mockImplementation(async () => new ArrayBuffer(1))
})

async function nuovo() {
  const { Lettore } = await import('../renderer/src/lettore')
  const l = new Lettore(ctx as never, new Nodo() as never, new Nodo() as never)
  const finiti: string[] = []
  l.onFine = (id) => finiti.push(id)
  // il primo elemento audio creato è quello che suona
  const el = FintoAudio.tutti[0]
  return { l, el, finiti }
}

describe('Radio Esterna: player', () => {
  it('"Ferma" premuto proprio sulla fine del brano: non parte il successivo', async () => {
    const { l, el, finiti } = await nuovo()
    await l.suona('a')
    expect(l.stato().suona).toBe(true)
    l.ferma()
    el.ascolti.get('ended')!()
    expect(finiti).toEqual([])
    // fine normale: si avvisa
    await l.suona('b')
    el.ascolti.get('ended')!()
    expect(finiti).toEqual(['b'])
  })

  it('file rovinato a metà: il brano conta come finito, con il motivo', async () => {
    const { l, el, finiti } = await nuovo()
    await l.suona('a')
    el.ascolti.get('error')!()
    expect(finiti).toEqual(['a'])
    expect(l.stato()).toMatchObject({ suona: false, errore: expect.stringMatching(/rovinato/) })
  })

  it('due brani scelti di fila: suona solo il secondo, anche se il primo finisce di caricare dopo', async () => {
    const { l } = await nuovo()
    let primo!: (b: ArrayBuffer) => void
    leggiBrano.mockImplementationOnce(() => new Promise((r) => (primo = r)))
    const a = l.suona('a')
    await l.suona('b')
    primo(new ArrayBuffer(1))
    await a
    expect(l.stato()).toMatchObject({ id: 'b', suona: true })
  })
})
