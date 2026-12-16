/**
 * Rotazioni generate dall'AI: il palinsesto scritto a parole diventa un piano di fasce orarie
 * (generi, anni, separazione artista, jingle), che dopo l'anteprima e l'approvazione diventa una serie
 * di eventi "Regole di rotazione".
 *
 * L'AI (modello locale nella regia) sceglie solo tra i generi presenti nella libreria: lo schema JSON che
 * vincola la risposta li elenca uno per uno, e qui il piano viene comunque ricontrollato.
 * Questo file non usa moduli di Node: si può importare anche dall'interfaccia.
 */
import { categoryOfGenre, inCategory, trackCategories } from './categories'
import { DJ_LEVELS, isDjLevel, type DjLevel } from './djMix'
import type { EventAction, RotationProfile, ScheduledEvent, Track } from './types'

export interface AiSlot {
  /** Nome breve della fascia (es. "Mattina pop"). */
  name: string
  /** 0 = domenica … 6 = sabato. */
  days: number[]
  /** "HH:MM". */
  start: string
  /** "HH:MM": se è prima dell'inizio la fascia passa la mezzanotte. */
  end: string
  genres: string[]
  yearFrom: number | null
  yearTo: number | null
  artistSeparationMinutes: number | null
  jingleEvery: number | null
  /** Energia voluta da-a (1-10). */
  energyMin?: number | null
  energyMax?: number | null
  /** Livello del Mix DJ nella fascia (accende il Mix DJ); null o assente = resta quello che c'è. */
  mixLevel?: DjLevel | null
}

/** Annuncio vocale a orario (voce sintetica della regia), ripetuto ogni tanti minuti dentro una fascia. */
export interface AiAnnouncement {
  name: string
  days: number[]
  /** "HH:MM": primo annuncio. */
  start: string
  /** "HH:MM": ultimo orario possibile (compreso); null = solo una volta. */
  end: string | null
  /** Ogni quanti minuti (0 = solo una volta). */
  everyMinutes: number
  /** Testo letto dalla voce; può contenere {ora}, {data}, {radio}, {programma}… */
  text: string
}

export interface AiPlan {
  slots: AiSlot[]
  /** Solo dai piani importati (Claude in chat): il modello della regia non li prepara. */
  announcements?: AiAnnouncement[]
}

/** Segnaposto che la voce sa riempire (come negli annunci degli eventi). */
const VOICE_KEYS = ['ora', 'data', 'radio', 'brano', 'artista', 'prossimo_brano', 'prossimo_artista', 'programma', 'prossimo_programma', 'ora_prossimo_programma']
const MAX_ANNOUNCEMENTS = 20
const MAX_VOICE_CHARS = 300

export interface LibrarySummary {
  /** Categorie della musica attiva (le 18 grandi ed etichette tue), dalla più frequente. */
  genres: { name: string; count: number }[]
  yearMin: number | null
  yearMax: number | null
  music: number
}

/** Prefisso dei nomi degli eventi creati dall'AI (per riconoscerli e sostituirli). */
export const AI_LABEL = 'AI · '
/** Generi passati all'AI: oltre si perde precisione e il modello piccolo si confonde. */
const MAX_PROMPT_GENRES = 150
/**
 * Un genere vero è corto e su una riga: i tag lunghi o con a capo (scritti male, o apposta per dare
 * ordini al modello) non vanno nelle istruzioni dell'AI e non si possono scegliere.
 */
const MAX_GENRE_CHARS = 40
const usableGenre = (g: string): boolean => g.length <= MAX_GENRE_CHARS && !/[\u0000-\u001f\u007f]/.test(g)
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const DAY_NAMES = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato']

/** Tutti i generi del brano in un testo: file, MusicBrainz, Discogs, Last.fm. */
export function genreText(t: Pick<Track, 'genre' | 'mbGenres' | 'dcGenres' | 'lfmTags' | 'userTags'>): string {
  return `${t.genre},${t.mbGenres},${t.dcGenres},${t.lfmTags},${t.userTags}`
}

