import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import {
  beatThis,
  BT_CHUNK,
  BT_MELS,
  BT_SAMPLE_RATE,
  chunkStarts,
  decimate2,
  framesToTimes,
  logMelSpectrogram,
  pickPeaks,
  predictFrames,
  type BeatModel
} from '../src/core/beatThis'
import { aiBeats } from '../src/core/djAnalysis'

/**
 * La parte di Beat This! scritta in TypeScript deve dare gli stessi numeri dell'originale in Python:
 * tests/fixtures/beat-this-mel.json viene da beat_this.preprocessing.LogMelSpect e da split_piece
 * (segnale: 440 Hz + 3 kHz che si spegne, 1 secondo a 22.050 Hz).
 */
const fix = JSON.parse(readFileSync('tests/fixtures/beat-this-mel.json', 'utf8')) as {
  frames: number
  mel: [number, number, number][]
  starts: Record<string, number[]>
}

describe('Beat This: spettrogramma e pezzi come l\'originale', () => {
  it('spettrogramma log-mel uguale a quello di torchaudio', () => {
    const sr = BT_SAMPLE_RATE
    const x = new Float32Array(sr)
    for (let i = 0; i < sr; i++) {
      const t = i / sr
      x[i] = 0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.2 * Math.sin(2 * Math.PI * 3000 * t) * Math.exp(-t * 2)
    }
    const s = logMelSpectrogram(x)
    expect(s.length / BT_MELS).toBe(fix.frames)
    for (const [f, b, v] of fix.mel) expect(s[f * BT_MELS + b]).toBeCloseTo(v, 3)
  })

  it('pezzi da 30 secondi con bordo di 6 fotogrammi, come split_piece', () => {
    for (const [frames, starts] of Object.entries(fix.starts)) expect(chunkStarts(Number(frames))).toEqual(starts)
  })

  it('il passaggio da 44,1 a 22,05 kHz tiene i bassi e toglie quello che non ci sta', () => {
    const sr = 44100
    const tone = (f: number): Float32Array => Float32Array.from({ length: sr }, (_, i) => Math.sin((2 * Math.PI * f * i) / sr))
    const level = (x: Float32Array): number => Math.sqrt(x.slice(1000, -1000).reduce((a, v) => a + v * v, 0) / (x.length - 2000))
    expect(level(decimate2(tone(1000)))).toBeCloseTo(Math.SQRT1_2, 2)
    expect(level(decimate2(tone(9000)))).toBeGreaterThan(0.65)
    expect(level(decimate2(tone(15000)))).toBeLessThan(0.01)
  })

  it('picchi: massimi sopra zero a ±3 fotogrammi, i vicini diventano uno', () => {
    const l = new Float32Array(40).fill(-5)
    l[5] = 2
    l[7] = 1 // a 2 fotogrammi da un picco più alto: non conta
    l[20] = 3
    l[21] = 3 // pari e attaccati: uno solo, nel mezzo
    l[30] = -0.5 // sotto zero
    expect(pickPeaks(l)).toEqual([5, 20.5])
  })

  it('ogni "uno" va sul battito più vicino', () => {
    const b = new Float32Array(200).fill(-5)
    const d = new Float32Array(200).fill(-5)
    for (let f = 10; f < 200; f += 25) b[f] = 3
    d[36] = 2 // vicino al battito del fotogramma 35
    d[135] = 2
    const r = framesToTimes(b, d)
    expect(r.beats[0]).toBe(0.2)
    expect(r.downbeats).toEqual([0.7, 2.7])
  })

  it('il brano passa al modello a pezzi e le risposte si rimettono insieme', async () => {
    const frames = 3501
    const spect = new Float32Array(frames * BT_MELS)
    // il "modello" risponde con l'indice assoluto del fotogramma, letto dal primo valore di ogni riga
    for (let f = 0; f < frames; f++) spect[f * BT_MELS] = f
    const model: BeatModel = async (x) => {
      expect(x.length).toBe(BT_CHUNK * BT_MELS)
      const beat = new Float32Array(BT_CHUNK)
      for (let i = 0; i < BT_CHUNK; i++) beat[i] = x[i * BT_MELS]
      return { beat, downbeat: beat }
    }
    const r = await predictFrames(spect, model)
    for (let f = 1; f < frames; f++) expect(r.beat[f]).toBe(f)
  })
})

/** Segnale di prova uguale a tools/beat-this/segnale_prova.py. */
function segnaleProva(): Float32Array {
  const SR = 22050
  const BPM = 120
  const SECONDI = 40
  const INIZIO = 0.37
  const n = SR * SECONDI
  const x = new Float64Array(n)
  const beat = 60 / BPM
  let seme = 12345
  const rnd = (): number => {
    seme = (seme * 1103515245 + 12345) % 2147483648
    return (seme / 2147483648) * 2 - 1
  }
  const rumore = Array.from({ length: Math.trunc(0.12 * SR) }, rnd)
  const add = (i0: number, v: (j: number) => number, m: number): void => {
    for (let j = 0; j < m && i0 + j < n; j++) x[i0 + j] += v(j)
  }
  let k = 0
  let t = INIZIO
  while (t < SECONDI - 1) {
    const i0 = Math.round(t * SR)
    const uno = k % 4 === 0
    const mc = Math.trunc(0.25 * SR)
    add(i0, (j) => {
      const tt = j / SR
      return Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 12) * (uno ? 1 : 0.6)
    }, mc)
    if (k % 4 === 1 || k % 4 === 3) add(i0, (j) => 0.35 * rumore[j] * Math.exp((-j / SR) * 25), rumore.length)
    for (const o of [0, 0.5]) add(Math.round((t + o * beat) * SR), (j) => 0.12 * rumore[j], Math.trunc(0.03 * SR))
    if (uno) {
      const nota = [55, 65.41, 73.42, 49][Math.trunc(k / 4) % 4]
      add(i0, (j) => {
        const tt = j / SR
        return 0.25 * Math.sin(2 * Math.PI * nota * tt) * Math.min(1, tt * 50)
      }, Math.trunc(4 * beat * SR))
    }
    k++
    t = INIZIO + k * beat
  }
  let max = 1e-9
  for (const v of x) max = Math.max(max, Math.abs(v))
  return Float32Array.from(x, (v) => (v / max) * 0.8)
}

