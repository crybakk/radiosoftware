/**
 * Famiglie di generi, per il Mix DJ: un DJ non mette a tempo un brano hard rock sopra uno disco, anche se i BPM
 * coincidono. Tra famiglie lontane il passaggio resta una sfumatura pulita.
 *
 * I generi vengono dal file, da MusicBrainz, Discogs, Last.fm e dalle etichette messe a mano (vedi trackGenres):
 * contano i primi tre, che sono i più rappresentativi. Un brano senza generi conosciuti va d'accordo con tutti.
 */
import { trackGenres } from './aiRotation'
import type { Track } from './types'

export type GenreFamily = 'rock' | 'metal' | 'pop' | 'dance' | 'soul' | 'jazz' | 'hiphop' | 'folk' | 'latin' | 'classica' | 'ambient' | 'reggae'

/** Parole che indicano la famiglia (la prima regola che corrisponde vince, quindi le più specifiche prima). */
const RULES: [RegExp, GenreFamily][] = [
  [/metal|nwobhm|thrash|grindcore/, 'metal'],
  [/hip ?hop|\brap\b|\btrap\b|grime|drill/, 'hiphop'],
  [/reggae|\bska\b|\bdub\b|dancehall|rocksteady/, 'reggae'],
  [/rock|punk|grunge|\bprog\b|\baor\b|new wave|britpop|shoegaze|merseybeat|surf/, 'rock'],
  [/house|techno|trance|\bedm\b|electro|dance|italo|drum and bass|dubstep|garage|hi-nrg|club/, 'dance'],
  [/disco|funk|soul|r&b|rhythm and blues|motown|gospel|boogie/, 'soul'],
  [/jazz|swing|blues|bebop|bossa|lounge/, 'jazz'],
  [/ambient|new age|downtempo|chill|easy listening/, 'ambient'],
  [/classical|classica|baroque(?! pop)|opera\b|orchestral|chamber|soundtrack|colonna sonora/, 'classica'],
  [/latin|salsa|reggaeton|bachata|merengue|cumbia|flamenco|tango|canción/, 'latin'],
  [/country|folk|americana|bluegrass|celtic|cantautor|singer-songwriter/, 'folk'],
  [/pop|ballad|chanson|canzone|schlager|melodic/, 'pop'],
  [/indie|alternative|psychedelic|experimental/, 'rock']
]

/** Famiglie che stanno bene insieme in un mix a tempo (oltre alla stessa famiglia). */
const NEAR: [GenreFamily, GenreFamily][] = [
  ['rock', 'metal'],
  ['rock', 'pop'],
  ['rock', 'folk'],
  ['pop', 'dance'],
  ['pop', 'soul'],
  ['pop', 'latin'],
  ['pop', 'folk'],
  ['soul', 'dance'],
  ['soul', 'jazz'],
  ['soul', 'hiphop'],
  ['dance', 'hiphop'],
  ['dance', 'latin'],
  ['jazz', 'ambient'],
  ['ambient', 'classica'],
  ['reggae', 'hiphop'],
  ['reggae', 'latin']
]

export function genreFamily(genre: string): GenreFamily | null {
  const g = genre.toLowerCase()
  for (const [re, fam] of RULES) if (re.test(g)) return fam
  return null
}

type GenreFields = Pick<Track, 'genre' | 'mbGenres' | 'dcGenres' | 'lfmTags' | 'userTags'>

/** Famiglie del brano (dai primi tre generi riconosciuti). */
export function trackFamilies(t: GenreFields): GenreFamily[] {
  const out: GenreFamily[] = []
  let used = 0
  for (const g of trackGenres(t)) {
    const f = genreFamily(g)
    if (!f) continue
    if (!out.includes(f)) out.push(f)
    if (++used >= 3) break
  }
  return out
}

const near = (a: GenreFamily, b: GenreFamily): boolean => a === b || NEAR.some(([x, y]) => (x === a && y === b) || (x === b && y === a))

/** Vero se i due brani si possono mettere a tempo uno sull'altro senza stonare di genere. */
export function genresCompatible(a: GenreFields, b: GenreFields): boolean {
  const fa = trackFamilies(a)
  const fb = trackFamilies(b)
  if (!fa.length || !fb.length) return true
  return fa.some((x) => fb.some((y) => near(x, y)))
}
