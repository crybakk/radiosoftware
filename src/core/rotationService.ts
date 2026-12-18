import type { RadioDb } from './db'
import { BREAK_NEXT, changeSeconds, DEFAULT_ENERGY_JUMP, pickJingle, pickMusic, sameTempo, type RotationRules } from './rotation'
import { inCategory } from './categories'
import type { RotationProfile, Track } from './types'

/**
 * Filtra i brani secondo il profilo attivo. Se il filtro lascia meno di 10 brani
 * usa tutta la musica, così una regola troppo stretta non blocca la radio.
 */
export function applyProfile(tracks: Track[], profile: RotationProfile | null): Track[] {
  if (!profile) return tracks
  const genres = profile.genres.map((g) => g.trim()).filter(Boolean)
  const filtered = tracks.filter((t) => {
    // categorie grandi o etichette tue; i generi dettagliati delle rotazioni salvate prima valgono ancora
    if (genres.length && !genres.some((x) => inCategory(t, x))) return false
    if (profile.yearFrom != null && (t.year == null || t.year < profile.yearFrom)) return false
    if (profile.yearTo != null && (t.year == null || t.year > profile.yearTo)) return false
    return true
  })
  return filtered.length >= 10 ? filtered : tracks
}

/** Fascia di energia del profilo (1-10), null se non impostata. */
export function profileEnergy(p: RotationProfile | null): { min: number; max: number } | null {
  if (!p || (p.energyMin == null && p.energyMax == null)) return null
  let min = Math.max(1, Math.min(10, p.energyMin ?? 1))
  let max = Math.max(1, Math.min(10, p.energyMax ?? 10))
  if (min > max) [min, max] = [max, min]
  return { min, max }
}

/** Con il Mix DJ acceso, dopo quanti brani sullo stesso tempo si cambia tempo (a caso tra i due valori). */
export const TEMPO_CHANGE_AFTER = { min: 4, max: 6 }

/** Annuncio a orario: l'ultimo brano prima deve finire entro questi secondi dall'ora (prima o dopo). */
export const FIT_TOLERANCE_SECONDS = 20
/** Spazio minimo per un altro brano: se dopo il brano scelto ne avanza meno, si cerca quello della lunghezza giusta. */
export const FIT_ROOM_SECONDS = 150
/** Da quanto prima dell'annuncio la rotazione comincia a guardare le lunghezze dei brani. */
export const FIT_WINDOW_SECONDS = 15 * 60

/**
 * Brani che portano bene all'ora dell'annuncio (`remaining` secondi da quando partono): finiscono lì (±tolleranza)
 * oppure lasciano abbastanza spazio per altri brani. Se nessuno va bene, i più vicini come lunghezza.
 */
export function fitToTime(music: Track[], remaining: number): Track[] {
  // il brano prima dell'annuncio suona fino alla sua fine (l'annuncio non si mixa): conta tutta la durata utile
  const miss = (t: Track): number => Math.abs(remaining - changeSeconds(t, BREAK_NEXT))
  const fits = music.filter((t) => miss(t) <= FIT_TOLERANCE_SECONDS || remaining - changeSeconds(t) >= FIT_ROOM_SECONDS)
  if (fits.length) return fits
  return [...music].sort((a, b) => miss(a) - miss(b)).slice(0, 20)
}

/** Riempie la coda automatica: musica con separazioni + un jingle ogni N brani. */
export class RotationService {
  private musicSinceJingle = 0
  private lastJingleId: number | null = null
  /** Brani di fila sullo stesso tempo e dopo quanti cambiarlo. */
  private sameTempoRun = 0
  private tempoChangeAt: number

  constructor(
    private db: RadioDb,
    private now: () => Date = () => new Date(),
    private random: () => number = Math.random
  ) {
    this.tempoChangeAt = this.nextTempoChange()
  }

  private nextTempoChange(): number {
    const { min, max } = TEMPO_CHANGE_AFTER
    return min + Math.floor(this.random() * (max - min + 1))
  }

