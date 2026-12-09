import { describe, expect, it } from 'vitest'
import { BT_MELS } from '../src/core/beatThis'
import { findLoops } from '../src/core/djAnalysis'
import { planMix, voiceClash, type MixPlan } from '../src/core/djMix'
import { predictVoice, voiceBetween, voiceSegments } from '../src/core/voce'
import type { Track } from '../src/core/types'
import { makeTrack } from './helpers'

describe('AI della voce: dai logit ai tratti cantati', () => {
  it('riempie le pause brevi e scarta i lampi', () => {
    const l = new Float32Array(200).fill(-1)
    l.fill(1, 10, 40) // 1-4 s
    l.fill(1, 50, 80) // pausa di 1 s: si unisce
    l.fill(1, 120, 125) // mezzo secondo da solo: si scarta
    l.fill(1, 150, 200) // fino alla fine
    expect(voiceSegments(l)).toEqual([
      [1, 8],
      [15, 20]
    ])
    expect(voiceBetween([[1, 8]], 0, 3)).toBe(2)
  })

  it('fa girare il modello a pezzi di 30 s e rimette le risposte al loro posto', async () => {
    const frames = 3502
    const spect = new Float32Array(frames * BT_MELS)
    for (let f = 0; f < frames; f++) spect[f * BT_MELS] = f
    const sizes: number[] = []
    // modello finto: per ogni gruppo di 5 fotogrammi risponde con il numero del primo fotogramma
    const out = await predictVoice(spect, async (x, n) => {
      sizes.push(n)
      const y = new Float32Array(n / 5)
      for (let i = 0; i < n / 5; i++) y[i] = x[i * 5 * BT_MELS]
      return y
    })
    expect(sizes).toEqual([1500, 1500, 505])
    expect(out.length).toBe(701)
    for (const i of [0, 299, 300, 600, 700]) expect(out[i]).toBe(i * 5)
  })
})

function vocalTrack(vocals: [number, number][] | undefined, p: { intro?: number; outro?: number; loopStart?: number } = {}): Track {
  const bpm = 120
  const bar = 2
  const bars = 96
  const first = 1
  const end = first + bars * bar
  return makeTrack({
    cueIn: 0.5,
    cueOut: end,
    duration: end + 1,
    mixPoint: end - 5,
    dj: {
      bpm,
      firstDownbeat: first,
      gridConfidence: 0.98,
      key: '8A',
      energy: 7,
      introEnd: first + (p.intro ?? 16) * bar,
      outroStart: first + (bars - (p.outro ?? 16)) * bar,
      ...(p.loopStart ? { loopStart: p.loopStart } : {}),
      ...(vocals ? { vocals } : {})
    }
  })
}

describe('Mix DJ con la voce', () => {
  const always: [number, number][] = [[0, 1000]]

  it('senza voci note il piano resta quello di prima', () => {
    const d = planMix(vocalTrack(undefined), vocalTrack(undefined), 0.06, 'dj')
    expect(d.ok && d.plan.loop).toBe(null)
    expect(d.ok && d.plan.bars).toBe(16)
  })

  it('con un brano strumentale nessuna sovrapposizione', () => {
    const d = planMix(vocalTrack(always), vocalTrack([]), 0.06, 'dj') as { ok: true; plan: MixPlan }
    expect(voiceClash(d.plan, always, [])).toBe(0)
    expect(d.plan.bars).toBe(16)
  })

  it('A canta fino alla fine e B subito: usa il loop senza voce di A', () => {
    // A canta ovunque tranne le battute 60-64 (dove l'analisi ha trovato il loop)
    const a = vocalTrack(
      [
        [0, 1 + 60 * 2],
        [1 + 64 * 2, 1000]
      ],
      { loopStart: 1 + 60 * 2 }
    )
    const b = vocalTrack(always)
    const d = planMix(a, b, 0.06, 'dj') as { ok: true; plan: MixPlan }
    expect(d.ok).toBe(true)
    expect(d.plan.loop).toEqual({ start: 121, end: 129 })
    expect(voiceClash(d.plan, a.dj!.vocals!, always)).toBeLessThanOrEqual(2)
  })

  it('A canta nell\'outro ma non alla fine: basta un mix più corto', () => {
    // outro di 16 battute (da 161 s a 193 s), voce fino a 177 s: le ultime 8 battute sono libere
    const a = vocalTrack([[0, 177]])
    const b = vocalTrack(always)
    const d = planMix(a, b, 0.06, 'dj') as { ok: true; plan: MixPlan }
    expect(d.ok).toBe(true)
    expect(d.plan.bars).toBe(8)
    expect(d.plan.aStart).toBe(177)
  })

  it('voci ovunque: niente mix a tempo, tranne al livello Remix', () => {
    const a = vocalTrack(always)
    const b = vocalTrack(always)
    const dj = planMix(a, b, 0.06, 'dj')
    expect(dj.ok).toBe(false)
    expect(!dj.ok && dj.reason).toMatch(/voci/)
    expect(planMix(a, b, 0.06, 'remix').ok).toBe(true)
  })

  it('il loop d\'uscita non cade dove si canta', () => {
    const downbeats = Array.from({ length: 41 }, (_, i) => i * 2)
    const chord = (k: number): number[] => Array.from({ length: 12 }, (_, j) => (j === k % 12 ? 1 : 0.05))
    const chroma = Array.from({ length: 40 }, (_, i) => chord(i))
    const energy = Array.from({ length: 40 }, (_, i) => (i >= 36 ? 0.2 : 1))
    chroma[28] = chord(24)
    chroma[20] = chord(16)
    expect(findLoops(chroma, energy, downbeats, 72).loopStart).toBe(48)
    // si canta tra 48 e 56 s: vince il loop più indietro (battute 16-19)
    expect(findLoops(chroma, energy, downbeats, 72, [[48, 56]]).loopStart).toBe(32)
  })
})
