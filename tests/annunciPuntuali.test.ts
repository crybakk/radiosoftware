import { describe, expect, it } from 'vitest'
import { RadioDb } from '../src/core/db'
import { PlayoutEngine, type PlayoutHost } from '../src/core/playout'
import { RotationService } from '../src/core/rotationService'
import type { ScheduledEvent } from '../src/core/types'
import { FakeBackend, FakeClock, makeTrack } from './helpers'

// 18/12/2026, cristian: "gli annunci sono sempre alle .01, .02 e non alle ore esatte".
// Simulazione di ore di automatico con la rotazione vera, jingle ogni 3 brani e la voce che ci mette
// qualche secondo a prepararsi: l'annuncio deve partire vicino all'ora esatta.

function libreria(seed: number): RadioDb {
  const db = new RadioDb(':memory:')
  let x = seed
  const rnd = (): number => ((x = (x * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < 300; i++) {
    const len = Math.round(150 + rnd() * 210)
    const id = db.upsertScanned({
      path: `/m/${i}.mp3`, kind: 'music', size: 1, mtime: 1, title: `T${i}`, artist: `A${i}`, album: '', year: null, genre: '',
      composer: '', publisher: '', isrc: '', duration: len + 3, bitrate: 192, sampleRate: 44100
    })
    // fine utile e punto di mix come li trova l'analisi: il punto di mix qualche secondo prima della fine
    db.saveAnalysis(id, { duration: len + 3, loudness: -14, cueIn: 0.5, cueOut: len, mixPoint: len - 4 - Math.round(rnd() * 8) })
  }
  for (let i = 0; i < 6; i++) {
    const id = db.upsertScanned({
      path: `/j/${i}.mp3`, kind: 'jingle', size: 1, mtime: 1, title: `J${i}`, artist: 'Jingle', album: '', year: null, genre: '',
      composer: '', publisher: '', isrc: '', duration: 8 + i, bitrate: 192, sampleRate: 44100
    })
    db.saveAnalysis(id, { duration: 8 + i, loudness: -14, cueIn: 0, cueOut: 8 + i, mixPoint: 8 + i })
  }
  db.saveSettings({ jingleEvery: 3 })
  return db
}

const annuncio: ScheduledEvent = {
  id: 9, label: 'Ora esatta', time: '*:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null,
  validTo: null, mode: 'soft', toleranceSeconds: 0, actions: [{ type: 'voice', text: 'Sono le {ora}' }], enabled: true
}

async function simula(seed: number, hours: number, voiceSeconds: number): Promise<number[]> {
  const db = libreria(seed)
  const clock = new FakeClock(new Date(2026, 11, 18, 6, 12, 7))
  const backend = new FakeBackend(clock)
  let x = seed + 7
  const rnd = (): number => ((x = (x * 16807) % 2147483647) / 2147483647)
  const rotation = new RotationService(db, clock.now, rnd)
  const waiting: { until: number; done: () => void }[] = []
  const host: PlayoutHost = {
    fillQueue: async (up, count, endBy, from) => rotation.fill(up, count, endBy ?? null, from ?? null),
    logStart: async () => 1,
    logEnd: async () => undefined,
    // la voce (Google, su 4G) ci mette qualche secondo
    expandEvent: () =>
      new Promise((resolve) => {
        const voce = makeTrack({ id: -1, title: 'annuncio', kind: 'jingle', cueIn: 0, mixPoint: 6, cueOut: 6, duration: 6 })
        waiting.push({ until: clock.t + voiceSeconds * 1000, done: () => resolve([{ kind: 'tracks', tracks: [voce], placement: 'front' }]) })
      })
  }
  const engine = new PlayoutEngine(backend, host, { crossfadeSeconds: 3, targetLoudness: -16, autoQueueLength: 3 }, clock.now)
  engine.setEvents([annuncio])
  engine.setMode('auto')
  const starts: number[] = []
  let last = ''
  for (let t = 0; t < hours * 3600; t += 0.25) {
    clock.advance(0.25)
    for (const w of waiting.splice(0)) {
      if (clock.t >= w.until) w.done()
      else waiting.push(w)
    }
    backend.settle()
    await engine.tick()
    const on = engine.snapshot().onAir.at(-1)
    if (on && on.uid !== last) {
      last = on.uid
      if (process.env.SIM_DEBUG) console.log(new Date(clock.t).toTimeString().slice(0, 8), on.track.title, on.track.kind, Math.round(on.remaining), engine.snapshot().queue.map((q) => `${q.track.title}@${q.eta.slice(11, 19)}`).join(' '))
      if (on.track.title === 'annuncio') {
        // secondi dall'ora esatta più vicina
        const d = new Date(clock.t)
        const s = d.getMinutes() * 60 + d.getSeconds()
        starts.push(s > 1800 ? s - 3600 : s)
      }
    }
  }
  db.close()
  return starts
}

describe('annunci a orario: vicini all\'ora esatta', () => {
  it('con la rotazione vera, i jingle e la voce lenta', async () => {
    for (const seed of (process.env.SIM_SEEDS ?? '3,11,29').split(',').map(Number)) {
      const starts = await simula(seed, Number(process.env.SIM_HOURS ?? 4), 12)
      if (process.env.SIM_OUT) (await import('node:fs')).appendFileSync(process.env.SIM_OUT, `${seed} ${starts.join(' ')}\n`)
      expect(starts.length).toBeGreaterThanOrEqual(3)
      for (const s of starts) expect(Math.abs(s)).toBeLessThanOrEqual(30)
    }
  }, 120_000)
})
