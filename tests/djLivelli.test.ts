import { describe, expect, it } from 'vitest'
import { planExit, planMix, planTransition, type MixPlan } from '../src/core/djMix'
import type { DjAnalysis } from '../src/core/djAnalysis'
import { genreFamily, genresCompatible } from '../src/core/genreFamily'
import type { Track } from '../src/core/types'
import { makeTrack } from './helpers'

function djTrack(p: { bpm?: number; intro?: number; outro?: number; bars?: number; dj?: Partial<DjAnalysis>; t?: Partial<Track> } = {}): Track {
  const bpm = p.bpm ?? 124
  const bar = (4 * 60) / bpm
  const bars = p.bars ?? 96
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
      ...p.dj
    },
    ...p.t
  })
}

describe('livelli del Mix DJ', () => {
  it('conservativo: mai a tempo, sfumatura pulita', () => {
    const d = planTransition(djTrack(), djTrack(), { level: 'conservativo' })
    expect(d.ok).toBe(false)
  })

  it('morbido: 8 battute, niente effetti nemmeno quando toccherebbe', () => {
    const d = planTransition(djTrack(), djTrack({ intro: 32 }), { level: 'morbido' })
    expect(d.ok && d.plan.bars).toBe(8)
    const far = planTransition(djTrack(), djTrack({ bpm: 90 }), { level: 'morbido', sinceShowy: 10 })
    expect(far.ok).toBe(false)
  })

  it('dj: 16 battute con intro lunga (come prima); remix: fino a 32', () => {
    const b = djTrack({ intro: 32, bars: 128 })
    const a = djTrack({ outro: 32, bars: 128 })
    expect((planMix(a, b, 0.06, 'dj') as { plan: MixPlan }).plan.bars).toBe(16)
    expect((planMix(a, b, 0.06, 'remix') as { plan: MixPlan }).plan.bars).toBe(32)
    expect((planMix(a, djTrack({ intro: 4 }), 0.06, 'remix') as { plan: MixPlan }).plan.bars).toBe(16)
  })

  it('remix: effetti vistosi ogni 2 cambi invece che ogni 4', () => {
    const far = djTrack({ bpm: 90 })
    expect(planTransition(djTrack(), far, { level: 'dj', sinceShowy: 1 }).ok).toBe(false)
    expect(planTransition(djTrack(), far, { level: 'remix', sinceShowy: 1 }).ok).toBe(true)
  })
})

describe('generi lontani', () => {
  it('famiglie dei generi', () => {
    expect(genreFamily('pop rock')).toBe('rock')
    expect(genreFamily('heavy metal')).toBe('metal')
    expect(genreFamily('baroque pop')).toBe('pop')
    expect(genreFamily('disco')).toBe('soul')
    expect(genreFamily('house')).toBe('dance')
    expect(genreFamily('blues rock')).toBe('rock')
    expect(genreFamily('vocal jazz')).toBe('jazz')
    expect(genreFamily('qualcosa')).toBeNull()
  })

  it('generi vicini si mixano a tempo, lontani no; senza generi va bene tutto', () => {
    const g = (genre: string): Pick<Track, 'genre' | 'mbGenres' | 'dcGenres' | 'lfmTags' | 'userTags'> => ({ genre, mbGenres: '', dcGenres: '', lfmTags: '', userTags: '' })
    expect(genresCompatible(g('hard rock'), g('pop rock'))).toBe(true)
    expect(genresCompatible(g('disco'), g('house'))).toBe(true)
    expect(genresCompatible(g('heavy metal'), g('disco'))).toBe(false)
    expect(genresCompatible(g('jazz'), g('techno'))).toBe(false)
    expect(genresCompatible(g(''), g('techno'))).toBe(true)
  })

  it('metal su disco: niente mix a tempo anche con gli stessi BPM', () => {
    const a = djTrack({ t: { genre: 'heavy metal' } })
    const b = djTrack({ t: { genre: 'disco' } })
    const d = planMix(a, b)
    expect(d.ok).toBe(false)
    expect(planTransition(a, b, { sinceShowy: 0 }).ok).toBe(false)
  })
})

describe('jingle e spot', () => {
  it('mai a tempo; ogni tanto il brano esce con un effetto e il jingle parte dopo, senza sovrapporsi', () => {
    const jingle = makeTrack({ kind: 'jingle', cueIn: 0, cueOut: 8, duration: 8 })
    expect(planTransition(djTrack(), jingle, { sinceShowy: 0 }).ok).toBe(false)
    const d = planTransition(djTrack(), jingle, { sinceShowy: 10 })
    expect(d.ok).toBe(true)
    const plan = (d as { plan: MixPlan }).plan
    expect(['echo', 'reverb', 'brake']).toContain(plan.style)
    expect(plan.bIn).toBeGreaterThanOrEqual(plan.seconds)
    expect(planTransition(djTrack(), jingle, { sinceShowy: 10, force: 'blend' }).ok).toBe(false)
    const spot = makeTrack({ kind: 'spot', cueIn: 0, cueOut: 30, duration: 30 })
    const e = planExit(djTrack(), spot, 'echo')
    expect(e.ok && e.plan.bIn >= e.plan.seconds).toBe(true)
  })

  it('morbido e conservativo: niente effetti prima dei jingle', () => {
    const jingle = makeTrack({ kind: 'jingle', cueIn: 0, cueOut: 8, duration: 8 })
    expect(planTransition(djTrack(), jingle, { sinceShowy: 10, level: 'morbido' }).ok).toBe(false)
    expect(planTransition(djTrack(), jingle, { sinceShowy: 10, level: 'conservativo' }).ok).toBe(false)
  })
})