/** Generi del brano: quello del file (anche più di uno, separati) e quelli di MusicBrainz. */
export function trackGenres(t: Pick<Track, 'genre' | 'mbGenres' | 'dcGenres' | 'lfmTags' | 'userTags'>): string[] {
  const out: string[] = []
  for (const g of genreText(t).split(/[,;/]/)) {
    const n = g.trim().toLowerCase()
    if (n && !out.includes(n)) out.push(n)
  }
  return out
}

export function summarize(tracks: Track[]): LibrarySummary {
  const counts = new Map<string, number>()
  let yearMin: number | null = null
  let yearMax: number | null = null
  for (const t of tracks) {
    // le 18 categorie grandi più le etichette tue: con mille generi dettagliati il modello piccolo si confondeva
    for (const g of trackCategories(t)) if (usableGenre(g)) counts.set(g, (counts.get(g) ?? 0) + 1)
    if (t.year != null) {
      yearMin = yearMin == null ? t.year : Math.min(yearMin, t.year)
      yearMax = yearMax == null ? t.year : Math.max(yearMax, t.year)
    }
  }
  const genres = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'it'))
  return { genres, yearMin, yearMax, music: tracks.length }
}

/** Generi offerti all'AI (i più frequenti). */
export function promptGenres(s: LibrarySummary): string[] {
  return s.genres.slice(0, MAX_PROMPT_GENRES).map((g) => g.name)
}

/** Orari offerti all'AI: ogni 5 minuti (le fasce di una radio non partono a minuti strani). */
const TIMES = Array.from({ length: 288 }, (_, i) => `${String(Math.floor(i / 12)).padStart(2, '0')}:${String((i % 12) * 5).padStart(2, '0')}`)

/**
 * Schema JSON della risposta: vincola il modello a generi, giorni e orari validi.
 * Usa solo le parti di JSON Schema che la grammatica di node-llama-cpp capisce (type, enum, properties,
 * items, minItems, maxItems, maxLength); i limiti dei numeri li rimette a posto cleanPlan().
 */
export function planSchema(genres: string[]): object {
  const optInt = { type: ['integer', 'null'] }
  return {
    type: 'object',
    properties: {
      slots: {
        type: 'array',
        minItems: 1,
        maxItems: 30,
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 40 },
            days: { type: 'array', minItems: 1, maxItems: 7, items: { enum: [0, 1, 2, 3, 4, 5, 6] } },
            start: { enum: TIMES },
            end: { enum: TIMES },
            genres: genres.length ? { type: 'array', maxItems: 12, items: { enum: genres } } : { type: 'array', maxItems: 0 },
            yearFrom: optInt,
            yearTo: optInt,
            artistSeparationMinutes: optInt,
            jingleEvery: optInt,
            energyMin: optInt,
            energyMax: optInt
          }
        }
      }
    }
  }
}

