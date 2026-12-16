/**
 * Le categorie grandi della musica (deciso il 16/12/2026): i generi del file e dei servizi (MusicBrainz, Discogs,
 * Last.fm) erano più di mille, molti con pochi brani o che non erano nemmeno generi ("80s", "british", "piano").
 * Ora ogni genere trovato finisce in una di 18 categorie; i generi dettagliati restano salvati e la ricerca li trova.
 * Le etichette scritte a mano restano categorie a sé.
 */
import type { Track } from './types'

export type GenreFields = Pick<Track, 'genre' | 'mbGenres' | 'dcGenres' | 'lfmTags' | 'userTags'>

/** Le categorie, nell'ordine in cui le regole si provano (le più specifiche prima: la prima che corrisponde vince). */
const RULES: [RegExp, string][] = [
  [/metal|nwobhm|thrash|grindcore/, 'Metal'],
  [/hip[ -]?hop|\brap\b|\btrap\b|grime|drill/, 'Hip hop e rap'],
  [/reggae|\bska\b|\bdub\b|dancehall|rocksteady/, 'Reggae'],
  [/prog|art rock|symphonic/, 'Rock progressivo'],
  [/cantautor|singer-songwriter|chanson/, 'Cantautori'],
  [/rock|punk|grunge|\baor\b|new wave|britpop|shoegaze|merseybeat|surf|indie|alternative|psychedelic|\bmod\b/, 'Rock'],
  [/house|techno|trance|\bedm\b|electro|dance|italo|drum and bass|dubstep|garage|hi-nrg|club|synth|breakbeat|hardcore/, 'Dance ed elettronica'],
  [/disco|funk|boogie/, 'Disco e funk'],
  [/soul|r&b|\brnb\b|rhythm and blues|rhythm & blues|motown|gospel|quiet storm/, 'Soul e R&B'],
  [/blues/, 'Blues'],
  [/jazz|swing|bebop|hard bop|bossa|lounge|big band|dixieland|fusion/, 'Jazz'],
  [/ambient|new age|downtempo|chill|easy listening/, 'Atmosfera e relax'],
  [/soundtrack|stage & screen|musical|colonna sonora|\bscore\b/, 'Colonne sonore e musical'],
  [/classical|classica|baroque(?! pop)|\bopera\b|orchestral|chamber/, 'Classica'],
  [/latin|salsa|reggaeton|bachata|merengue|cumbia|flamenco|tango|canción|samba|\bmpb\b/, 'Latina'],
  [/country|folk|americana|bluegrass|celtic|\bworld\b|ethnic/, 'Folk, country e world'],
  [/pop|ballad|schlager|melodic|oldies|musica leggera/, 'Pop']
]

/** Musica italiana: una categoria in più, che si aggiunge al genere (un brano pop italiano è Pop e Italiana). */
const ITALIAN = /ital|napoletan|musica leggera/

/** Tutte le categorie grandi, in ordine alfabetico. */
export const BIG_CATEGORIES: readonly string[] = [...new Set([...RULES.map(([, c]) => c), 'Italiana'])].sort((a, b) => a.localeCompare(b, 'it'))

const BIG_BY_KEY = new Map(BIG_CATEGORIES.map((c) => [c.toLowerCase(), c]))

/** La categoria grande con questo nome (senza badare alle maiuscole), o null se non è una di loro. */
export function bigCategory(name: string): string | null {
  return BIG_BY_KEY.get(name.trim().toLowerCase()) ?? null
}

/** Categoria grande di un genere dettagliato (null = non è un genere: anni, nazionalità, strumenti…). */
export function categoryOfGenre(genre: string): string | null {
  const g = genre.toLowerCase()
  for (const [re, c] of RULES) if (re.test(g)) return c
  return null
}

const split = (s: string | null | undefined): string[] =>
  String(s ?? '')
    .split(/[,;/]/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)

/** Etichette scritte a mano del brano (in minuscolo). */
export function userTagsOf(t: Pick<Track, 'userTags'>): string[] {
  return [...new Set(split(t.userTags))]
}

/** Categorie grandi del brano (dai generi del file e dei servizi; le etichette tue contano a parte). */
export function bigCategoriesOf(t: GenreFields): string[] {
  const out = new Set<string>()
  for (const g of [...split(t.genre), ...split(t.mbGenres), ...split(t.dcGenres), ...split(t.lfmTags)]) {
    const c = categoryOfGenre(g)
    if (c) out.add(c)
    if (ITALIAN.test(g)) out.add('Italiana')
  }
  return [...out]
}

/** Categorie del brano: le grandi più le etichette tue. */
export function trackCategories(t: GenreFields): string[] {
  const big = bigCategoriesOf(t)
  const bigKeys = new Set(big.map((c) => c.toLowerCase()))
  return [...big, ...userTagsOf(t).filter((u) => !bigKeys.has(u))]
}

/** Toglie maiuscole e accenti (come perRicerca del database), per confrontare etichette e generi. */
const plain = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

/**
 * Vero se il brano sta nella categoria. Una categoria grande vale per i brani che ci finiscono dentro (più quelli
 * con un'etichetta tua con lo stesso nome); qualunque altro nome (etichetta tua, o un genere dettagliato scelto
 * prima di questa modifica in eventi e rotazioni già salvati) si cerca nel testo dei generi come una volta.
 */
export function inCategory(t: GenreFields, name: string): boolean {
  const n = name.trim()
  if (!n) return true
  const big = bigCategory(n)
  if (big) return bigCategoriesOf(t).includes(big) || userTagsOf(t).includes(big.toLowerCase())
  return plain(`${t.genre},${t.mbGenres},${t.dcGenres},${t.lfmTags},${t.userTags}`).includes(plain(n))
}
