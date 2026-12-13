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

/** Altezza fissa di una riga dell'elenco (px): deve restare uguale a `.elenco-artisti li` nel CSS. */
export const RIGA_ARTISTA = 34

/**
 * Righe da disegnare dell'elenco: solo quelle che si vedono più qualcuna sopra e sotto, così anche con
 * migliaia di artisti l'elenco resta leggero. Tutti restano raggiungibili scorrendo.
 */
export function righeVisibili(scorrimento: number, altezza: number, totale: number, riga = RIGA_ARTISTA, margine = 8): { da: number; a: number } {
  if (totale <= 0) return { da: 0, a: 0 }
  const primo = Math.floor(Math.max(0, scorrimento) / riga)
  const quante = Math.ceil(Math.max(altezza, riga) / riga)
  const a = Math.min(totale, primo + quante + margine)
  const da = Math.max(0, Math.min(primo, a - quante) - margine)
  return { da, a }
}

/** Dove scorrere perché la riga `i` si veda tutta (come scrollIntoView "nearest"); null se si vede già. */
export function scorriA(i: number, scorrimento: number, altezza: number, riga = RIGA_ARTISTA): number | null {
  const cima = i * riga
  if (cima < scorrimento) return cima
  if (cima + riga > scorrimento + altezza) return cima + riga - altezza
  return null
}
