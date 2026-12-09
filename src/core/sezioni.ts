/**
 * Sezioni di un brano come le sentirebbe un DJ: intro, strofa, ritornello, pausa e finale.
 * Si ricavano da quello che l'analisi sa già battuta per battuta: gli accordi (croma), il volume e dove si canta
 * (AI della voce). Si ragiona a gruppi di 4 battute:
 * - intro: dall'inizio fino a dove si comincia a cantare (o a suonare pieno, se è strumentale);
 * - finale: da dopo l'ultima voce (o l'ultima parte piena) fino alla fine;
 * - pausa: nel mezzo, i gruppi molto più piani del resto (il "break");
 * - ritornello: i gruppi pieni che tornano uguali più volte nel brano; strofa: il resto.
 */

export type PartKind = 'intro' | 'strofa' | 'ritornello' | 'pausa' | 'finale'

export interface SongPart {
  kind: PartKind
  /** Secondi. */
  start: number
  end: number
}

export const PART_LABELS: Record<PartKind, string> = {
  intro: 'intro',
  strofa: 'strofa',
  ritornello: 'ritornello',
  pausa: 'pausa',
  finale: 'finale'
}

/** Battute di un gruppo. */
const GROUP = 4
/** Intro e finale al massimo di 32 battute: oltre è già brano. */
const MAX_EDGE_GROUPS = 8
/** Sotto questa frazione del volume tipico un gruppo nel mezzo è una pausa. */
const BREAK_ENERGY = 0.55
/** Somiglianza oltre cui due gruppi sono "lo stesso pezzo" ripetuto. */
const SAME = 0.9

function cosine(a: number[], b: number[]): number {
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}

function median(v: number[]): number {
  if (!v.length) return 0
  const s = [...v].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

function voiceIn(vocals: [number, number][] | undefined, a: number, b: number): number {
  if (!vocals) return 0
  let s = 0
  for (const [x, y] of vocals) s += Math.max(0, Math.min(y, b) - Math.max(x, a))
  return b > a ? s / (b - a) : 0
}

/**
 * `downbeats[i]` = inizio della battuta i (uno in più delle battute), `chroma[i]` ed `energy[i]` della battuta i.
 * `vocals` assente = non si sa dove si canta (si usano solo volume e accordi).
 */
export function findParts(downbeats: number[], chroma: number[][], energy: number[], vocals?: [number, number][]): SongPart[] {
  const bars = Math.min(chroma.length, energy.length, downbeats.length - 1)
  const groups = Math.floor(bars / GROUP)
  if (groups < 4) return []
  const g = Array.from({ length: groups }, (_, k) => {
    const a = k * GROUP
    const b = k === groups - 1 ? bars : a + GROUP
    const vec: number[] = []
    let en = 0
    for (let i = a; i < a + GROUP; i++) {
      const c = chroma[i]
      const n = Math.sqrt(c.reduce((s, x) => s + x * x, 0)) || 1
      for (const x of c) vec.push(x / n)
      en += energy[i]
    }
    return { a, b, start: downbeats[a], end: downbeats[b], vec, energy: en / GROUP, voice: voiceIn(vocals, downbeats[a], downbeats[b]) }
  })
  const typical = median(g.map((x) => x.energy))
  const full = (k: number): boolean => g[k].energy >= typical * 0.75
  const sings = (k: number): boolean => g[k].voice >= 0.25
  const hasVoice = !!vocals && g.some((_, k) => sings(k))

  // intro: fino al primo gruppo cantato (o pieno, se non si canta o non si sa)
  const starts = (k: number): boolean => (hasVoice ? sings(k) : full(k))
  let first = 0
  while (first < groups && !starts(first)) first++
  if (first >= groups || first > MAX_EDGE_GROUPS) first = 0
  // finale: dopo l'ultimo gruppo cantato (o pieno)
  let last = groups - 1
  while (last > first && !starts(last)) last--
  if (groups - 1 - last > MAX_EDGE_GROUPS) last = groups - 1

  const kind: PartKind[] = g.map((_, k) => (k < first ? 'intro' : k > last ? 'finale' : 'strofa'))
  // pause nel mezzo
  for (let k = first; k <= last; k++) if (g[k].energy < typical * BREAK_ENERGY && !sings(k)) kind[k] = 'pausa'
  // ritornello: gruppi pieni ripetuti (almeno un'altra volta, non attaccati), i più forti e ripetuti
  const middle = g.map((_, k) => k).filter((k) => kind[k] === 'strofa')
  const repeats = g.map((x, k) =>
    middle.filter((j) => Math.abs(j - k) >= 2 && cosine(x.vec, g[j].vec) >= SAME && Math.min(x.energy, g[j].energy) / Math.max(x.energy, g[j].energy) > 0.7).length
  )
  const loud = median(middle.map((k) => g[k].energy))
  for (const k of middle) {
    if (repeats[k] >= 1 && g[k].energy >= loud * 1.02 && (!hasVoice || sings(k))) kind[k] = 'ritornello'
  }
  // un ritornello isolato in mezzo a due strofe di un solo gruppo non regge: si guarda la maggioranza vicina
  for (const k of middle) {
    if (kind[k] !== 'ritornello') continue
    const near = [k - 1, k + 1].filter((j) => j >= 0 && j < groups && kind[j] === 'ritornello').length
    if (!near && repeats[k] < 2) kind[k] = 'strofa'
  }
  // gruppi uguali e vicini diventano una sezione sola
  const parts: SongPart[] = []
  for (let k = 0; k < groups; k++) {
    const prev = parts[parts.length - 1]
    if (prev && prev.kind === kind[k]) prev.end = g[k].end
    else parts.push({ kind: kind[k], start: g[k].start, end: g[k].end })
  }
  return parts.map((p) => ({ ...p, start: Math.round(p.start * 1000) / 1000, end: Math.round(p.end * 1000) / 1000 }))
}

/** "intro 0:00 · strofa 0:15 · ritornello 0:45 …" per la scheda del brano. */
export function describeParts(parts: SongPart[]): string {
  const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  return parts.map((p) => `${PART_LABELS[p.kind]} ${mmss(p.start)}`).join(' · ')
}
