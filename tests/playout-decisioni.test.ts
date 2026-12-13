import { describe, expect, it } from 'vitest'
import { planMix, type MixPlan } from '../src/core/djMix'
import type { DjAnalysis } from '../src/core/djAnalysis'
import { djLeadSeconds, PlayoutEngine, type EngineStep, type PlayoutHost } from '../src/core/playout'
import type { EventAction, ScheduledEvent, Track } from '../src/core/types'
import { FakeBackend, FakeClock, FakePlayer, makeTrack } from './helpers'

/** Lascia girare le promesse in sospeso (senza far passare il tempo finto). */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r))
}

function makeEvent(id: number, actions: EventAction[], p: Partial<ScheduledEvent> = {}): ScheduledEvent {
  return {
    id, label: `Ev${id}`, time: '10:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null,
    validTo: null, mode: 'soft', toleranceSeconds: 0, actions, enabled: true, ...p
  }
}

const mk = (p: Partial<Track> = {}): Track => makeTrack({ cueIn: 0, mixPoint: 20, cueOut: 24, duration: 25, ...p })

/** Motore con eventi la cui preparazione (voce sintetica, notiziario) finisce solo quando il test lo dice. */
function setupEvents(pool: Track[]) {
  // 9:59:50: l'evento delle 10:00 scatta dopo 10 secondi
  const clock = new FakeClock(new Date(2026, 10, 16, 9, 59, 50))
  const backend = new FakeBackend(clock)
  let poolIdx = 0
  const pending: { event: ScheduledEvent; resolve: (s: EngineStep[]) => void }[] = []
  const host: PlayoutHost = {
    fillQueue: async (_up, count) => {
      const out: Track[] = []
      for (let i = 0; i < count; i++) out.push(pool[poolIdx++ % pool.length])
      return out
    },
    logStart: async () => 1,
    logEnd: async () => {},
    expandEvent: (event) => new Promise<EngineStep[]>((resolve) => pending.push({ event, resolve }))
  }
  const engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 2 }, clock.now)
  const run = async (seconds: number, step = 0.25): Promise<void> => {
    for (let t = 0; t < seconds; t += step) {
      clock.advance(step)
      backend.settle()
      await engine.tick()
    }
  }
  const tracksStep = (tracks: Track[]): EngineStep[] => [{ kind: 'tracks', tracks, placement: 'front' }]
  return { clock, backend, engine, run, pending, tracksStep }
}

