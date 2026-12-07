import { describe, expect, it } from 'vitest'
import { filtraArtisti } from '../src/renderer/src/artisti'

describe('elenco artisti della selezione brani', () => {
  const artisti = ['Adriano Celentano', 'Battiato', 'Lucio Battisti', 'Mina', 'Minacelentano', 'Mía Martini'].map((name) => ({ name }))
  it('senza testo li mostra tutti, anche migliaia (niente limite)', () => {
    const tanti = Array.from({ length: 2000 }, (_, i) => ({ name: `A${i}` }))
    expect(filtraArtisti(tanti, '')).toHaveLength(2000)
  })
  it('prima chi inizia con le lettere scritte, poi chi le contiene; senza accenti e maiuscole', () => {
    expect(filtraArtisti(artisti, 'batt').map((a) => a.name)).toEqual(['Battiato', 'Lucio Battisti'])
    expect(filtraArtisti(artisti, 'celentano').map((a) => a.name)).toEqual(['Adriano Celentano', 'Minacelentano'])
    expect(filtraArtisti(artisti, 'MIA').map((a) => a.name)).toEqual(['Mía Martini'])
    expect(filtraArtisti(artisti, 'zzz')).toEqual([])
  })
})
