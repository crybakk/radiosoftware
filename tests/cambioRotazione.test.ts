import { describe, expect, it } from 'vitest'
import { PlayoutEngine, type PlayoutHost } from '../src/core/playout'
import { cleanPlan, exportForClaude, planEvents, summarize } from '../src/core/aiRotation'
import type { Track } from '../src/core/types'
import { FakeBackend, FakeClock, makeTrack } from './helpers'

function setup(pool: Track[]) {
  const clock = new FakeClock()
  const backend = new FakeBackend(clock)
  let i = 0
  const host: PlayoutHost = {
    fillQueue: async (_up, count) => Array.from({ length: count }, () => pool[i++ % pool.length]),
    logStart: async () => 1,
    logEnd: async () => undefined,
    expandEvent: async () => []
  }
  const engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 3 }, clock.now)
  const run = async (seconds: number, step = 0.25) => {
    for (let t = 0; t < seconds; t += step) {
      clock.advance(step)
      backend.settle()
      await engine.tick()
    }
  }
  return { engine, run }
}

describe('cambio di rotazione', () => {
  const pool = [1, 2, 3, 4, 5].map((n) => makeTrack({ cueIn: 0, mixPoint: 170, cueOut: 175, duration: 180, artist: `A${n}` }))

  it('toglie dalla coda i brani della fascia vecchia e tiene quelli messi a mano', async () => {
    const { engine, run } = setup(pool)
    engine.setMode('auto')
    await run(1)
    const mano = makeTrack({ title: 'scelto a mano' })
    engine.enqueue(mano)
    expect(engine.snapshot().queue.filter((q) => q.origin === 'auto').length).toBeGreaterThan(0)
    const tolti = engine.clearAutoQueue()
    expect(tolti).toBeGreaterThan(0)
    expect(engine.snapshot().queue.map((q) => q.origin)).toEqual(['manual'])
    // al giro dopo la coda si riempie di nuovo (con la fascia nuova)
    await run(0.5)
    expect(engine.snapshot().queue.filter((q) => q.origin === 'auto').length).toBeGreaterThan(0)
    expect(engine.snapshot().queue.some((q) => q.track.id === mano.id)).toBe(true)
  })

  it('a meno di un minuto dal cambio il prossimo brano (già pronto) resta', async () => {
    const { engine, run } = setup(pool)
    engine.setMode('auto')
    await run(130)
    const prossimo = engine.snapshot().queue[0].uid
    engine.clearAutoQueue()
    expect(engine.snapshot().queue.map((q) => q.uid)).toEqual([prossimo])
  })
})

describe('livello del Mix DJ nelle fasce', () => {
  const lib = summarize([makeTrack({ genre: 'Pop', year: 2000 })])
  const base = { days: [1], start: '07:00', end: '10:00', genres: ['Pop'], yearFrom: null, yearTo: null, artistSeparationMinutes: null, jingleEvery: null }

  it('la fascia con mixLevel accende il Mix DJ a quel livello', () => {
    const { plan, warnings } = cleanPlan({ slots: [{ ...base, name: 'Festa', mixLevel: 'Remix' }, { ...base, name: 'X', days: [2], mixLevel: 'turbo' }, { ...base, name: 'Y', days: [3] }] }, lib)
    expect(plan.slots[0].mixLevel).toBe('remix')
    expect(plan.slots[1].mixLevel).toBeUndefined()
    expect(warnings.some((w) => w.includes('turbo'))).toBe(true)
    const ev = planEvents(plan)
    const festa = ev.find((e) => e.label.endsWith('Festa'))!
    expect(festa.actions.map((a) => a.type)).toEqual(['rotation', 'djMix'])
    expect(festa.actions[1]).toEqual({ type: 'djMix', on: true, level: 'remix' })
    expect(ev.find((e) => e.label.endsWith('Y'))!.actions.map((a) => a.type)).toEqual(['rotation'])
  })

  it('il file per Claude spiega mixLevel', () => {
    const md = exportForClaude('pop', lib)
    expect(md).toContain('mixLevel')
    expect(md).toContain('"conservativo"')
  })
})