/** Istruzioni per il modello e richiesta dell'utente. */
export function buildPrompt(description: string, s: LibrarySummary): { system: string; user: string } {
  const genres = s.genres.slice(0, MAX_PROMPT_GENRES).map((g) => `${g.name} (${g.count})`).join(', ')
  const years = s.yearMin != null ? `dal ${s.yearMin} al ${s.yearMax}` : 'sconosciuti'
  const system = [
    'Sei l\'assistente di programmazione musicale di una piccola radio italiana.',
    'Trasformi il palinsesto descritto dall\'utente in fasce orarie con regole di rotazione musicale.',
    'Rispondi solo con il JSON richiesto.',
    '',
    'Regole:',
    `- giorni: 0=${DAY_NAMES[0]}, 1=${DAY_NAMES[1]}, 2=${DAY_NAMES[2]}, 3=${DAY_NAMES[3]}, 4=${DAY_NAMES[4]}, 5=${DAY_NAMES[5]}, 6=${DAY_NAMES[6]}. "Tutti i giorni" = 0..6; "feriali" = 1..5; "weekend" = 0 e 6.`,
    '- orari "HH:MM" a 24 ore; "end" è l\'ora in cui la fascia finisce; se "end" è prima di "start" la fascia passa la mezzanotte.',
    '- genres: SOLO generi presi dall\'elenco della libreria, scritti esattamente così. Se la descrizione della fascia nomina generi, stili o tipi di musica, metti SEMPRE quelli dell\'elenco che corrispondono, anche se nell\'elenco sono scritti in inglese o in modo simile ("elettronica" → Dance ed elettronica, "italiana" → Italiana, "anni 80 rock" → Rock con gli anni, "musica tranquilla" → Atmosfera e relax). Lascia la lista vuota solo se la fascia non dice nulla sul tipo di musica.',
    '- yearFrom / yearTo: solo se la descrizione parla di anni o decenni ("anni 80" = 1980-1989), altrimenti null.',
    '- artistSeparationMinutes e jingleEvery: solo se la descrizione li chiede, altrimenti null.',
    '- energyMin / energyMax (da 1 = molto calmo a 10 = molto energico): solo se la descrizione parla di energia o ritmo ("tranquilla" = 1-4, "media" = 4-7, "carica" o "energica" = 6-10), altrimenti null.',
    '- non inventare fasce che la descrizione non chiede; le fasce dello stesso giorno non si sovrappongono.',
    '- name: nome breve e chiaro della fascia, in italiano.',
    '',
    `Generi della libreria con il numero di brani: ${genres || 'nessuno'}.`,
    `Anni dei brani: ${years}. Brani di musica: ${s.music}.`
  ].join('\n')
  return { system, user: `Palinsesto:\n${description.trim()}` }
}

/** Generi messi nel file per Claude: molti più che per il modello piccolo, ma non migliaia di etichette rare. */
const MAX_EXPORT_GENRES = 500

/**
 * File da dare a Claude (o a un'altra AI in chat) quando l'AI della regia non può girare: palinsesto, regole,
 * generi della libreria e formato della risposta. La risposta si importa con parseImportedPlan().
 */
export function exportForClaude(description: string, s: LibrarySummary, now = new Date()): string {
  const { system } = buildPrompt('', { ...s, genres: [] })
  const regole = system.split('\n').filter((l) => l.startsWith('- ')).join('\n')
  const genres = s.genres.slice(0, MAX_EXPORT_GENRES)
  const esempio = {
    slots: [
      {
        name: 'Mattina pop',
        days: [1, 2, 3, 4, 5],
        start: '07:00',
        end: '10:00',
        genres: genres.slice(0, 2).map((g) => g.name),
        yearFrom: null,
        yearTo: null,
        artistSeparationMinutes: null,
        jingleEvery: null,
        energyMin: 5,
        energyMax: 8,
        mixLevel: null
      }
    ]
  }
  return [
    '# Rotazioni della radio: dati per preparare il piano',
    '',
    `Esportato dalla regia il ${now.toLocaleDateString('it-IT')}.`,
    '',
    '## Cosa fare',
    '',
    'Trasforma il palinsesto qui sotto in fasce orarie con regole di rotazione musicale, seguendo le regole e',
    'usando SOLO i generi dell\'elenco della libreria. Rispondi con un unico blocco ```json con il formato indicato:',
    'chi gestisce la radio lo importerà nella regia ("Importa piano").',
    '',
    '## Palinsesto',
    '',
    description.trim() || '(scrivi qui il palinsesto)',
    '',
    '## Regole',
    '',
    regole,
    `- mixLevel: livello del Mix DJ nella fascia, uno tra ${DJ_LEVELS.map((l) => `"${l.id}" (${l.help})`).join(', ')}; adattalo al ritmo della fascia (calmo = conservativo o morbido, energico = dj, festa = remix); null = resta quello impostato.`,
    '',
    '## Formato della risposta',
    '',
    'Un oggetto con "slots" (massimo 30 fasce); ogni fascia ha tutti questi campi:',
    '',
    '```json',
    JSON.stringify(esempio, null, 2),
    '```',
    '',
    'Facoltativo, accanto a "slots": "announcements" (massimo 20), annunci letti dalla voce sintetica della regia',
    'a fine brano. "end" è l\'ultimo orario (stesso giorno, dopo "start"), "everyMinutes" ogni quanto ripeterlo (minimo 15;',
    '0 = una volta sola, con "end": null). Nel testo si possono usare {ora}, {data}, {radio}, {programma},',
    '{prossimo_programma}, {ora_prossimo_programma}.',
    '',
    '```json',
    JSON.stringify(
      { announcements: [{ name: 'Ora esatta', days: [1, 2, 3, 4, 5], start: '07:00', end: '19:00', everyMinutes: 60, text: 'Sono le {ora}, state ascoltando {radio}.' }] },
      null,
      2
    ),
    '```',
    '',
    '## Libreria',
    '',
    `Brani di musica: ${s.music}. Anni dei brani: ${s.yearMin != null ? `dal ${s.yearMin} al ${s.yearMax}` : 'sconosciuti'}.`,
    '',
    `Generi con il numero di brani (${genres.length}${s.genres.length > genres.length ? ` più frequenti su ${s.genres.length}` : ''}):`,
    '',
    ...genres.map((g) => `- ${g.name} (${g.count})`),
    ''
  ].join('\n')
}

