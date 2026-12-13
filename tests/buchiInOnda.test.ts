import { afterEach, describe, expect, it, vi } from 'vitest'
import { planMix, type MixPlan } from '../src/core/djMix'
import { DJ_LATE_SECONDS, djLeadSeconds, PlayoutEngine, type PlayoutHost } from '../src/core/playout'
import type { Track } from '../src/core/types'
import { backoffSeconds } from '../src/core/uplink'
import { FakeBackend, FakeClock, FakePlayer, makeTrack } from './helpers'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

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

/** Regia audio il cui Mix DJ non si aggancia mai (disco lentissimo): la promessa non si risolve. */
class StuckMixBackend extends FakeBackend {
  mixes: { from: FakePlayer; to: FakePlayer; plan: MixPlan }[] = []
  startMix(from: FakePlayer, to: FakePlayer, plan: MixPlan): Promise<void> {
    this.mixes.push({ from, to, plan })
    return new Promise<void>(() => {})
  }
}

const host = (over: Partial<PlayoutHost> = {}): PlayoutHost => ({
  fillQueue: async () => [],
  logStart: async () => 1,
  logEnd: async () => {},
  expandEvent: async () => [],
  ...over
})

afterEach(() => {
  vi.useRealTimers()
})

describe('buchi di qualche secondo in onda (13/12/2026)', () => {
  it('Mix DJ che non si aggancia: poco dopo il punto del mix si rinuncia e il cambio normale parte mentre il brano che esce suona ancora', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const clock = new FakeClock()
    const backend = new StuckMixBackend(clock)
    const avvisi: string[] = []
    const engine = new PlayoutEngine(backend, host({ warn: (t) => avvisi.push(t) }), { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 }, clock.now)
    const a = djTrack()
    const b = djTrack()
    engine.enqueue(a)
    engine.enqueue(b)
    await engine.play()
    engine.setMode('auto')
    engine.setDjOnce(true)
    const plan = (planMix(a, b) as { plan: MixPlan }).plan
    clock.advance(plan.aStart - 0.5 - djLeadSeconds(plan) + 0.1)
    const ticking = engine.tick()
    await flush()
    expect(backend.mixes).toHaveLength(1)
    const pa = backend.players.find((p) => p.track === a)!
    // il tempo passa: la preparazione resta appesa
    let giri = 0
    while (pa.position() < plan.aStart + DJ_LATE_SECONDS + 0.5 && giri++ < 400) {
      clock.advance(0.25)
      vi.advanceTimersByTime(250)
      await flush()
    }
    await ticking
    // il brano che doveva entrare con il Mix DJ è fermato, nessun silenzio: al giro dopo parte il cambio normale
    expect(backend.mixes[0].to.stopped).toBe(true)
    expect(avvisi.some((t) => t.includes('Mix DJ non pronto in tempo'))).toBe(true)
    // al punto del cambio normale parte B (con il disco lento il brano che esce suona ancora)
    const nuovo = (): FakePlayer | undefined => backend.players.filter((p) => p.track === b && p !== backend.mixes[0].to).at(-1)
    for (let i = 0; i < 200 && !nuovo(); i++) {
      clock.advance(0.25)
      await engine.tick()
    }
    const pb = nuovo()!
    expect(pb).toBeDefined()
    expect(pb.startedAt).not.toBeNull()
    // il brano che esce non era ancora finito: sfuma sopra quello che entra
    expect(pa.stopped).toBe(false)
    expect(pa.position()).toBeLessThan(a.cueOut)
    expect(pa.fadingFor).toBeGreaterThan(0.5)
  })

  it('si preparano in anticipo il prossimo brano e quello dopo (se il prossimo non partisse)', async () => {
    const clock = new FakeClock()
    const backend = new FakeBackend(clock)
    const preparati: Track[] = []
    const engine = new PlayoutEngine(backend, host({ prepare: (t) => preparati.push(t) }), { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 }, clock.now)
    const tracks = [0, 1, 2, 3].map((i) => makeTrack({ cueIn: 0, mixPoint: 100, cueOut: 104, duration: 105, artist: `A${i}` }))
    for (const t of tracks) engine.enqueue(t)
    await engine.play()
    await engine.tick()
    expect(preparati).toEqual([])
    clock.advance(45)
    await engine.tick()
    expect(preparati).toEqual([tracks[1], tracks[2]])
    await engine.tick()
    expect(preparati).toHaveLength(2)
  })

  it('il collegamento al server caduto riprova quasi subito', () => {
    expect(backoffSeconds(1)).toBe(1)
  })
})
