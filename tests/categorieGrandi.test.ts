import { describe, expect, it } from 'vitest'
import { BIG_CATEGORIES, bigCategoriesOf, categoryOfGenre, inCategory, trackCategories } from '../src/core/categories'

const t = (o: Partial<{ genre: string; mbGenres: string; dcGenres: string; lfmTags: string; userTags: string }>) => ({
  genre: '',
  mbGenres: '',
  dcGenres: '',
  lfmTags: '',
  userTags: '',
  ...o
})

describe('categorie grandi (16/12/2026)', () => {
  it('sono 18', () => {
    expect(BIG_CATEGORIES).toHaveLength(18)
  })

  it('ogni genere dettagliato finisce nella sua categoria, le parole che non sono generi in nessuna', () => {
    expect(categoryOfGenre('classic rock')).toBe('Rock')
    expect(categoryOfGenre('Italian Progressive Rock')).toBe('Rock progressivo')
    expect(categoryOfGenre('singer-songwriter')).toBe('Cantautori')
    expect(categoryOfGenre('hip-hop')).toBe('Hip hop e rap')
    expect(categoryOfGenre('heavy metal')).toBe('Metal')
    expect(categoryOfGenre('contemporary r&b')).toBe('Soul e R&B')
    expect(categoryOfGenre('bossa nova')).toBe('Jazz')
    expect(categoryOfGenre('stage & screen')).toBe('Colonne sonore e musical')
    expect(categoryOfGenre('canción melódica')).toBe('Latina')
    expect(categoryOfGenre('eurodance')).toBe('Dance ed elettronica')
    for (const g of ['80s', 'british', 'female vocalists', 'piano', 'other']) expect(categoryOfGenre(g)).toBeNull()
  })

  it('Italiana si aggiunge al genere, le etichette tue restano a sé', () => {
    const x = t({ genre: 'Pop', lfmTags: 'italian, 80s', userTags: 'estate' })
    expect(bigCategoriesOf(x)).toEqual(['Pop', 'Italiana'])
    expect(trackCategories(x)).toEqual(['Pop', 'Italiana', 'estate'])
  })

  it('filtra per categoria grande, etichetta tua o genere dettagliato salvato prima', () => {
    const x = t({ genre: 'Rock', mbGenres: 'classic rock', userTags: 'Novità' })
    expect(inCategory(x, 'rock')).toBe(true)
    expect(inCategory(x, 'Pop')).toBe(false)
    expect(inCategory(x, 'novita')).toBe(true)
    expect(inCategory(x, 'classic rock')).toBe(true)
    expect(inCategory(x, '')).toBe(true)
    // un'etichetta tua con il nome di una categoria grande conta anche se i generi dicono altro
    expect(inCategory(t({ genre: 'Jazz', userTags: 'pop' }), 'Pop')).toBe(true)
  })
})