/**
 * Il piano dalla risposta di Claude: JSON puro, oppure un testo con dentro un blocco ```json o un oggetto {…}.
 * Il contenuto va poi ricontrollato con cleanPlan().
 */
export function parseImportedPlan(text: string): unknown {
  const tries: string[] = [text.trim()]
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) tries.push(m[1].trim())
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1))
  for (const t of tries) {
    try {
      const v = JSON.parse(t) as unknown
      if (v && typeof v === 'object' && Array.isArray((v as { slots?: unknown }).slots)) return v
    } catch {
      // prova il prossimo
    }
  }
  throw new Error('nel file non c\'è un piano valido: serve il blocco JSON con "slots" della risposta di Claude')
}

function minutes(t: string): number {
  return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
}

/** Intervalli [inizio, fine) in minuti della settimana (0 = domenica 00:00). */
function weekRanges(s: AiSlot): [number, number][] {
  const out: [number, number][] = []
  const a = minutes(s.start)
  let b = minutes(s.end)
  if (b <= a) b += 1440
  for (const d of s.days) out.push([d * 1440 + a, d * 1440 + b])
  return out
}

function overlaps(x: AiSlot, y: AiSlot): boolean {
  const W = 7 * 1440
  for (const [a, b] of weekRanges(x)) {
    for (const [c, d] of weekRanges(y)) {
      for (const shift of [-W, 0, W]) if (a < d + shift && c + shift < b) return true
    }
  }
  return false
}

const intOrNull = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : null
}

/**
 * Legge e ricontrolla il piano (dall'AI o modificato a mano): toglie i generi che non sono nella libreria,
 * scarta le fasce senza giorni o con orari sbagliati e segnala le sovrapposizioni.
 */
