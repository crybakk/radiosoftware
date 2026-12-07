// Ricerca nell'elenco degli artisti della selezione brani (In onda).

/** Testo per confrontare i nomi: minuscolo e senza accenti. */
const piano = (t: string): string => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim()

/** Artisti che contengono il testo scritto: prima quelli che iniziano così, poi gli altri (in ordine alfabetico). */
export function filtraArtisti<T extends { name: string }>(artisti: T[], testo: string): T[] {
  const q = piano(testo)
  if (!q) return artisti
  const inizio: T[] = []
  const dentro: T[] = []
  for (const a of artisti) {
    const n = piano(a.name)
    if (n.startsWith(q)) inizio.push(a)
    else if (n.includes(q)) dentro.push(a)
  }
  return [...inizio, ...dentro]
}
