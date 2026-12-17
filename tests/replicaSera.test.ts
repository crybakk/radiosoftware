import { describe, expect, it } from 'vitest'
import { expandEvent, replayTrack, voiceTrack } from '../src/core/eventActions'
import { PlayoutEngine, type PlayoutHost } from '../src/core/playout'
import type { MixPlan } from '../src/core/djMix'
import type { EventAction, ScheduledEvent, Track } from '../src/core/types'
import { FakeBackend, FakeClock, FakePlayer, makeTrack } from './helpers'

// La serata del 17/12/2026: alle 21:01 parte la replica di una puntata (interrompe), alle 22:00 cambiano
// rotazione e Mix DJ e c'è l'annuncio con la voce (tutti "dopo il brano"). La replica non deve mai fermarsi.

class MixBackend extends FakeBackend {
  mixes: { from: FakePlayer; to: FakePlayer }[] = []
  constructor(private c: FakeClock) {
    super(c)
  }
  async startMix(from: FakePlayer, to: FakePlayer, _plan: MixPlan): Promise<void> {
    this.mixes.push({ from, to })
    to.startedAt = this.c.t
  }
}

const ev = (id: number, time: string, mode: 'soft' | 'hard', actions: EventAction[], p: Partial<ScheduledEvent> = {}): ScheduledEvent => ({
  id, label: `evento ${id}`, time, days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null,
  mode, toleranceSeconds: 0, actions, enabled: true, ...p
})

async function serata(minutiPuntata: number) {
  const clock = new FakeClock(new Date(2026, 11, 17, 20, 50, 0))
  const backend = new MixBackend(clock)
  const pool = [1, 2, 3, 4, 5, 6].map((n) =>
    makeTrack({ cueIn: 0, mixPoint: 200, cueOut: 205, duration: 210, artist: `A${n}`, bpm: 120 } as Partial<Track>)
  )
  let i = 0
  const settings: Record<string, unknown> = {}
  const db = { saveSettings: (s: Record<string, unknown>) => Object.assign(settings, s) }
  let rotazioneVista = ''
  let engine!: PlayoutEngine
  const host: PlayoutHost = {
    fillQueue: async (_up, count) => Array.from({ length: count }, () => pool[i++ % pool.length]),
    logStart: async () => 1,
    logEnd: async () => undefined,
    // come fa la regia (useRadio): espande l'evento, poi applica Mix DJ e cambio di rotazione
    expandEvent: async (event) => {
      const steps = await expandEvent(db as never, event, {
        now: clock.now,
        startAt: engine.eventStartEstimate(event),
        runCommand: () => undefined,
        replay: async () => replayTrack({ title: 'DI GIOVEDI' }, { title: 'Di Giovedi 03', length: minutiPuntata * 60, path: 'https://ponte/puntata.mp3' }),
        voice: async (text) => ({ track: voiceTrack(text, '/tmp/voce.wav', 8), note: '' })
      })
      if (event.actions.some((a) => a.type === 'rotation' || a.type === 'djMix')) {
        engine.setOptions({ djMix: settings.djMix as boolean, djLevel: settings.djLevel as never })
        const key = JSON.stringify(settings.rotationProfile ?? null)
        if (key !== rotazioneVista) {
          rotazioneVista = key
          engine.clearAutoQueue()
        }
      }
      return steps
    }
  }
  engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 3, djMix: true, djLevel: 'morbido' } as never, clock.now)
  engine.setEvents([
    ev(1, '21:01', 'hard', [{ type: 'replay', programId: 'digiovedi', title: 'DI GIOVEDI' } as EventAction], { validFrom: '2026-12-17', validTo: '2026-12-17' }),
    ev(2, '22:00', 'soft', [
      { type: 'rotation', profile: { name: 'Notte' } } as EventAction,
      { type: 'djMix', on: true, level: 'conservativo' } as EventAction
    ]),
    ev(3, '22:00', 'soft', [{ type: 'voice', text: 'Sono le {ora}. Buonanotte' }])
  ])
  engine.setMode('auto')
  const fine = new Date(2026, 11, 17, 20, 50 + 11 + minutiPuntata + 10).getTime()
  while (clock.t < fine) {
    clock.advance(0.5)
    backend.settle()
    await engine.tick()
    await new Promise((r) => setImmediate(r))
  }
  const replica = backend.players.find((p) => p.track.title.startsWith('Replica'))!
  const voce = backend.players.find((p) => p.track.artist === 'Annuncio vocale')
  return { backend, replica, voce, settings }
}

describe('replica della sera e eventi delle 22', () => {
  it.each([75, 120])('una puntata di %i minuti va in onda tutta, l\'annuncio parte dopo', async (min) => {
    const { backend, replica, voce, settings } = await serata(min)
    // gli eventi delle 22 sono scattati davvero
    expect(settings).toMatchObject({ rotationProfile: { name: 'Notte' }, djMix: true, djLevel: 'conservativo' })
    expect(voce).toBeDefined()
    const inizio = new Date(2026, 11, 17, 21, 1, 0).getTime()
    expect(replica.startedAt).toBeGreaterThanOrEqual(inizio)
    expect(replica.startedAt).toBeLessThan(inizio + 5000)
    // mai sfumata: finisce da sola alla fine della puntata
    expect(replica.fadingFor).toBeNull()
    expect(backend.mixes.some((m) => m.from === replica)).toBe(false)
    // l'annuncio parte solo dopo la fine della replica
    expect(voce!.startedAt).toBeGreaterThanOrEqual(replica.startedAt! + min * 60_000)
    // niente altro è partito mentre la replica era in onda
    const durante = backend.players.filter((p) => p !== replica && p.startedAt != null && p.startedAt > replica.startedAt! && p.startedAt < replica.startedAt! + min * 60_000)
    expect(durante).toEqual([])
  })
})
