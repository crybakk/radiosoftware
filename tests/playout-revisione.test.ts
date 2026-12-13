import { describe, expect, it } from 'vitest'
import type { MixPlan } from '../src/core/djMix'
import { PlayoutEngine, type PlayoutHost } from '../src/core/playout'
import type { Track } from '../src/core/types'
import { FakeBackend, FakeClock, FakePlayer, makeTrack } from './helpers'

/** Brano a 124 BPM analizzato per il Mix DJ. */
function djTrack(): Track {
  const bar = (4 * 60) / 124
  const end = 1 + 96 * bar
  return makeTrack({
    cueIn: 0.5,
    cueOut: end,
    duration: end + 1,
    mixPoint: end - 5,
    dj: { bpm: 124, firstDownbeat: 1, gridConfidence: 0.98, key: '8A', energy: 7, introEnd: 1 + 16 * bar, outroStart: 1 + 80 * bar }
  })
}

class FailingMixBackend extends FakeBackend {
  async startMix(_from: FakePlayer, _to: FakePlayer, _plan: MixPlan): Promise<void> {
    // come la regia vera quando non fa in tempo ad agganciare il battito: il brano che entra non viene mai aperto
    throw new Error('troppo tardi per agganciare il battito')
  }
}

function host(over: Partial<PlayoutHost> = {}): PlayoutHost {
  return { fillQueue: async () => [], logStart: async () => 1, logEnd: async () => {}, expandEvent: async () => [], ...over }
}

describe('revisione del motore di messa in onda', () => {
  it('un Mix DJ non riuscito libera il lettore del brano che doveva entrare', async () => {
    const clock = new FakeClock()
    const backend = new FailingMixBackend(clock)
    const engine = new PlayoutEngine(backend, host(), { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 }, clock.now)
    const a = djTrack()
    engine.enqueue(a)
    engine.enqueue(djTrack())
    await engine.play()
    engine.setDjOnce(true)
    for (let t = 0; t < a.mixPoint; t += 0.25) {
      clock.advance(0.25)
      await engine.tick()
    }
    // il primo tentativo (Mix DJ) è fallito: il suo lettore deve essere fermato, non lasciato aperto
    expect(backend.players[1].startedAt).toBeNull()
    expect(backend.players[1].stopped).toBe(true)
  })

  it('in automatico, coda vuota al punto di mix: appena si riempie il brano dopo entra con la sfumatura, non a canzone finita', async () => {
    const clock = new FakeClock()
    const backend = new FakeBackend(clock)
    let pronta = false
    const pool = [2, 3, 4].map((i) => makeTrack({ cueIn: 1, mixPoint: 20, cueOut: 24, duration: 25, artist: `P${i}` }))
    const engine = new PlayoutEngine(
      backend,
      host({ fillQueue: async (_u, n) => (pronta ? pool.slice(0, n) : []) }),
      { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 2 },
      clock.now
    )
    engine.enqueue(makeTrack({ cueIn: 1, mixPoint: 20, cueOut: 24, duration: 25 }))
    engine.setMode('auto')
    const run = async (s: number): Promise<void> => {
      for (let t = 0; t < s; t += 0.25) {
        clock.advance(0.25)
        backend.settle()
        await engine.tick()
      }
    }
    await run(20.5) // oltre il punto di mix, coda vuota
    expect(backend.players).toHaveLength(1)
    pronta = true
    await run(1) // la coda si riempie un attimo dopo, il brano in onda non è ancora finito
    expect(backend.players).toHaveLength(2)
    expect(backend.players[0].fadingFor).toBeGreaterThan(1)
  })

  it('in manuale oltre il punto di mix, passando in automatico prima della fine il cambio è incrociato', async () => {
    const clock = new FakeClock()
    const backend = new FakeBackend(clock)
    const engine = new PlayoutEngine(backend, host(), { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 }, clock.now)
    engine.enqueue(makeTrack({ cueIn: 1, mixPoint: 20, cueOut: 24, duration: 25 }))
    engine.enqueue(makeTrack({ cueIn: 1, mixPoint: 20, cueOut: 24, duration: 25 }))
    await engine.play()
    for (let t = 0; t < 21; t += 0.25) {
      clock.advance(0.25)
      backend.settle()
      await engine.tick()
    }
    expect(backend.players).toHaveLength(1)
    engine.setMode('auto')
    clock.advance(0.25)
    await engine.tick()
    expect(backend.players).toHaveLength(2)
    expect(backend.players[0].fadingFor).toBeGreaterThan(1)
  })

  it('un brano che finisce mentre il registro scrive ancora l\'inizio ha comunque la sua fine nel registro', async () => {
    const clock = new FakeClock()
    const backend = new FakeBackend(clock)
    let resolveStart: (id: number) => void = () => {}
    const ends: number[] = []
    const engine = new PlayoutEngine(
      backend,
      host({
        logStart: () => new Promise<number>((r) => (resolveStart = r)),
        logEnd: async (id) => {
          ends.push(id)
        }
      }),
      { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 },
      clock.now
    )
    engine.enqueue(makeTrack({ kind: 'jingle', cueIn: 0, mixPoint: 2, cueOut: 2, duration: 2 }))
    const playing = engine.play()
    await new Promise((r) => setTimeout(r, 0))
    clock.advance(2)
    backend.players[0].end()
    await new Promise((r) => setTimeout(r, 0))
    resolveStart(7)
    await playing
    await new Promise((r) => setTimeout(r, 0))
    expect(ends).toEqual([7])
  })
})
