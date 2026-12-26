import { describe, expect, it } from 'vitest'
import { PlayoutEngine, type AudioBackend, type EngineStep, type Player, type PlayoutHost } from '../src/core/playout'
import type { EventAction, ScheduledEvent, Track } from '../src/core/types'
import { FakeClock, FakePlayer, makeTrack } from './helpers'

// "Sormonti": comandi, eventi e audio che cadono nello stesso momento (controllo del 26/12/2026).

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r))
}

function makeEvent(id: number, actions: EventAction[], p: Partial<ScheduledEvent> = {}): ScheduledEvent {
  return {
    id, label: `Ev${id}`, time: '10:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null,
    validTo: null, mode: 'soft', toleranceSeconds: 0, actions, enabled: true, ...p
  }
}

const mk = (p: Partial<Track> = {}): Track => makeTrack({ cueIn: 0, mixPoint: 160, cueOut: 180, duration: 181, ...p })

/** Lettore con le sfumature che durano davvero e con il caricamento che finisce quando lo dice il test. */
class RealPlayer extends FakePlayer {
  release: (() => void) | null = null
  fadeEnd: number | null = null
  constructor(track: Track, gain: number, private c: FakeClock, private slow: boolean) {
    super(track, gain, c)
  }
  async start(): Promise<void> {
    if (this.slow) await new Promise<void>((r) => (this.release = r))
    await super.start()
  }
  fadeOut(seconds: number): void {
    super.fadeOut(seconds)
    this.fadeEnd = this.c.t + seconds * 1000
  }
  suona(): boolean {
    return this.startedAt != null && !this.stopped
  }
}

class Backend implements AudioBackend {
  players: RealPlayer[] = []
  /** Brani che restano in caricamento finché il test non chiama release(). */
  lenti = new Set<number>()
  constructor(private clock: FakeClock) {}
  createPlayer(t: Track, g: number): Player {
    const p = new RealPlayer(t, g, this.clock, this.lenti.has(t.id))
    this.players.push(p)
    return p
  }
  settle(): void {
    for (const p of this.players) {
      if (!p.suona()) continue
      if ((p.fadeEnd != null && this.clock.t >= p.fadeEnd) || p.position() >= p.track.cueOut) {
        p.stopped = true
        p.end()
      }
    }
  }
  di(t: Track): RealPlayer[] {
    return this.players.filter((p) => p.track.id === t.id)
  }
  inOnda(): Track[] {
    return this.players.filter((p) => p.suona()).map((p) => p.track)
  }
}

function setup(tracks: Record<number, Track[]> = {}, clock = new FakeClock()) {
  const backend = new Backend(clock)
  const host: PlayoutHost = {
    fillQueue: async () => [],
    logStart: async () => 1,
    logEnd: async () => {},
    expandEvent: async (e): Promise<EngineStep[]> => [{ kind: 'tracks', tracks: tracks[e.id] ?? [], placement: 'front' }]
  }
  const engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 0 }, clock.now)
  const run = async (seconds: number, step = 0.25): Promise<void> => {
    for (let t = 0; t < seconds; t += step) {
      clock.advance(step)
      backend.settle()
      void engine.tick()
      await flush()
    }
  }
  return { clock, backend, engine, run }
}

describe('comandi durante una dissolvenza lunga', () => {
  /** A sta uscendo con 20 secondi di coda, B è appena entrato. */
  async function inDissolvenza(extra: Track[] = [], tracks: Record<number, Track[]> = {}) {
    const a = mk(), b = mk()
    const s = setup(tracks)
    for (const t of [a, b, ...extra]) s.engine.enqueue(t)
    s.engine.setMode('auto')
    await s.run(162)
    expect(s.backend.inOnda()).toEqual([a, b])
    return { ...s, a, b }
  }

  it('STOP ferma anche il brano che stava già uscendo', async () => {
    const { engine, backend, run } = await inDissolvenza()
    engine.stop()
    await run(1.5)
    expect(backend.inOnda()).toEqual([])
  })

  it('AVANTI: il brano che usciva si accorcia, mai tre canzoni insieme a lungo', async () => {
    const c = mk()
    const { engine, backend, run } = await inDissolvenza([c])
    await engine.next()
    await run(3.5)
    expect(backend.inOnda()).toEqual([c])
  })

  it('un evento che taglia il brano resta solo in onda', async () => {
    const gr = mk({ kind: 'news' })
    const { engine, backend, run } = await inDissolvenza([], { 7: [gr] })
    await engine.runEvent(makeEvent(7, [], { mode: 'hard' }))
    await run(3.5)
    expect(backend.inOnda()).toEqual([gr])
  })

  it('premere STOP più volte non allunga la sfumatura', async () => {
    const { engine, backend, run } = await inDissolvenza()
    engine.stop()
    await run(0.75)
    engine.stop()
    await run(0.5)
    expect(backend.inOnda()).toEqual([])
  })
})