const MODEL = 'modelli/beat-this-small.onnx'
const REF = 'tests/fixtures/beat-this-riferimento.json'

describe('Beat This: il modello vero', () => {
  it.skipIf(!existsSync(MODEL) || !existsSync(REF))('trova gli stessi battiti e "uno" dell\'originale in Python', async () => {
    const ort = createRequire(import.meta.url)('onnxruntime-node') as typeof import('onnxruntime-node')
    const session = await ort.InferenceSession.create(MODEL, { intraOpNumThreads: 2 })
    const model: BeatModel = async (spect) => {
      const r = await session.run({ spect: new ort.Tensor('float32', spect, [1, BT_CHUNK, BT_MELS]) })
      return { beat: r.beat.data as Float32Array, downbeat: r.downbeat.data as Float32Array }
    }
    // il segnale è a 22.050 Hz: lo si porta a 44,1 kHz ripetendo i campioni, come se arrivasse da ffmpeg
    const s22 = segnaleProva()
    const s44 = new Float32Array(s22.length * 2)
    for (let i = 0; i < s22.length; i++) s44[2 * i] = s44[2 * i + 1] = s22[i]
    const r = await beatThis(s44, model)
    const ref = JSON.parse(readFileSync(REF, 'utf8')) as { beats: number[]; downbeats: number[] }
    const close = (a: number[], b: number[]): number => a.filter((t) => b.some((u) => Math.abs(u - t) <= 0.021)).length
    expect(close(r.beats, ref.beats)).toBeGreaterThanOrEqual(ref.beats.length - 2)
    expect(close(r.downbeats, ref.downbeats)).toBeGreaterThanOrEqual(ref.downbeats.length - 1)
    const a = aiBeats(r, 0, 40)!
    expect(a.bpm).toBeCloseTo(120, 0)
    expect(a.confidence).toBeGreaterThan(0.9)
    // gli "uno" del segnale cadono ogni 2 secondi da 0,37 s
    for (const d of a.downbeats) expect(Math.abs(((d - 0.37 + 1) % 2) - 1)).toBeLessThan(0.05)
  }, 120_000)
})

describe('dalla piccola AI alla griglia del Mix DJ', () => {
  const beatsAt = (n: number, from = 1, step = 0.5): number[] => Array.from({ length: n }, (_, i) => from + i * step)

  it('BPM e affidabilità dai battiti; "uno" ogni 4 anche dove l\'AI ne salta qualcuno', () => {
    const beats = beatsAt(64)
    const downbeats = [beats[0], beats[4], beats[16], beats[20], beats[24]] // mancano 8 e 12, e dopo il 24
    const r = aiBeats({ beats, downbeats }, 0, 40)!
    expect(r.bpm).toBeCloseTo(120, 5)
    expect(r.confidence).toBe(1)
    expect(r.downbeats).toEqual(beatsAt(16, 1, 2))
  })

  it('primo "uno" trovato a metà: prima si torna indietro di 4 in 4; doppioni vicini scartati', () => {
    const beats = beatsAt(40)
    const r = aiBeats({ beats, downbeats: [beats[9], beats[10], beats[13], beats[17]] }, 0, 40)!
    expect(r.downbeats.slice(0, 5)).toEqual([beats[1], beats[5], beats[9], beats[13], beats[17]])
  })

  it('una battuta "storta" da 2 battiti resta com\'è: il mix segue il brano vero', () => {
    const beats = beatsAt(40)
    // battute da 4, poi una da 2, poi di nuovo da 4
    const r = aiBeats({ beats, downbeats: [beats[0], beats[4], beats[8], beats[10], beats[14], beats[18]] }, 0, 40)!
    // 8 -> 10 è troppo vicino (meno di 3 battiti): l'AI lo segna ma vale il successivo a distanza giusta
    expect(r.downbeats).toContain(beats[14])
    expect(r.downbeats).not.toContain(beats[12])
  })

  it('pochi battiti o tempo assurdo: niente (si usa Essentia)', () => {
    expect(aiBeats({ beats: beatsAt(10), downbeats: [] }, 0, 40)).toBeNull()
    expect(aiBeats({ beats: beatsAt(40, 1, 0.1), downbeats: [] }, 0, 40)).toBeNull()
  })

  it('battiti irregolari: affidabilità bassa', () => {
    let t = 1
    let seme = 7
    const rnd = (): number => (seme = (seme * 1103515245 + 12345) % 2147483648) / 2147483648
    const beats = Array.from({ length: 60 }, () => (t += 0.3 + 0.4 * rnd()))
    expect(aiBeats({ beats, downbeats: [] }, 0, 100)!.confidence).toBeLessThan(0.6)
  })
})
