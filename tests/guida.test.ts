/** Guida d'uso (docs/GUIDA.md) e README devono restare coerenti: ogni ancora, file e immagine citati esistono. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { headings, renderMarkdown } from '../ponte/controllo/src/guidaMarkdown.ts'

const DOCS = join(import.meta.dirname, '..', 'docs')
const md = readFileSync(join(DOCS, 'GUIDA.md'), 'utf8')

describe('docs/GUIDA.md', () => {
  it('ogni link interno porta a un titolo che esiste', () => {
    const ids = new Set(headings(md).map((h) => h.id))
    const links = [...renderMarkdown(md).matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
    expect(links.length).toBeGreaterThan(10)
    expect(links.filter((l) => !ids.has(decodeURIComponent(l)))).toEqual([])
  })

  it('ogni immagine citata è nella cartella docs/immagini', () => {
    const imgs = [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1])
    expect(imgs.every((i) => i.startsWith('immagini/'))).toBe(true)
    expect(imgs.filter((i) => !existsSync(join(DOCS, i)))).toEqual([])
  })

  it("ha l'indice (il pannello ci torna con il tasto in alto)", () => {
    expect(headings(md).some((h) => h.id === 'indice')).toBe(true)
  })
})

describe('README.md', () => {
  const RADICE = join(import.meta.dirname, '..')
  const readme = readFileSync(join(RADICE, 'README.md'), 'utf8')
  const link = [...readme.matchAll(/\]\(([^)\s]+)\)|src="([^"]+)"/g)].map((m) => m[1] ?? m[2]).filter((l) => !l.startsWith('https://'))

  it('ogni file e ogni immagine citata esiste', () => {
    expect(link.length).toBeGreaterThan(10)
    expect(link.filter((l) => !l.startsWith('#') && !existsSync(join(RADICE, l.split('#')[0])))).toEqual([])
  })

  it('ogni link a una sezione porta a un titolo che esiste', () => {
    const titoli = (testo: string): Set<string> => new Set(headings(testo).map((h) => h.id))
    const ids: Record<string, Set<string>> = { '': titoli(readme), 'docs/GUIDA.md': titoli(md) }
    const sezioni = link.filter((l) => l.includes('#')).map((l) => l.split('#'))
    expect(sezioni.length).toBeGreaterThan(10)
    expect(sezioni.filter(([file, id]) => !ids[file]?.has(decodeURIComponent(id))).map((s) => s.join('#'))).toEqual([])
  })
})