describe('comandi mentre un brano sta caricando', () => {
  it('STOP e subito PLAY: la musica riparte', async () => {
    const a = mk()
    const { engine, backend } = setup()
    backend.lenti.add(a.id)
    engine.enqueue(a)
    void engine.play()
    await flush()
    engine.stop()
    void engine.play()
    await flush()
    backend.players[0].release!()
    await flush()
    backend.players[1].release!()
    await flush()
    expect(backend.inOnda()).toEqual([a])
    expect(backend.players).toHaveLength(2)
  })

  it('PLAY, STOP, PLAY, STOP: vale l\'ultimo comando', async () => {
    const a = mk()
    const { engine, backend, run } = setup()
    backend.lenti.add(a.id)
    engine.enqueue(a)
    void engine.play()
    await flush()
    engine.stop()
    void engine.play()
    engine.stop()
    backend.players[0].release!()
    await run(2)
    expect(backend.inOnda()).toEqual([])
    expect(engine.snapshot().queue.map((q) => q.track)).toEqual([a])
  })

  it('AVANTI premuto due volte di fila salta un brano solo', async () => {
    const a = mk(), b = mk(), c = mk()
    const { engine, backend, run } = setup()
    backend.lenti.add(b.id)
    for (const t of [a, b, c]) engine.enqueue(t)
    await engine.play()
    void engine.next()
    void engine.next()
    await flush()
    backend.di(b)[0].release!()
    await run(4)
    expect(backend.inOnda()).toEqual([b])
    expect(engine.snapshot().queue.map((q) => q.track)).toEqual([c])
  })

  it('doppio clic su un brano mentre un altro carica: va in onda quello scelto', async () => {
    const a = mk(), b = mk(), c = mk()
    const { engine, backend, run } = setup()
    backend.lenti.add(b.id)
    for (const t of [a, b, c]) engine.enqueue(t)
    await engine.play()
    void engine.next()
    await flush()
    const uid = engine.snapshot().queue.find((q) => q.track === c)!.uid
    void engine.playNow(uid)
    await flush()
    backend.di(b)[0].release!()
    await run(4)
    expect(backend.inOnda()).toEqual([c])
  })

  it('"Ferma jingle" ferma anche il jingle che sta caricando, e si può ripremere subito', async () => {
    const j = mk({ kind: 'jingle' })
    const { engine, backend } = setup()
    backend.lenti.add(j.id)
    void engine.playCart(j)
    await flush()
    engine.stopCarts()
    void engine.playCart(j)
    await flush()
    for (const p of backend.players) p.release!()
    await flush()
    expect(backend.players.map((p) => p.suona())).toEqual([false, true])
    expect(engine.snapshot().carts).toHaveLength(1)
  })

  it('la tolleranza di un evento scade mentre parte un altro brano: l\'evento non resta indietro', async () => {
    const a = mk(), b = mk(), ev = mk({ kind: 'news' })
    const { engine, backend, run } = setup({ 5: [ev] })
    backend.lenti.add(b.id)
    engine.setMode('auto')
    engine.enqueue(a)
    engine.enqueue(b)
    await run(1)
    await engine.runEvent(makeEvent(5, [], { toleranceSeconds: 3 }))
    // l'operatore manda in onda B, che resta in caricamento oltre la scadenza
    void engine.playNow(engine.snapshot().queue.find((q) => q.track === b)!.uid)
    await run(5)
    backend.di(b)[0].release!()
    await run(5)
    expect(backend.inOnda()).toEqual([ev])
  })
})

describe('annunci alla stessa ora', () => {
  it('due annunci con la voce alle 10:00 vanno in onda uno dopo l\'altro, senza una canzone in mezzo', async () => {
    const clock = new FakeClock(new Date(2026, 10, 16, 9, 56, 40))
    const v1 = mk({ kind: 'news', cueOut: 10, mixPoint: 10 }), v2 = mk({ kind: 'news', cueOut: 10, mixPoint: 10 })
    const a = mk(), b = mk()
    const { engine, backend, run } = setup({ 1: [v1], 2: [v2] }, clock)
    engine.setEvents([makeEvent(1, [{ type: 'voice', text: 'uno' }]), makeEvent(2, [{ type: 'voice', text: 'due' }])])
    engine.enqueue(a)
    engine.enqueue(b)
    engine.setMode('auto')
    await run(215)
    expect(backend.players.map((p) => p.track)).toEqual([a, v1, v2, b])
  })
})