export function cleanPlan(input: unknown, s: LibrarySummary): { plan: AiPlan; warnings: string[] } {
  const warnings: string[] = []
  const known = new Map(s.genres.map((g) => [g.name.toLowerCase(), g.name]))
  const raw = (input as { slots?: unknown })?.slots
  const slots: AiSlot[] = []
  for (const [i, x] of (Array.isArray(raw) ? raw : []).slice(0, 30).entries()) {
    const o = (x ?? {}) as Record<string, unknown>
    const name = String(o.name ?? '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, 40) || `Fascia ${i + 1}`
    const start = String(o.start ?? '').trim()
    const end = String(o.end ?? '').trim()
    if (!TIME.test(start) || !TIME.test(end)) {
      warnings.push(`"${name}": orario non valido, tolta`)
      continue
    }
    if (start === end) {
      warnings.push(`"${name}": inizio e fine uguali, tolta`)
      continue
    }
    const days = [...new Set((Array.isArray(o.days) ? o.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    if (!days.length) {
      warnings.push(`"${name}": nessun giorno, tolta`)
      continue
    }
    const genres: string[] = []
    for (const g of Array.isArray(o.genres) ? o.genres : []) {
      // un genere dettagliato ("classic rock") diventa la sua categoria grande ("Rock")
      const k = known.get(String(g).trim().toLowerCase()) ?? known.get(categoryOfGenre(String(g).trim())?.toLowerCase() ?? '')
      if (k && !genres.includes(k)) genres.push(k)
      else if (!k && String(g).trim()) warnings.push(`"${name}": il genere "${String(g).trim()}" non è nella libreria, tolto`)
    }
    let yearFrom = intOrNull(o.yearFrom, 1900, 2100)
    let yearTo = intOrNull(o.yearTo, 1900, 2100)
    if (yearFrom != null && yearTo != null && yearFrom > yearTo) [yearFrom, yearTo] = [yearTo, yearFrom]
    slots.push({
      name,
      days,
      start,
      end,
      genres,
      yearFrom,
      yearTo,
      artistSeparationMinutes: intOrNull(o.artistSeparationMinutes, 0, 600),
      jingleEvery: intOrNull(o.jingleEvery, 0, 20),
      energyMin: intOrNull(o.energyMin, 1, 10),
      energyMax: intOrNull(o.energyMax, 1, 10),
      ...mixLevelOf(o.mixLevel, name, warnings)
    })
  }
  slots.sort((a, b) => a.start.localeCompare(b.start) || a.days[0] - b.days[0])
  for (let i = 0; i < slots.length; i++) {
    for (let j = i + 1; j < slots.length; j++) {
      if (overlaps(slots[i], slots[j])) warnings.push(`"${slots[i].name}" e "${slots[j].name}" si sovrappongono: vince quella che parte dopo`)
    }
  }
  const announcements = cleanAnnouncements((input as { announcements?: unknown })?.announcements, warnings)
  if (!slots.length && !announcements.length) warnings.push('nessuna fascia valida: prova a descrivere il palinsesto con giorni e orari')
  return { plan: announcements.length ? { slots, announcements } : { slots }, warnings }
}

/** Livello del Mix DJ della fascia, solo se è uno di quelli che la regia conosce. */
function mixLevelOf(v: unknown, name: string, warnings: string[]): { mixLevel?: DjLevel } {
  if (v == null || v === '') return {}
  const k = String(v).trim().toLowerCase()
  if (isDjLevel(k)) return { mixLevel: k }
  warnings.push(`"${name}": il livello del Mix DJ "${String(v)}" non esiste (${DJ_LEVELS.map((l) => l.id).join(', ')}), tolto`)
  return {}
}

function cleanAnnouncements(raw: unknown, warnings: string[]): AiAnnouncement[] {
  const out: AiAnnouncement[] = []
  for (const [i, x] of (Array.isArray(raw) ? raw : []).slice(0, MAX_ANNOUNCEMENTS).entries()) {
    const o = (x ?? {}) as Record<string, unknown>
    const name = String(o.name ?? '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, 40) || `Annuncio ${i + 1}`
    const text = String(o.text ?? '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, MAX_VOICE_CHARS)
    const start = String(o.start ?? '').trim()
    const endRaw = o.end == null ? '' : String(o.end).trim()
    if (!text) {
      warnings.push(`annuncio "${name}": senza testo, tolto`)
      continue
    }
    if (!TIME.test(start) || (endRaw && !TIME.test(endRaw))) {
      warnings.push(`annuncio "${name}": orario non valido, tolto`)
      continue
    }
    const days = [...new Set((Array.isArray(o.days) ? o.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    if (!days.length) {
      warnings.push(`annuncio "${name}": nessun giorno, tolto`)
      continue
    }
    let every = intOrNull(o.everyMinutes, 0, 720) ?? 0
    if (every > 0 && every < 15) {
      warnings.push(`annuncio "${name}": al massimo uno ogni 15 minuti`)
      every = 15
    }
    const end = every > 0 && endRaw && endRaw > start ? endRaw : null
    if (every > 0 && !end) {
      warnings.push(`annuncio "${name}": senza un orario di fine valido (nello stesso giorno) va una volta sola`)
      every = 0
    }
    for (const k of text.matchAll(/\{([a-z_]+)\}/g)) {
      if (!VOICE_KEYS.includes(k[1])) warnings.push(`annuncio "${name}": {${k[1]}} non è un segnaposto della voce, verrà letto così`)
    }
    out.push({ name, days, start, end: every > 0 ? end : null, everyMinutes: every, text })
  }
  return out
}

/** Il profilo di rotazione della fascia. */
export function slotProfile(s: AiSlot): RotationProfile {
  return {
    name: s.name,
    genres: s.genres,
    yearFrom: s.yearFrom,
    yearTo: s.yearTo,
    artistSeparationMinutes: s.artistSeparationMinutes,
    jingleEvery: s.jingleEvery,
    // l'energia solo se la fascia la chiede (i profili senza energia restano come prima)
    ...(s.energyMin != null || s.energyMax != null ? { energyMin: s.energyMin ?? null, energyMax: s.energyMax ?? null } : {})
  }
}

/** Brani di musica che rispettano la fascia (senza il ripiego su tutta la musica). */
export function matchCount(s: AiSlot, tracks: Track[]): number {
  const want = s.genres.map((g) => g.trim()).filter(Boolean)
  let n = 0
  for (const t of tracks) {
    if (want.length && !want.some((x) => inCategory(t, x))) continue
    if (s.yearFrom != null && (t.year == null || t.year < s.yearFrom)) continue
    if (s.yearTo != null && (t.year == null || t.year > s.yearTo)) continue
    n++
  }
  return n
}

type NewEvent = Omit<ScheduledEvent, 'id'>

const baseEvent = (label: string, time: string, days: number[], profile: RotationProfile | null): NewEvent => ({
  label,
  time,
  days,
  repeatMinutes: 0,
  untilTime: null,
  validFrom: null,
  validTo: null,
  mode: 'soft',
  toleranceSeconds: 0,
  actions: [{ type: 'rotation', profile }],
  enabled: true
})

/** Azioni all'inizio della fascia: le sue regole e, se la fascia lo chiede, il livello del Mix DJ. */
function slotActions(s: AiSlot): EventAction[] {
  const out: EventAction[] = [{ type: 'rotation', profile: slotProfile(s) }]
  if (s.mixLevel && isDjLevel(s.mixLevel)) out.push({ type: 'djMix', on: true, level: s.mixLevel })
  return out
}

/**
 * Gli eventi del piano: all'inizio di ogni fascia le sue regole; alla fine, se non parte subito un'altra fascia,
 * si torna alle regole normali (tutta la musica).
 */
export function planEvents(plan: AiPlan): NewEvent[] {
  const out: NewEvent[] = []
  const startsAt = new Set<string>()
  for (const s of plan.slots) for (const d of s.days) startsAt.add(`${d} ${s.start}`)
  for (const s of plan.slots) {
    out.push({ ...baseEvent(`${AI_LABEL}${s.name}`, s.start, s.days, null), actions: slotActions(s) })
    const nextDay = minutes(s.end) <= minutes(s.start)
    const endDays = s.days.map((d) => (nextDay ? (d + 1) % 7 : d)).filter((d) => !startsAt.has(`${d} ${s.end}`))
    if (endDays.length) out.push(baseEvent(`${AI_LABEL}fine ${s.name}`, s.end, [...new Set(endDays)].sort(), null))
  }
  for (const a of plan.announcements ?? []) {
    out.push({
      ...baseEvent(`${AI_LABEL}annuncio ${a.name}`, a.start, a.days, null),
      repeatMinutes: a.everyMinutes,
      untilTime: a.everyMinutes > 0 ? a.end : null,
      actions: [{ type: 'voice', text: a.text }]
    })
  }
  return out
}

/** Giorni in parole per l'anteprima ("lun-ven", "tutti i giorni"). */
export function daysLabel(days: number[]): string {
  const k = [...days].sort().join(',')
  if (k === '0,1,2,3,4,5,6') return 'tutti i giorni'
  if (k === '1,2,3,4,5') return 'dal lunedì al venerdì'
  if (k === '0,6') return 'sabato e domenica'
  return [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(', ')
}
