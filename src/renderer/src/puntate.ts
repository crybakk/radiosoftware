import type { PonteProgram } from '../../core/ponteClient'

type Episode = PonteProgram['episodes'][number]

/** Nome di una puntata negli elenchi: titolo e giorno in cui è andata in onda (se il server lo manda). */
export function episodeLabel(e: Episode): string {
  if (!e.recordedFrom) return e.title
  const day = new Date(e.recordedFrom).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  return `${e.title} · ${day}`
}
