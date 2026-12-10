import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyHead, isVoiceHead, score, trainHead, tuneHead, VOICE_FEATURES, type VoiceClip } from '../src/core/voceTesta'
import { describeVoiceTuning, PIECES, VoiceTuning } from '../src/main/voceAffina'
import type { RadioDb } from '../src/core/db'

/** Pezzi finti: la voce dipende dalla caratteristica 3, ma il modello di base guarda (male) la 5. */
function clips(n: number, seed = 1): (VoiceClip & { artist: string })[] {
  let s = seed
  const rand = (): number => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
  const out: (VoiceClip & { artist: string })[] = []
  for (let c = 0; c < n; c++) {
    const T = 300
    const features = new Float32Array(VOICE_FEATURES * T)
    const logits = new Float32Array(T)
    const labels = new Uint8Array(T)
    let on = rand() < 0.5
    for (let t = 0; t < T; t++) {
      if (rand() < 0.03) on = !on
      labels[t] = on ? 1 : 0
      for (let f = 0; f < VOICE_FEATURES; f++) features[f * T + t] = rand() - 0.5
      features[3 * T + t] += on ? 1.5 : -1.5
      features[5 * T + t] += rand() < 0.7 === on ? 1 : -1
      logits[t] = 2 * features[5 * T + t]
    }
    out.push({ features, logits, labels, artist: `artista ${c}` })
  }
  return out
}

describe("affinamento dell'AI della voce", () => {
  it('senza addestramento la testa non cambia niente', () => {
    const c = clips(5)
    const h = trainHead(c, { epochs: 0 })
    expect(isVoiceHead(h)).toBe(true)
    expect(Array.from(applyHead(h, c[0].features, c[0].logits))).toEqual(Array.from(c[0].logits))
  })

  it('impara la correzione e si adotta solo se migliora sulla prova', () => {
    const c = clips(160)
    const before = score(c, null)
    const r = tuneHead(c)
    expect(r.adopted).toBe(true)
    expect(r.head.check!.tuned.f1).toBeGreaterThan(before.f1 + 0.1)
    // se il modello di base è già perfetto non si adotta niente
    const perfect = c.map((x) => ({ ...x, logits: Float32Array.from(x.labels, (y) => (y ? 5 : -5)) }))
    expect(tuneHead(perfect).adopted).toBe(false)
  }, 60_000)
})

describe('lavoro di notte', () => {
  const db = (tracks: { id: number; genre: string; duration: number }[]): RadioDb =>
    ({
      voiceTuningCandidates: () => tracks.map((t) => ({ ...t, path: `/m/${t.id}.mp3`, artist: `a${t.id}`, cueIn: 0, cueOut: t.duration }))
    }) as unknown as RadioDb
  const make = (tracks: { id: number; genre: string; duration: number }[], hour: number): VoiceTuning => {
    const dir = mkdtempSync(join(tmpdir(), 'voce-'))
    return new VoiceTuning({
      db: db(tracks),
      dir,
      modelsDir: dir,
      ffmpeg: 'ffmpeg',
      spawn: () => {
        throw new Error('non deve partire')
      },
      onHead: () => {},
      onChange: () => {},
      log: () => {},
      now: () => new Date(2026, 11, 10, hour, 30)
    })
  }

  it('il problema della notte prima non resta scritto dopo un riavvio (aggiornamento che lo ha risolto)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'voce-'))
    writeFileSync(join(dir, 'stato.json'), JSON.stringify({ pieces: 0, finished: false, problem: "ENOENT: no such file or directory, open 'demucs-voce.json'" }))
    const v = new VoiceTuning({
      db: db([]),
      dir,
      modelsDir: dir,
      ffmpeg: 'ffmpeg',
      spawn: () => {
        throw new Error('non deve partire')
      },
      onHead: () => {},
      onChange: () => {},
      log: () => {}
    })
    expect(v.text()).not.toContain('ENOENT')
  })

  it('lavora solo dalle 2 alle 6', () => {
    expect(make([], 1).inWindow()).toBe(false)
    expect(make([], 2).inWindow()).toBe(true)
    expect(make([], 5).inWindow()).toBe(true)
    expect(make([], 6).inWindow()).toBe(false)
  })

  it('brani di tutti i generi in parti uguali, pezzo lontano da inizio e fine, brani corti esclusi', () => {
    const tracks = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: i + 1, genre: 'Pop', duration: 200 })),
      { id: 50, genre: 'Jazz', duration: 200 },
      { id: 51, genre: 'Rock', duration: 200 },
      { id: 52, genre: 'Rock', duration: 50 }
    ]
    const jobs = make(tracks, 3).pickJobs(5)
    expect(jobs).toHaveLength(5)
    expect(jobs.filter((j) => j.id === 50 || j.id === 51)).toHaveLength(2)
    expect(jobs.some((j) => j.id === 52)).toBe(false)
    for (const j of jobs) {
      expect(j.start).toBeGreaterThanOrEqual(15)
      expect(j.start + 30).toBeLessThanOrEqual(185)
    }
  })

  it('i brani già fatti non si rifanno', () => {
    const v = make([{ id: 1, genre: 'Pop', duration: 200 }, { id: 2, genre: 'Pop', duration: 200 }], 3)
    writeFileSync(join((v as unknown as { o: { dir: string } }).o.dir, 'pezzo-1.bin'), '')
    expect(v.pickJobs(10).map((j) => j.id)).toEqual([2])
  })

  it('stato in parole semplici', () => {
    expect(describeVoiceTuning({ pieces: 120, finished: false })).toContain(`120 di ${PIECES}`)
    expect(describeVoiceTuning({ pieces: 2000, finished: true, adopted: true, base: { accuracy: 0.8, f1: 0.7 }, tuned: { accuracy: 0.86, f1: 0.8 } })).toContain('80% → 86%')
    expect(describeVoiceTuning({ pieces: 2000, finished: true, adopted: false })).toContain('andava già bene')
  })
})
