import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayoutEngine, START_LIMIT_SECONDS, withTimeout, type PlayoutHost } from '../src/core/playout'
import type { Track } from '../src/core/types'
import { FakeBackend, FakeClock, FakePlayer, makeTrack } from './helpers'

/**
 * Dicembre 2026: dopo un'ora circa la regia restava con i brani in coda, muta, e non rispondeva più a Play e Avanti.
 * Bastava che una sola attesa non finisse mai (il file che non parte, la scheda audio, il registro) per tenere fermo
 * il motore per sempre. Ora ogni attesa ha un tempo massimo e la regia va avanti da sola.
 */

const mai = <T>(): Promise<T> => new Promise<T>(() => {})

class HangingBackend extends FakeBackend {
  hangPaths = new Set<string>()
  createPlayer(track: Track, gainDb: number): FakePlayer {
    const p = super.createPlayer(track, gainDb)
    if (this.hangPaths.has(track.path)) p.start = () => mai<void>()
    return p
  }
}

function setup(host: Partial<PlayoutHost> = {}) {
  const pool = [1, 2, 3, 4, 5].map((i) => makeTrack({ cueIn: 1, mixPoint: 20, cueOut: 24, duration: 25, artist: `A${i}` }))
  const clock = new FakeClock()
  const backend = new HangingBackend(clock)
  const warnings: string[] = []
  let i = 0
  const h: PlayoutHost = {
    fillQueue: async (_u, count) => Array.from({ length: count }, () => pool[i++ % pool.length]),
    logStart: async () => 1,
    logEnd: async () => {},
    expandEvent: async () => [],
    warn: (t) => warnings.push(t),
    ...host
  }
  const engine = new PlayoutEngine(backend, h, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 3 }, clock.now)
  return { pool, clock, backend, engine, warnings }
}

/** Fa passare il tempo dei timer finti finché la promessa non finisce. */
async function finche(p: Promise<unknown>, seconds: number): Promise<void> {
  let done = false
  void p.finally(() => (done = true))
  for (let s = 0; s < seconds && !done; s++) await vi.advanceTimersByTimeAsync(1000)
  expect(done).toBe(true)
}

describe('la regia non resta bloccata', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('withTimeout rifiuta quando la promessa non finisce mai', async () => {
    const p = withTimeout(mai(), 5000, 'prova')
    const check = expect(p).rejects.toThrow('prova')
    await vi.advanceTimersByTimeAsync(5000)
    await check
  })

  it('un brano che non parte mai viene saltato e va in onda il successivo', async () => {
    const { pool, backend, engine, warnings } = setup()
    backend.hangPaths.add(pool[0].path)
    engine.enqueue(pool[0])
    engine.enqueue(pool[1])
    await finche(engine.play(), START_LIMIT_SECONDS + 5)
    expect(engine.snapshot().onAir[0].track.id).toBe(pool[1].id)
    expect(backend.players[0].stopped).toBe(true)
    expect(warnings.join(' ')).toContain('non è partito in tempo')
  })

  it('dopo un brano bloccato Play e Avanti rispondono di nuovo', async () => {
    const { pool, backend, engine } = setup()
    backend.hangPaths.add(pool[0].path)
    engine.enqueue(pool[0])
    const primo = engine.play()
    // Play premuto mentre il primo è appeso: non fa nulla finché non scade il tempo
    engine.enqueue(pool[2])
    await finche(primo, START_LIMIT_SECONDS + 5)
    await finche(engine.next(), 5)
    expect(engine.snapshot().onAir.map((o) => o.track.id)).toContain(pool[2].id)
  })

  it('in automatico, se la scelta dei brani non risponde, il motore riprende', async () => {
    let calls = 0
    const { engine, warnings } = setup({
      fillQueue: async () => {
        calls++
        return mai<Track[]>()
      }
    })
    engine.setMode('auto')
    await finche(engine.tick(), 30)
    expect(warnings.join(' ')).toContain('riempimento della coda')
    await finche(engine.tick(), 30)
    expect(calls).toBe(2)
  })

  it('il registro di trasmissione che non risponde non ferma il brano', async () => {
    const { pool, engine } = setup({ logStart: () => mai<number>() })
    engine.enqueue(pool[0])
    await finche(engine.play(), 10)
    expect(engine.snapshot().onAir[0].track.id).toBe(pool[0].id)
  })
})

describe('il prossimo brano si prepara prima', () => {
  it('un minuto prima del cambio il file del prossimo brano viene letto, una volta sola', async () => {
    const lunghi = [1, 2, 3].map((i) => makeTrack({ cueIn: 0, mixPoint: 180, cueOut: 190, duration: 200, artist: `L${i}` }))
    const clock = new FakeClock()
    const backend = new FakeBackend(clock)
    const preparati: number[] = []
    const engine = new PlayoutEngine(
      backend,
      {
        fillQueue: async () => [],
        logStart: async () => 1,
        logEnd: async () => {},
        expandEvent: async () => [],
        prepare: (t) => preparati.push(t.id)
      },
      { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 },
      clock.now
    )
    engine.enqueue(lunghi[0])
    engine.enqueue(lunghi[1])
    await engine.play()
    const run = async (s: number): Promise<void> => {
      for (let t = 0; t < s; t += 1) {
        clock.advance(1)
        backend.settle()
        await engine.tick()
      }
    }
    await run(100)
    expect(preparati).toEqual([])
    await run(30) // a 130 s: mancano 50 s al punto di mix
    expect(preparati).toEqual([lunghi[1].id])
    await run(20)
    expect(preparati).toEqual([lunghi[1].id])
  })
})