describe('B. un evento che si prepara non ferma il giro del motore', () => {
  it('mentre l\'annuncio si prepara il brano cambia al punto di mix con la sfumatura; poi l\'evento entra in testa alla coda', async () => {
    const a = mk(), b = mk(), c = mk()
    const spot1 = mk({ kind: 'jingle' }), spot2 = mk({ kind: 'jingle' })
    const { engine, backend, run, pending, tracksStep } = setupEvents([a, b, c])
    engine.setEvents([makeEvent(1, [{ type: 'play', trackId: spot1.id }], { toleranceSeconds: 60 })])
    engine.setMode('auto')
    // primo giro: si riempie la coda; secondo: parte A
    await run(0.5)
    const pa = backend.players[0]
    expect(pa.track).toBe(a)
    // alle 10:00 (dopo 10 s) l'evento scatta e comincia a prepararsi; il brano arriva al punto di mix a 20 s
    await run(20.5)
    expect(pending).toHaveLength(1)
    // il cambio è avvenuto in orario, con la sfumatura (non a brano finito)
    const pb = backend.players.find((p) => p.track === b)!
    expect(pb.startedAt).not.toBeNull()
    expect(pa.fadingFor).not.toBeNull()
    expect(engine.snapshot().onAir.at(-1)!.track).toBe(b)
    // l'annuncio è pronto: i suoi brani vanno in testa alla coda, nell'ordine
    pending[0].resolve(tracksStep([spot1, spot2]))
    await flush()
    const q = engine.snapshot().queue
    expect(q.slice(0, 2).map((x) => x.track)).toEqual([spot1, spot2])
    expect(q[0].origin).toBe('event')
    // ...e partono al prossimo cambio, a fine brano (gli spot non si sovrappongono)
    await run(25)
    expect(backend.players.some((p) => p.track === spot1 && p.startedAt != null)).toBe(true)
  })

  it('l\'evento scatta una volta sola anche se il giro continua mentre si prepara', async () => {
    const a = mk({ mixPoint: 200, cueOut: 200, duration: 200 })
    const spot = mk({ kind: 'jingle' })
    const { engine, run, pending, tracksStep } = setupEvents([a])
    engine.setEvents([makeEvent(1, [{ type: 'play', trackId: spot.id }])])
    engine.enqueue(a)
    await engine.play()
    await run(30)
    expect(pending).toHaveLength(1)
    pending[0].resolve(tracksStep([spot]))
    await flush()
    await run(5)
    expect(pending).toHaveLength(1)
    expect(engine.snapshot().queue.filter((q) => q.track === spot)).toHaveLength(1)
  })

  it('due eventi: i brani entrano nell\'ordine in cui sono scattati, anche se il secondo è pronto prima', async () => {
    const a = mk({ mixPoint: 200, cueOut: 200, duration: 200 })
    const s1 = mk({ kind: 'jingle' }), s2 = mk({ kind: 'jingle' })
    const { engine, run, pending, tracksStep } = setupEvents([a])
    engine.setEvents([
      makeEvent(1, [{ type: 'play', trackId: s1.id }]),
      makeEvent(2, [{ type: 'play', trackId: s2.id }])
    ])
    engine.enqueue(a)
    await engine.play()
    await run(11)
    // il secondo si prepara solo dopo il primo
    expect(pending).toHaveLength(1)
    pending[0].resolve(tracksStep([s1]))
    await flush()
    expect(pending).toHaveLength(2)
    pending[1].resolve(tracksStep([s2]))
    await flush()
    expect(engine.snapshot().queue.map((q) => q.track)).toEqual([s1, s2])
  })

  it('STOP premuto mentre l\'evento si prepara lo annulla: i suoi brani non vanno in onda', async () => {
    const a = mk({ mixPoint: 200, cueOut: 200, duration: 200 })
    const spot = mk({ kind: 'jingle' })
    const { engine, backend, run, pending, tracksStep } = setupEvents([a])
    engine.setEvents([makeEvent(1, [{ type: 'play', trackId: spot.id }], { mode: 'hard' })])
    engine.enqueue(a)
    await engine.play()
    await run(11)
    expect(pending).toHaveLength(1)
    engine.stop()
    pending[0].resolve(tracksStep([spot]))
    await flush()
    await run(5)
    expect(engine.snapshot().queue).toHaveLength(0)
    expect(backend.players.some((p) => p.track === spot)).toBe(false)
  })

  it('la tolleranza dell\'evento soft vale anche quando l\'evento arriva dopo una preparazione lunga', async () => {
    const a = mk({ mixPoint: 200, cueOut: 200, duration: 200 })
    const spot = mk({ kind: 'jingle' })
    const { engine, backend, run, pending, tracksStep } = setupEvents([a])
    engine.setEvents([makeEvent(1, [{ type: 'play', trackId: spot.id }], { toleranceSeconds: 30 })])
    engine.enqueue(a)
    await engine.play()
    await run(11) // scatta alle 10:00
    await run(15) // preparazione di 15 s
    pending[0].resolve(tracksStep([spot]))
    await flush()
    // il limite si conta dall'orario dell'evento (10:00 + 30 s): mancano circa 15 s
    await run(10)
    expect(backend.players.some((p) => p.track === spot && p.startedAt != null)).toBe(false)
    await run(8)
    expect(backend.players.some((p) => p.track === spot && p.startedAt != null)).toBe(true)
    expect(backend.players[0].fadingFor).not.toBeNull()
  })
})

// ---------- C. "Avanti" durante la preparazione del Mix DJ ----------

