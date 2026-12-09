import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { demucsInverse, demucsSpec, DEMUCS_BINS, DEMUCS_FRAMES, DEMUCS_SEGMENT, voiceLabels } from '../src/core/demucs'

/** Stesso segnale di tools/demucs/esporta_onnx.py (segnale_prova). */
function testSignal(): [Float32Array, Float32Array] {
  const l = new Float32Array(DEMUCS_SEGMENT)
  const r = new Float32Array(DEMUCS_SEGMENT)
  for (let i = 0; i < DEMUCS_SEGMENT; i++) {
    const t = i / 44100
    l[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 1234 * t)
    r[i] = 0.3 * Math.sin(2 * Math.PI * 330 * t) + 0.1 * Math.sin(2 * Math.PI * 2345 * t * (1 + t / 10))
  }
  return [l, r]
}

const ref = JSON.parse(readFileSync(new URL('./fixtures/demucs-riferimento.json', import.meta.url), 'utf8')) as {
  step: number
  mag_bins: number
  mag_frame_step: number
  mag: number[][][]
  voce: number[][]
}

describe('Demucs: trasformate uguali a quelle di demucs (torch)', () => {
  const [l, r] = testSignal()
  const mag = demucsSpec(l, r)

  it('spettrogramma', () => {
    let worst = 0
    for (let c = 0; c < 4; c++)
      for (let k = 0; k < ref.mag_bins; k++)
        ref.mag[c][k].forEach((v, j) => {
          worst = Math.max(worst, Math.abs(mag[(c * DEMUCS_BINS + k) * DEMUCS_FRAMES + j * ref.mag_frame_step] - v))
        })
    expect(worst).toBeLessThan(2e-4)
  })

  it('trasformata inversa: dallo spettrogramma si torna al segnale (lontano dai bordi)', () => {
    const [a, b] = demucsInverse(mag)
    let worst = 0
    for (let i = 5000; i < DEMUCS_SEGMENT - 5000; i++) worst = Math.max(worst, Math.abs(a[i] - l[i]), Math.abs(b[i] - r[i]))
    expect(worst).toBeLessThan(1e-4)
  })

  // il modello vero (174 MB) non sta nel repository: la prova completa si fa solo se è sul disco
  const model = process.env.DEMUCS_MODEL
  it.skipIf(!model || !existsSync(model))('voce separata come in Python', async () => {
    const ort = createRequire(import.meta.url)('onnxruntime-node') as typeof import('onnxruntime-node')
    const s = await ort.InferenceSession.create(model!, { intraOpNumThreads: 2 })
    const mix = new Float32Array(2 * DEMUCS_SEGMENT)
    mix.set(l, 0)
    mix.set(r, DEMUCS_SEGMENT)
    const y = await s.run({ mix: new ort.Tensor('float32', mix, [1, 2, DEMUCS_SEGMENT]), mag: new ort.Tensor('float32', mag, [1, 4, DEMUCS_BINS, DEMUCS_FRAMES]) })
    const [vl, vr] = demucsInverse(y.spec.data as Float32Array)
    const w = y.wave.data as Float32Array
    let worst = 0
    ref.voce[0].forEach((v, j) => {
      const i = j * ref.step
      worst = Math.max(worst, Math.abs(vl[i] + w[i] - v), Math.abs(vr[i] + w[DEMUCS_SEGMENT + i] - ref.voce[1][j]))
    })
    expect(worst).toBeLessThan(1e-3)
  }, 120_000)
})

describe('Demucs: dove si canta', () => {
  it('voce forte = sì, voce assente o molto sotto la musica = no, niente lampi brevi', () => {
    const rate = 44100
    const n = rate * 6
    const mix = new Float32Array(n)
    const voice = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const music = 0.2 * Math.sin(2 * Math.PI * 110 * t)
      // voce tra 1 e 3 s; un lampo di 0,06 s a 4,5 s; voce debolissima a 5-6 s
      const v = t >= 1 && t < 3 ? 0.2 : t >= 4.5 && t < 4.56 ? 0.2 : t >= 5 ? 0.0005 : 0
      voice[i] = v * Math.sin(2 * Math.PI * 440 * t)
      mix[i] = music + voice[i]
    }
    const lab = voiceLabels(voice, mix)
    const at = (s: number): number => lab[Math.round(s * 50)]
    expect(at(2)).toBe(1)
    expect(at(0.5)).toBe(0)
    expect(at(4.53)).toBe(0)
    expect(at(5.5)).toBe(0)
  })
})