describe('annuncio a orario puntuale (senza sfumare)', () => {
  it('la rotazione sceglie i brani perché uno finisca all\'ora dell\'annuncio', async () => {
    const { RadioDb } = await import('../src/core/db')
    const { RotationService, FIT_TOLERANCE_SECONDS } = await import('../src/core/rotationService')
    const { airTime } = await import('../src/core/rotation')
    const db = new RadioDb(':memory:')
    // brani da 2:30 a 6:00, di 7 secondi in 7 secondi
    for (let i = 0; i < 40; i++) {
      const id = db.upsertScanned({
        path: `/m/${i}.mp3`, kind: 'music', size: 1, mtime: 1, title: `T${i}`, artist: `A${i}`, album: '', year: null, genre: '',
        composer: '', publisher: '', isrc: '', duration: 150 + i * 7, bitrate: 192, sampleRate: 44100
      })
      db.saveAnalysis(id, { duration: 150 + i * 7, loudness: -14, cueIn: 0, cueOut: 150 + i * 7, mixPoint: 150 + i * 7 })
    }
    db.saveSettings({ jingleEvery: 0 })
    const start = new Date('2026-12-16T18:47:13Z')
    const endBy = new Date('2026-12-16T19:00:00Z')
    for (let seed = 1; seed < 15; seed++) {
      let x = seed
      const rnd = (): number => ((x = (x * 16807) % 2147483647) / 2147483647)
      const tracks = new RotationService(db, () => start, rnd).fill([], 8, endBy)
      let t = start.getTime()
      const ends: number[] = []
      for (const tr of tracks) ends.push((t += airTime(tr) * 1000))
      const best = Math.min(...ends.map((e) => Math.abs(e - endBy.getTime()) / 1000))
      expect(best).toBeLessThanOrEqual(FIT_TOLERANCE_SECONDS)
    }
    db.close()
  })

  it('se il brano in onda finisce poco prima dell\'ora, l\'annuncio entra subito dopo (non dopo il brano seguente)', async () => {
    const pool2 = [1, 2, 3].map((n) => makeTrack({ cueIn: 0, mixPoint: 200, cueOut: 200, duration: 200, artist: `B${n}` }))
    // si parte alle 8:56:20: il primo brano (200 s) finisce alle 9:00:00 meno 20 s
    const clock = new FakeClock(new Date(2026, 10, 16, 8, 56, 20))
    const backend = new FakeBackend(clock)
    let i = 0
    const voce = makeTrack({ title: 'annuncio', kind: 'jingle', cueIn: 0, mixPoint: 5, cueOut: 5, duration: 5 })
    const host: PlayoutHost = {
      fillQueue: async (_up, count) => Array.from({ length: count }, () => pool2[i++ % pool2.length]),
      logStart: async () => 1,
      logEnd: async () => undefined,
      expandEvent: async () => [{ kind: 'tracks', tracks: [voce], placement: 'front' }]
    }
    const engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 0, targetLoudness: -16, autoQueueLength: 3 }, clock.now)
    engine.setEvents([{ id: 9, label: 'Ora esatta', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null, mode: 'soft', toleranceSeconds: 0, actions: [{ type: 'voice', text: 'Sono le {ora}' }], enabled: true }])
    const run = async (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.25) {
        clock.advance(0.25)
        backend.settle()
        await engine.tick()
      }
    }
    engine.setMode('auto')
    await run(1)
    const primo = engine.snapshot().onAir[0].track.title
    // 20 s prima delle 9 il brano finisce: parte l'annuncio, non il brano dopo
    await run(201)
    expect(clock.now().getMinutes()).toBe(59)
    expect(engine.snapshot().onAir.at(-1)?.track.title).toBe('annuncio')
    expect(primo).not.toBe('annuncio')
  })
})