/** Brano a 124 BPM analizzato per il Mix DJ (come in djMix.test.ts). */
function djTrack(p: { dj?: Partial<DjAnalysis> } = {}): Track {
  const bar = (4 * 60) / 124
  const first = 1
  const end = first + 96 * bar
  return makeTrack({
    cueIn: 0.5,
    cueOut: end,
    duration: end + 1,
    mixPoint: end - 5,
    dj: {
      bpm: 124, firstDownbeat: first, gridConfidence: 0.98, key: '8A', energy: 7,
      introEnd: first + 16 * bar, outroStart: first + 80 * bar, ...p.dj
    }
  })
}

/** Regia audio il cui Mix DJ resta in preparazione (attesa dell'aggancio al battito) finché il test non decide. */
class SlowMixBackend extends FakeBackend {
  mixes: { from: FakePlayer; to: FakePlayer; plan: MixPlan; resolve: () => void; reject: (e: Error) => void }[] = []
  startMix(from: FakePlayer, to: FakePlayer, plan: MixPlan): Promise<void> {
    return new Promise<void>((resolve, reject) => this.mixes.push({ from, to, plan, resolve, reject }))
  }
}

describe('C. "Avanti" mentre si prepara il Mix DJ', () => {
  async function setupDj() {
    const clock = new FakeClock()
    const backend = new SlowMixBackend(clock)
    const host: PlayoutHost = { fillQueue: async () => [], logStart: async () => 1, logEnd: async () => {}, expandEvent: async () => [] }
    const engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 }, clock.now)
    const a = djTrack(), b = djTrack(), c = djTrack()
    engine.enqueue(a)
    engine.enqueue(b)
    engine.enqueue(c)
    await engine.play()
    engine.setDjOnce(true)
    const plan = (planMix(a, b) as { plan: MixPlan }).plan
    // si arriva al punto in cui parte la preparazione del Mix DJ: il giro resta in attesa dell'aggancio
    clock.advance(plan.aStart - 0.5 - djLeadSeconds(plan) + 0.1)
    const ticking = engine.tick()
    await flush()
    expect(backend.mixes).toHaveLength(1)
    return { clock, backend, engine, a, b, c, ticking }
  }

  it('il Mix DJ si annulla e il brano successivo parte subito con il cambio normale (niente silenzio)', async () => {
    const { backend, engine, a, b, ticking } = await setupDj()
    const pa = backend.players.find((p) => p.track === a)!
    const mixing = backend.mixes[0].to
    await engine.next()
    await ticking
    // il brano preparato per il Mix DJ è fermato; B riparte subito con un lettore nuovo
    expect(mixing.stopped).toBe(true)
    const pb = backend.players.filter((p) => p.track === b).at(-1)!
    expect(pb).not.toBe(mixing)
    expect(pb.startedAt).not.toBeNull()
    expect(pa.fadingFor).toBe(3)
    const snap = engine.snapshot()
    expect(snap.onAir.at(-1)!.track).toBe(b)
    expect(snap.dj.mixing).toBe(false)
    // il brano dopo resta in coda, nessun brano saltato
    expect(snap.queue.map((q) => q.track)).toHaveLength(1)
  })

  it('se la regia audio, rinunciando al mix, rimette normale il brano che esce, la sfumatura riparte', async () => {
    const { backend, engine, a, ticking } = await setupDj()
    const pa = backend.players.find((p) => p.track === a)!
    await engine.next()
    await ticking
    // la regia audio rinuncia al mix: il brano che esce torna normale (come cancelMix) e il mix fallisce
    pa.fadingFor = null
    backend.mixes[0].reject(new Error('fermato'))
    await flush()
    expect(pa.fadingFor).not.toBeNull()
  })

  it('un Mix DJ che riesce dopo l\'annullamento non va comunque in onda', async () => {
    const { backend, engine, b, ticking } = await setupDj()
    const mixing = backend.mixes[0].to
    await engine.next()
    await ticking
    backend.mixes[0].resolve()
    await flush()
    const onAir = engine.snapshot().onAir.filter((s) => s.track === b)
    expect(onAir).toHaveLength(1)
    expect(mixing.stopped).toBe(true)
  })
})