  /**
   * `endBy`: ora del prossimo annuncio a orario; i brani si scelgono perché uno finisca lì (senza sfumare).
   * `from`: quando partirà il primo brano scelto (fine della coda, secondo la regia); assente = lo si stima da
   * `upcoming` (orari di partenza dei brani in coda), o adesso se la coda è vuota.
   */
  fill(upcoming: { track: Track; at: Date }[], count: number, endBy?: Date | null, from?: Date | null): Track[] {
    const s = this.db.getSettings()
    const profile = s.rotationProfile
    const rules: RotationRules = {
      artistSeparationMinutes: profile?.artistSeparationMinutes ?? s.artistSeparationMinutes,
      titleSeparationMinutes: s.titleSeparationMinutes,
      jingleEvery: profile?.jingleEvery ?? s.jingleEvery
    }
    const music = applyProfile(this.db.rotationCandidates('music'), profile)
    const jingles = rules.jingleEvery > 0 ? this.db.rotationCandidates('jingle') : []
    const lookback = Math.max(rules.artistSeparationMinutes, rules.titleSeparationMinutes)
    const recent = this.db.recentPlays(new Date(this.now().getTime() - lookback * 60_000))
    const planned = [...upcoming]
    // Partenza del prossimo brano scelto. Prima qui c'era la PARTENZA dell'ultimo brano in coda (non la sua fine):
    // la rotazione sbagliava di un brano intero e gli annunci a orario finivano alle .01-.03 (18/12/2026).
    const tail = planned.length ? planned[planned.length - 1] : null
    let at = from ?? (tail ? new Date(tail.at.getTime() + changeSeconds(tail.track) * 1000) : this.now())
    /** Brano prima di quello da scegliere (in coda o già scelto): se è una canzone e dopo viene un jingle, suona fino in fondo. */
    let before: Track | null = tail?.track ?? null
    const startFor = (next: Track): Date =>
      before && changeSeconds(before, next) !== changeSeconds(before)
        ? new Date(at.getTime() + (changeSeconds(before, next) - changeSeconds(before)) * 1000)
        : at
    const out: Track[] = []
    // ultimo brano di musica (in coda, oppure l'ultimo andato in onda): serve per BPM, tonalità ed energia
    let prev: Track | null = [...planned].reverse().find((p) => p.track.kind === 'music')?.track ?? null
    if (!prev) {
      const last = recent.filter((r) => r.trackId != null).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      for (const r of last.slice(0, 5)) {
        const t = this.db.getTrack(r.trackId!)
        if (t?.kind === 'music') {
          prev = t
          break
        }
      }
    }

    for (let i = 0; i < count; i++) {
      let next: Track | null = null
      const remaining = endBy ? (endBy.getTime() - at.getTime()) / 1000 : 0
      const fitting = remaining > FIT_TOLERANCE_SECONDS && remaining <= FIT_WINDOW_SECONDS
      if (jingles.length && this.musicSinceJingle >= rules.jingleEvery) {
        next = pickJingle(jingles, this.lastJingleId)
        // vicino all'annuncio il jingle non deve lasciare un buco troppo corto per un brano: aspetta dopo l'annuncio
        if (next && fitting) {
          const gap = remaining - (startFor(next).getTime() - at.getTime()) / 1000 - changeSeconds(next)
          if (gap > FIT_TOLERANCE_SECONDS && gap < FIT_ROOM_SECONDS) next = null
        }
        if (next) {
          this.lastJingleId = next.id
          this.musicSinceJingle = 0
        }
      }
      if (!next) {
        const flow = {
          prev,
          djMix: s.djMix,
          maxStretch: s.djMaxStretch,
          maxEnergyJump: DEFAULT_ENERGY_JUMP,
          energyRange: profileEnergy(profile),
          tempoChange: s.djMix && this.sameTempoRun + 1 >= this.tempoChangeAt
        }
        if (fitting) {
          next = pickMusic(fitToTime(music, remaining), recent, planned, at, rules, this.random, flow)
        }
        next ??= pickMusic(music, recent, planned, at, rules, this.random, flow)
        if (next) {
          this.musicSinceJingle++
          if (prev && sameTempo(prev, next, s.djMaxStretch)) this.sameTempoRun++
          else {
            this.sameTempoRun = 0
            this.tempoChangeAt = this.nextTempoChange()
          }
          prev = next
        }
      }
      if (!next) break
      const start = startFor(next)
      out.push(next)
      planned.push({ track: next, at: start })
      before = next
      at = new Date(start.getTime() + changeSeconds(next) * 1000)
    }
    return out
  }
}
