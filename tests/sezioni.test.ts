import { describe, expect, it } from 'vitest'
import { describeParts, findParts } from '../src/core/sezioni'

/** Brano finto: per ogni pezzo battute, accordi (4 diversi a giro), volume e voce. */
function song(plan: { bars: number; chords: number; energy: number; voice: boolean }[]) {
  const downbeats: number[] = [0]
  const chroma: number[][] = []
  const energy: number[] = []
  const vocals: [number, number][] = []
  for (const p of plan) {
    const t0 = downbeats[downbeats.length - 1]
    for (let i = 0; i < p.bars; i++) {
      const k = p.chords + (i % 4)
      chroma.push(Array.from({ length: 12 }, (_, j) => (j === k % 12 ? 1 : j === (k + 7) % 12 ? 0.5 : 0.05)))
      energy.push(p.energy)
      downbeats.push(downbeats[downbeats.length - 1] + 2)
    }
    if (p.voice) vocals.push([t0, downbeats[downbeats.length - 1]])
  }
  return { downbeats, chroma, energy, vocals }
}

const intro = { bars: 8, chords: 0, energy: 0.5, voice: false }
const strofa = { bars: 16, chords: 2, energy: 0.8, voice: true }
const ritornello = { bars: 8, chords: 6, energy: 1, voice: true }
const pausa = { bars: 8, chords: 9, energy: 0.3, voice: false }
const finale = { bars: 8, chords: 0, energy: 0.7, voice: false }

describe('sezioni del brano', () => {
  it('riconosce intro, strofe, ritornelli, pausa e finale', () => {
    const s = song([intro, strofa, ritornello, strofa, ritornello, pausa, ritornello, finale])
    const parts = findParts(s.downbeats, s.chroma, s.energy, s.vocals)
    expect(parts.map((p) => p.kind)).toEqual(['intro', 'strofa', 'ritornello', 'strofa', 'ritornello', 'pausa', 'ritornello', 'finale'])
    expect(parts[0]).toEqual({ kind: 'intro', start: 0, end: 16 })
    expect(parts[parts.length - 1].start).toBe(2 * (8 + 16 + 8 + 16 + 8 + 8 + 8))
    expect(describeParts(parts)).toMatch(/^intro 0:00 · strofa 0:16 · ritornello 0:48/)
  })

  it("l'intro dura fino alla prima voce anche se il brano suona già pieno", () => {
    const s = song([{ ...intro, energy: 1 }, strofa, ritornello, strofa, ritornello, finale])
    const parts = findParts(s.downbeats, s.chroma, s.energy, s.vocals)
    expect(parts[0]).toEqual({ kind: 'intro', start: 0, end: 16 })
  })

  it('senza sapere dove si canta: intro e finale dal volume', () => {
    const s = song([intro, strofa, ritornello, strofa, ritornello, { ...finale, energy: 0.3 }])
    const parts = findParts(s.downbeats, s.chroma, s.energy)
    expect(parts[0].kind).toBe('intro')
    expect(parts[parts.length - 1].kind).toBe('finale')
  })

  it('brano troppo corto: nessuna sezione', () => {
    const s = song([{ ...strofa, bars: 12 }])
    expect(findParts(s.downbeats, s.chroma, s.energy, s.vocals)).toEqual([])
  })
})
