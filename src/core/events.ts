import type { ScheduledEvent } from './types'

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Evento "una volta sola": un orario preciso di un solo giorno. Si salva come evento valido dal giorno X al giorno X,
 * così vanno bene anche le versioni vecchie di regia e pannello.
 */
export function isOneOff(ev: Pick<ScheduledEvent, 'time' | 'days' | 'repeatMinutes' | 'validFrom' | 'validTo'>): boolean {
  if (!ev.validFrom || ev.validFrom !== ev.validTo || ev.time.startsWith('*') || ev.repeatMinutes > 0) return false
  return ev.days.includes(new Date(`${ev.validFrom}T12:00:00`).getDay())
}

/** L'evento "una volta sola" ha già passato il suo momento: non partirà più. */
export function oneOffPassed(ev: ScheduledEvent | Omit<ScheduledEvent, 'id'>, now: Date): boolean {
  return isOneOff(ev) && new Date(`${ev.validFrom}T${ev.time}:00`) <= now
}

function parseHm(s: string | null | undefined): [number, number] | null {
  if (!s) return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(s)
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** Tutti gli orari in cui l'evento scatta nel giorno `day` (ora locale). */
export function occurrencesOnDay(ev: ScheduledEvent, day: Date): Date[] {
  if (!ev.enabled || !ev.actions.length) return []
  if (!ev.days.includes(day.getDay())) return []
  const iso = isoDay(day)
  if (ev.validFrom && iso < ev.validFrom) return []
  if (ev.validTo && iso > ev.validTo) return []

  const base = new Date(day.getFullYear(), day.getMonth(), day.getDate())
  const [hPart, mPart] = ev.time.split(':')
  const minute = Number(mPart)
  const out: Date[] = []
  // Con il passaggio all'ora legale un orario inesistente (es. 02:30) diventa
  // quello dell'ora dopo: si tiene una sola occorrenza per istante.
  const seen = new Set<number>()
  const add = (at: Date): void => {
    if (seen.has(at.getTime())) return
    seen.add(at.getTime())
    out.push(at)
  }

  if (hPart === '*') {
    for (let h = 0; h < 24; h++) {
      const at = new Date(base)
      at.setHours(h, minute, 0, 0)
      add(at)
    }
    return out
  }

  const start = new Date(base)
  start.setHours(Number(hPart), minute, 0, 0)
  if (ev.repeatMinutes > 0) {
    const until = new Date(base)
    const u = parseHm(ev.untilTime)
    if (u) until.setHours(u[0], u[1], 0, 0)
    else until.setHours(23, 59, 59, 999)
    for (let at = new Date(start); at <= until && at.getDate() === base.getDate(); ) {
      add(new Date(at))
      at = new Date(at.getTime() + ev.repeatMinutes * 60_000)
    }
    return out
  }
  return [start]
}

/**
 * Restituisce le occorrenze degli eventi con orario nell'intervallo (from, to].
 * Gli orari sono locali (quelli del PC di regia).
 */
export function dueEvents(events: ScheduledEvent[], from: Date, to: Date): { event: ScheduledEvent; at: Date }[] {
  if (to <= from) return []
  // Evita raffiche dopo una lunga sospensione del PC: guarda al massimo 2 minuti indietro.
  const start = new Date(Math.max(from.getTime(), to.getTime() - 2 * 60_000))
  const days = new Map<string, Date>()
  for (const d of [start, to]) days.set(d.toDateString(), d)
  const out: { event: ScheduledEvent; at: Date }[] = []
  for (const ev of events) {
    const seen = new Set<number>()
    for (const d of days.values()) {
      for (const at of occurrencesOnDay(ev, d)) {
        if (at > start && at <= to && !seen.has(at.getTime())) {
          seen.add(at.getTime())
          out.push({ event: ev, at })
        }
      }
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime())
}

/** Prossime occorrenze (per mostrarle nell'interfaccia). */
export function nextOccurrences(events: ScheduledEvent[], from: Date, count: number): { event: ScheduledEvent; at: Date }[] {
  const out: { event: ScheduledEvent; at: Date }[] = []
  for (let dayOffset = 0; dayOffset < 8 && out.length < count * 4; dayOffset++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + dayOffset)
    for (const ev of events) for (const at of occurrencesOnDay(ev, day)) if (at > from) out.push({ event: ev, at })
  }
  // gli eventi di una volta sola si vedono anche se mancano settimane
  const oltre = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 8)
  for (const ev of events) {
    if (!isOneOff(ev)) continue
    for (const at of occurrencesOnDay(ev, new Date(`${ev.validFrom}T12:00:00`))) if (at >= oltre) out.push({ event: ev, at })
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, count)
}

/**
 * Annuncio a orario "puntuale": un evento con la voce sintetica che va dopo il brano (non lo taglia).
 * La rotazione sceglie i brani prima perché l'ultimo finisca all'ora dell'annuncio, senza sfumare niente.
 */
export function isPunctual(ev: ScheduledEvent): boolean {
  return ev.enabled && ev.mode === 'soft' && ev.actions.some((a) => a.type === 'voice')
}
