/**
 * Programmi della radio e puntate da ascoltare on demand (scelte di cristian, 15/11/2026):
 *   - i programmi (nome, conduttori, fasce orarie, copertina) li crea un amministratore dal pannello;
 *   - ogni puntata si registra da sola dalla messa in onda, nella fascia del programma;
 *   - la registrazione resta una bozza: dal pannello si scelgono inizio e fine, titolo e descrizione,
 *     poi si pubblica;
 *   - nessuna scadenza; solo ascolto in streaming (pagina e app), niente feed per Spotify o Apple;
 *   - le API pubbliche sono le stesse di AzuraCast, così l'app della radio continua a funzionare.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setAsideBroken } from './statoFile.ts'

/** Giorni per cui si tiene la registrazione intera di una puntata pubblicata (scelta di cristian, 19/12/2026). */
export const INTERE_GIORNI = 14

/** Identificativo del programma delle dirette esterne registrate fuori fascia (vedi ensureEsterne). */
export const ESTERNE_ID = 'dirette-esterne'

export interface Slot {
  /** Giorni della settimana, 0 = domenica … 6 = sabato. */
  days: number[]
  /** "HH:MM" */
  start: string
  /** "HH:MM"; se è prima dell'inizio la fascia finisce il giorno dopo. */
  end: string
}

export interface Program {
  id: string
  title: string
  description: string
  /** Conduttori. */
  author: string
  slots: Slot[]
  /** Registrazione automatica delle fasce. */
  record: boolean
  /** Va in onda dallo studio: la regia lo registra anche lei (vedi puntateRegia.ts). */
  studio: boolean
  /** Visibile sulla pagina e nell'app. */
  published: boolean
  /** Copertina presente (file programmi/<id>.jpg|png). */
  art: '' | 'jpg' | 'png'
  artUpdatedAt: number
  createdAt: number
}

/** Segno nella registrazione, in secondi dall'inizio del file. */
export interface Marker {
  at: number
  /** inizio/fine = segnati in regia; interruzione = la regia era scollegata dal ponte (o il server è ripartito). */
  kind: 'inizio' | 'fine' | 'interruzione'
  /** Durata dell'interruzione (secondi). */
  length?: number
  note?: string
}

export interface Episode {
  id: string
  programId: string
  title: string
  description: string
  /**
   * "bozza" = registrazione da rivedere; "elaborazione" = si sta passando in Stereo Tool prima di
   * pubblicarla; "pubblicata" = ascoltabile; "ritirata" = tolta dal pubblico.
   */
  status: 'registrazione' | 'bozza' | 'elaborazione' | 'pubblicata' | 'ritirata'
  /** Da dove viene la registrazione: dal ponte (predefinito) o dalla regia dello studio. */
  source?: 'ponte' | 'regia'
  markers?: Marker[]
  /** Inizio e fine proposti per il taglio (secondi), dai segni della regia. */
  cut?: { from: number; to: number }
  /** Da passare in Stereo Tool alla pubblicazione (registrazioni della regia, non ancora elaborate). */
  stereotool?: boolean
  /**
   * Puntata già pubblicata arrivata da fuori (importata da AzuraCast o caricata dal pannello) che deve ancora
   * passare in Stereo Tool, come le registrazioni della regia (vedi elaboraPuntate.ts). Intanto resta ascoltabile
   * com'era.
   */
  daElaborare?: boolean
  /** Tentativi di elaborazione non riusciti (dopo 3 si lascia com'è). */
  errori?: number
  /** Vecchio contatore (versioni fino a 0.1.4x): le puntate fermate così si riprovano una volta. */
  tentativi?: number
  /** Perché è da rivedere (interruzioni, inizio e fine automatici...). */
  reason?: string
  /** Registrazione del ponte ancora in corso da pubblicare appena finisce, tagliata qui (ms). */
  autoPublish?: { from: number; to: number }
  /** Registrazione del ponte sostituita da quella della regia: si toglie appena finisce. */
  replaced?: boolean
  /** Inizio e fine della registrazione (ms). */
  recordedFrom: number
  recordedTo: number
  /** Secondi (della bozza o della puntata pubblicata). */
  length: number
  size: number
  createdAt: number
  publishAt: number
}

export interface ProgramSettings {
  /** Nome breve della stazione negli indirizzi delle API (come su AzuraCast). */
  station: string
  /** Minuti registrati prima e dopo la fascia, per non perdere l'inizio o la fine. */
  marginMinutes: number
}

interface Data {
  settings: ProgramSettings
  programs: Program[]
  episodes: Episode[]
  /**
   * Correzioni di Stereo Tool già applicate: a ogni correzione le puntate rimaste ferme per errore si riprovano una
   * volta (2 = pila di koffi troppo piccola, dicembre 2026).
   */
  ripresaElaborazione?: number
}

/** Alzare quando una correzione rende di nuovo possibile elaborare le puntate fallite. */
const RIPRESA_ELABORAZIONE = 2

const HM = /^([01]\d|2[0-3]):[0-5]\d$/
const minutes = (hm: string): number => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5))

export function slug(s: string): string {
  return (
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'programma'
  )
}

/**
 * Fascia in corso a quell'ora (con i minuti di margine): inizio e fine in ms, oppure null.
 * Gli orari si calcolano sul calendario locale (anche nei giorni del cambio dell'ora); se più fasce
 * sono in corso insieme si prende quella che finisce più tardi.
 */
export function activeSlot(slots: Slot[], now: Date, marginMin = 0): { from: number; to: number } | null {
  const margin = marginMin * 60_000
  let best: { from: number; to: number } | null = null
  // si guarda anche ieri, per le fasce che passano la mezzanotte, e domani, per il margine prima della mezzanotte
  for (const back of [-1, 0, 1]) {
    const y = now.getFullYear()
    const m = now.getMonth()
    const d = now.getDate() - back
    const day = new Date(y, m, d)
    for (const s of slots) {
      if (!s.days.includes(day.getDay())) continue
      const a = minutes(s.start)
      let b = minutes(s.end)
      if (b <= a) b += 24 * 60
      const from = new Date(y, m, d, 0, a).getTime() - margin
      const to = new Date(y, m, d, 0, b).getTime() + margin
      if (now.getTime() >= from && now.getTime() < to && (!best || to > best.to)) best = { from, to }
    }
  }
  return best
}

export function validateProgram(p: Partial<Program>): void {
  if (!p.title?.trim()) throw new Error('scrivi il nome del programma')
  for (const s of p.slots ?? []) {
    if (!HM.test(s.start) || !HM.test(s.end)) throw new Error('orari delle fasce non validi (HH:MM)')
    if (!Array.isArray(s.days) || !s.days.some((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw new Error('scegli almeno un giorno per ogni fascia')
    if (s.start === s.end) throw new Error('una fascia deve durare almeno un minuto')
  }
}

/** Archivio dei programmi e delle puntate (un file JSON più le cartelle dell'audio). */
export class Programs {
  readonly dir: string
  private readonly file: string
  private data: Data
  private readonly now: () => number
  /** Bozze nate da registrazioni interrotte all'improvviso, con la durata ancora da leggere. */
  private readonly interrupted = new Set<string>()

  constructor(dir: string, now: () => number = () => Date.now()) {
    this.dir = dir
    this.now = now
    this.file = join(dir, 'programmi.json')
    for (const d of ['registrazioni', 'puntate', 'copertine', 'originali', 'caricamenti', 'registrazioni-intere']) mkdirSync(join(dir, d), { recursive: true })
    this.data = { settings: { station: 'radio', marginMinutes: 2 }, programs: [], episodes: [] }
    if (existsSync(this.file)) {
      try {
        const d = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Data>
        if (!d || typeof d !== 'object' || (d.programs !== undefined && !Array.isArray(d.programs)) || (d.episodes !== undefined && !Array.isArray(d.episodes))) {
          throw new Error('contenuto non valido')
        }
        this.data = {
          settings: { ...this.data.settings, ...d.settings },
          programs: d.programs ?? [],
          episodes: d.episodes ?? [],
          ripresaElaborazione: d.ripresaElaborazione
        }
      } catch (e) {
        // file rovinato: si riparte vuoti, ma prima lo si copia da parte (il primo salvataggio lo sovrascrive)
        setAsideBroken(this.file, e)
      }
    }
    // registrazioni rimaste a metà (il server si è spento di colpo, senza chiuderle): diventano bozze,
    // con la durata vera letta dal file più tardi (vedi Recorder); senza audio si tolgono come in endRecording.
    // Se il server riparte dentro la stessa fascia, il Recorder continua la stessa puntata (resumable).
    let dropped = false
    const riprova = (this.data.ripresaElaborazione ?? 0) < RIPRESA_ELABORAZIONE
    if (riprova) {
      this.data.ripresaElaborazione = RIPRESA_ELABORAZIONE
      dropped = true
    }
    for (const e of this.data.episodes) {
      // fermate per un errore di Stereo Tool ora corretto: si riprovano da sole
      if (riprova && e.errori && !e.daElaborare && (e.status === 'pubblicata' || e.status === 'ritirata')) {
        delete e.errori
        e.daElaborare = true
      }
      // puntate arrivate da fuori prima che esistesse l'elaborazione (es. importate da AzuraCast): si mettono in coda
      // una volta sola. Si riconoscono perché nascono pubblicate con inizio = data di pubblicazione e senza segni.
      // fermate dal vecchio errore di Stereo Tool (avviso innocuo scambiato per errore): si riprovano da sole
      if (e.tentativi !== undefined) {
        delete e.tentativi
        if (e.status === 'pubblicata' || e.status === 'ritirata') e.daElaborare = true
        dropped = true
      }
      if (e.daElaborare === undefined && (e.status === 'pubblicata' || e.status === 'ritirata') && !e.source && !e.markers && e.recordedFrom === e.publishAt * 1000) {
        e.daElaborare = true
        dropped = true
      }
      // elaborazione con Stereo Tool interrotta dal riavvio: torna da rivedere (il file originale c'è ancora)
      if (e.status === 'elaborazione') {
        e.status = 'bozza'
        e.reason = 'la pubblicazione si è interrotta per un riavvio del server: ripubblicala'
        dropped = true
      }
    }
    for (const e of [...this.data.episodes]) {
      if (e.status !== 'registrazione') continue
      const st = this.fileStat(this.rawFile(e.id))
      if (!st || st.size < 10_000) {
        rmSync(this.rawFile(e.id), { force: true })
        this.data.episodes = this.data.episodes.filter((x) => x !== e)
        dropped = true
        continue
      }
      Object.assign(e, { status: 'bozza', size: st.size, recordedTo: Math.max(e.recordedFrom, st.mtimeMs) })
      this.interrupted.add(e.id)
    }
    if (dropped) this.save()
  }

  /** Bozze rimaste da una registrazione interrotta all'improvviso (in questo avvio). */
  interruptedDrafts(): Episode[] {
    return this.data.episodes.filter((e) => this.interrupted.has(e.id) && e.status === 'bozza').map((e) => ({ ...e }))
  }

  /** La registrazione interrotta riprende (il server è ripartito dentro la fascia): si accoda allo stesso file. */
  resumeRecording(id: string): Episode {
    const e = this.episode(id)
    if (!e || !this.interrupted.has(id) || e.status !== 'bozza') throw new Error('puntata non trovata')
    this.interrupted.delete(id)
    e.status = 'registrazione'
    this.save()
    return { ...e }
  }

  /** Durata letta dal file di una bozza interrotta (la registrazione non è stata chiusa e la durata era 0). */
  setInterruptedLength(id: string, length: number): void {
    const e = this.episode(id)
    if (!e || !this.interrupted.delete(id) || e.status !== 'bozza') return
    e.length = Math.max(0, Math.round(length))
    this.save()
  }

  private save(): void {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 1))
    renameSync(`${this.file}.tmp`, this.file)
  }

  private fileStat(f: string): { size: number; mtimeMs: number } | null {
    try {
      const st = statSync(f)
      return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null
    } catch {
      return null
    }
  }

  private fileSize(f: string): number {
    try {
      return statSync(f).size
    } catch {
      return 0
    }
  }

  settings(): ProgramSettings {
    return { ...this.data.settings }
  }

  setSettings(s: Partial<ProgramSettings>): ProgramSettings {
    if (s.station !== undefined) {
      const st = s.station.trim().toLowerCase()
      if (!/^[a-z0-9_-]{1,40}$/.test(st)) throw new Error('nome della stazione: solo lettere minuscole, numeri, "-" e "_"')
      this.data.settings.station = st
    }
    if (s.marginMinutes !== undefined) this.data.settings.marginMinutes = Math.max(0, Math.min(15, Math.round(Number(s.marginMinutes) || 0)))
    this.save()
    return this.settings()
  }

  // ---------- programmi ----------

  list(): Program[] {
    return this.data.programs.map((p) => ({ ...p, studio: p.studio === true }))
  }

  get(id: string): Program | undefined {
    return this.data.programs.find((p) => p.id === id)
  }

  saveProgram(input: Partial<Program> & { id?: string }): Program {
    validateProgram(input)
    const slots = (input.slots ?? []).map((s) => ({ days: [...new Set(s.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(), start: s.start, end: s.end }))
    const existing = input.id ? this.get(input.id) : undefined
    if (existing) {
      Object.assign(existing, {
        title: input.title!.trim().slice(0, 200),
        description: (input.description ?? '').trim().slice(0, 4000),
        author: (input.author ?? '').trim().slice(0, 300),
        slots,
        record: input.record !== false,
        studio: input.studio === true,
        published: input.published !== false
      })
      this.save()
      return { ...existing }
    }
    let id = slug(input.title!)
    for (let n = 2; this.get(id); n++) id = `${slug(input.title!)}_${n}`
    const p: Program = {
      id,
      title: input.title!.trim().slice(0, 200),
      description: (input.description ?? '').trim().slice(0, 4000),
      author: (input.author ?? '').trim().slice(0, 300),
      slots,
      record: input.record !== false,
      studio: input.studio === true,
      published: input.published !== false,
      art: '',
      artUpdatedAt: 0,
      createdAt: this.now()
    }
    this.data.programs.push(p)
    this.save()
    return { ...p }
  }

  /**
   * Programma importato da un altro server (AzuraCast): tiene lo stesso identificativo, così gli indirizzi
   * delle API restano uguali. Se c'è già non lo cambia. Senza fasce e senza registrazione automatica.
   */
  importProgram(input: { id: string; title: string; description?: string; author?: string }): Program {
    const old = this.get(input.id)
    if (old) return { ...old }
    if (!/^[\w-]{1,80}$/.test(input.id)) throw new Error('identificativo del programma non valido')
    if (!input.title?.trim()) throw new Error('programma senza nome')
    const p: Program = {
      id: input.id,
      title: input.title.trim().slice(0, 200),
      description: (input.description ?? '').trim().slice(0, 4000),
      author: (input.author ?? '').trim().slice(0, 300),
      slots: [],
      record: false,
      studio: false,
      published: true,
      art: '',
      artUpdatedAt: 0,
      createdAt: this.now()
    }
    this.data.programs.push(p)
    this.save()
    return { ...p }
  }

  /**
   * Programma che raccoglie le dirette esterne registrate fuori dagli orari dei programmi (scelta di cristian,
   * 14/12/2026). Lo crea il server la prima volta che serve: non pubblicato, senza fasce e senza registrazione
   * automatica delle fasce. Dal pannello si può rinominare o pubblicare come gli altri; se lo si elimina, alla
   * prossima esterna si ricrea.
   */
  ensureEsterne(): Program {
    const old = this.get(ESTERNE_ID)
    if (old) return { ...old }
    const p: Program = {
      id: ESTERNE_ID,
      title: 'Dirette esterne',
      description: 'Dirette da fuori registrate dal server fuori dagli orari dei programmi.',
      author: '',
      slots: [],
      record: false,
      studio: false,
      published: false,
      art: '',
      artUpdatedAt: 0,
      createdAt: this.now()
    }
    this.data.programs.push(p)
    this.save()
    return { ...p }
  }

  /** Toglie il programma con tutte le sue puntate. */
  removeProgram(id: string): void {
    const p = this.get(id)
    if (!p) throw new Error('programma non trovato')
    for (const e of this.data.episodes.filter((x) => x.programId === id)) this.removeEpisode(e.id)
    if (p.art) rmSync(this.artFile(p), { force: true })
    this.data.programs = this.data.programs.filter((x) => x.id !== id)
    this.save()
  }

  artFile(p: Program): string {
    return join(this.dir, 'copertine', `${p.id}.${p.art || 'jpg'}`)
  }

  setArt(id: string, data: Uint8Array): Program {
    const p = this.get(id)
    if (!p) throw new Error('programma non trovato')
    const png = data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    if (!png && !jpg) throw new Error('la copertina deve essere un\'immagine PNG o JPG')
    if (p.art) rmSync(this.artFile(p), { force: true })
    p.art = png ? 'png' : 'jpg'
    p.artUpdatedAt = Math.floor(this.now() / 1000)
    writeFileSync(this.artFile(p), data)
    this.save()
    return { ...p }
  }

  // ---------- puntate ----------

  rawFile(id: string): string {
    return join(this.dir, 'registrazioni', `${id}.mp3`)
  }

  episodeFile(id: string): string {
    return join(this.dir, 'puntate', `${id}.mp3`)
  }

  /** Copia del file com'era prima di Stereo Tool (puntate arrivate da fuori). */
  originalFile(id: string): string {
    return join(this.dir, 'originali', `${id}.mp3`)
  }

  /** Puntate arrivate da fuori ancora da passare in Stereo Tool, dalla più vecchia. */
  toProcess(): Episode[] {
    return this.data.episodes
      .filter((e) => e.daElaborare && (e.status === 'pubblicata' || e.status === 'ritirata'))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((e) => ({ ...e }))
  }

  /** Esito dell'elaborazione: riuscita (nuova durata) oppure no (si conta il tentativo; dopo 3 si lascia com'è). */
  processed(id: string, result: { length: number } | { error: string }): Episode | null {
    const e = this.episode(id)
    if (!e) return null
    if ('length' in result) {
      e.daElaborare = false
      delete e.errori
      if (result.length > 0) e.length = Math.round(result.length)
      e.size = this.fileSize(this.episodeFile(id))
    } else {
      e.errori = (e.errori ?? 0) + 1
      if (e.errori >= 3) e.daElaborare = false
    }
    this.save()
    return { ...e }
  }

  episodes(programId?: string): Episode[] {
    return this.data.episodes
      .filter((e) => !programId || e.programId === programId)
      .sort((a, b) => b.recordedFrom - a.recordedFrom)
      .map((e) => ({ ...e }))
  }

  episode(id: string): Episode | undefined {
    return this.data.episodes.find((e) => e.id === id)
  }

  /** Nuova registrazione in corso. */
  startRecording(programId: string, from: number, title?: string): Episode {
    const p = this.get(programId)
    if (!p) throw new Error('programma non trovato')
    const d = new Date(from)
    const e: Episode = {
      id: randomUUID(),
      programId,
      title: title ?? `${p.title} del ${d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}`,
      description: '',
      status: 'registrazione',
      recordedFrom: from,
      recordedTo: from,
      length: 0,
      size: 0,
      createdAt: this.now(),
      publishAt: 0
    }
    this.data.episodes.push(e)
    this.save()
    return { ...e }
  }

  /** Fine registrazione: diventa una bozza da rivedere (o sparisce se non c'è audio). */
  endRecording(id: string, to: number, length: number): Episode | null {
    const e = this.episode(id)
    if (!e) return null
    const size = this.fileSize(this.rawFile(id))
    if (size < 10_000) {
      rmSync(this.rawFile(id), { force: true })
      this.data.episodes = this.data.episodes.filter((x) => x.id !== id)
      this.save()
      return null
    }
    Object.assign(e, { status: 'bozza', recordedTo: to, length, size })
    this.save()
    return { ...e }
  }

  /** Cambia i dati della regia su una puntata (segni, taglio, pubblicazione automatica...). */
  patchEpisode(id: string, patch: Partial<Pick<Episode, 'markers' | 'cut' | 'reason' | 'autoPublish' | 'replaced' | 'status'>>): Episode {
    const e = this.episode(id)
    if (!e) throw new Error('puntata non trovata')
    Object.assign(e, patch)
    for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === undefined) delete e[k]
    this.save()
    return { ...e }
  }

  /** Registrazione arrivata dalla regia (il file è già in registrazioni/<id>.mp3). */
  addStudioEpisode(input: { id: string; programId: string; from: number; to: number; length: number; markers: Marker[]; cut: { from: number; to: number }; reason?: string }): Episode {
    const p = this.get(input.programId)
    if (!p) throw new Error('programma non trovato')
    const d = new Date(input.from)
    const e: Episode = {
      id: input.id,
      programId: p.id,
      title: `${p.title} del ${d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}`,
      description: '',
      status: 'bozza',
      source: 'regia',
      markers: input.markers,
      cut: input.cut,
      stereotool: true,
      ...(input.reason ? { reason: input.reason } : {}),
      recordedFrom: input.from,
      recordedTo: input.to,
      length: input.length,
      size: this.fileSize(this.rawFile(input.id)),
      createdAt: this.now(),
      publishAt: 0
    }
    this.data.episodes.push(e)
    this.save()
    return { ...e }
  }

  /** Dopo il taglio: puntata pubblicata. */
  published(id: string, meta: { title: string; description: string; length: number }): Episode {
    const e = this.episode(id)
    if (!e) throw new Error('puntata non trovata')
    delete e.reason
    delete e.autoPublish
    Object.assign(e, {
      status: 'pubblicata',
      stereotool: false,
      title: meta.title.trim().slice(0, 300) || e.title,
      description: meta.description.trim().slice(0, 4000),
      length: meta.length,
      size: this.fileSize(this.episodeFile(id)),
      publishAt: e.publishAt || Math.floor(this.now() / 1000)
    })
    this.tieniIntera(id)
    this.save()
    return { ...e }
  }

  /**
   * Puntata già pronta (registrata fuori e caricata dal pannello, oppure importata da AzuraCast): il file è già in
   * puntate/<id>.mp3 e la puntata nasce pubblicata, con la data scelta.
   */
  addReadyEpisode(input: { id: string; programId: string; title: string; description?: string; publishAt: number; length: number }): Episode {
    const p = this.get(input.programId)
    if (!p) throw new Error('programma non trovato')
    if (this.episode(input.id)) throw new Error('puntata già presente')
    if (!/^[\w-]{1,80}$/.test(input.id)) throw new Error('identificativo della puntata non valido')
    const at = Math.round(input.publishAt) || Math.floor(this.now() / 1000)
    const e: Episode = {
      id: input.id,
      programId: p.id,
      title: input.title.trim().slice(0, 300) || `${p.title} del ${new Date(at * 1000).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}`,
      description: (input.description ?? '').trim().slice(0, 4000),
      status: 'pubblicata',
      daElaborare: true,
      recordedFrom: at * 1000,
      recordedTo: at * 1000 + Math.round(input.length) * 1000,
      length: Math.round(input.length),
      size: this.fileSize(this.episodeFile(input.id)),
      createdAt: this.now(),
      publishAt: at
    }
    this.data.episodes.push(e)
    this.save()
    return { ...e }
  }

  /** Solo titolo e descrizione (puntata già pubblicata). */
  editEpisode(id: string, meta: { title?: string; description?: string }): Episode {
    const e = this.episode(id)
    if (!e) throw new Error('puntata non trovata')
    if (meta.title?.trim()) e.title = meta.title.trim().slice(0, 300)
    if (meta.description !== undefined) e.description = meta.description.trim().slice(0, 4000)
    this.save()
    return { ...e }
  }

  /**
   * Sposta una bozza in un altro programma (es. una diretta esterna registrata fuori orario, 14/12/2026). Se il
   * titolo è ancora quello automatico ("<programma> del …" o "Diretta esterna del …") prende il nome del nuovo programma.
   */
  moveEpisode(id: string, programId: string): Episode {
    const e = this.episode(id)
    if (!e) throw new Error('puntata non trovata')
    if (e.status !== 'bozza') throw new Error('si possono spostare solo le puntate da rivedere')
    const to = this.get(programId)
    if (!to) throw new Error('programma non trovato')
    if (e.programId === to.id) return { ...e }
    const from = this.get(e.programId)
    for (const prefix of [from ? `${from.title} del ` : null, 'Diretta esterna del ']) {
      if (prefix && e.title.startsWith(prefix)) {
        e.title = `${to.title} del ${e.title.slice(prefix.length)}`.slice(0, 300)
        break
      }
    }
    e.programId = to.id
    this.save()
    return { ...e }
  }

  /** Ritira una puntata pubblicata (non si vede più, il file resta) o la rimette in pubblico. */
  setVisible(id: string, visible: boolean): Episode {
    const e = this.episode(id)
    if (!e || (e.status !== 'pubblicata' && e.status !== 'ritirata')) throw new Error('puntata non trovata')
    e.status = visible ? 'pubblicata' : 'ritirata'
    this.save()
    return { ...e }
  }

  /**
   * Registrazione intera di una puntata appena pubblicata: si tiene per INTERE_GIORNI giorni in
   * registrazioni-intere/ invece di cancellarla (19/12/2026: una puntata pubblicata da sola con un taglio sbagliato
   * aveva fatto sparire la prima ora del programma). Si cancella con pulisciIntere o con la puntata.
   */
  private tieniIntera(id: string): void {
    const raw = this.rawFile(id)
    if (!existsSync(raw)) return
    try {
      renameSync(raw, this.wholeFile(id))
      const t = new Date(this.now())
      utimesSync(this.wholeFile(id), t, t)
    } catch {
      rmSync(raw, { force: true })
    }
  }

  /** Registrazione intera tenuta dopo la pubblicazione (vedi tieniIntera). */
  wholeFile(id: string): string {
    return join(this.dir, 'registrazioni-intere', `${id}.mp3`)
  }

  /** Cancella le registrazioni intere tenute da più di INTERE_GIORNI giorni. */
  pulisciIntere(): number {
    const dir = join(this.dir, 'registrazioni-intere')
    const limite = this.now() - INTERE_GIORNI * 24 * 3600_000
    let n = 0
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      try {
        if (statSync(join(dir, f)).mtimeMs < limite) {
          rmSync(join(dir, f), { force: true })
          n++
        }
      } catch {
        // file sparito nel frattempo
      }
    }
    return n
  }

  removeEpisode(id: string): void {
    rmSync(this.wholeFile(id), { force: true })
    rmSync(this.rawFile(id), { force: true })
    rmSync(this.episodeFile(id), { force: true })
    rmSync(this.originalFile(id), { force: true })
    this.data.episodes = this.data.episodes.filter((x) => x.id !== id)
    this.save()
  }

  /** Puntate visibili al pubblico, dalla più recente. */
  publicEpisodes(programId: string): Episode[] {
    return this.episodes(programId).filter((e) => e.status === 'pubblicata' && existsSync(this.episodeFile(e.id)))
  }

  publicPrograms(): Program[] {
    return this.list().filter((p) => p.published)
  }
}

// ---------- formato delle API pubbliche di AzuraCast ----------

function mmss(s: number): string {
  const t = Math.round(s)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = t % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

function short(s: string): string {
  return s.length > 100 ? `${s.slice(0, 100)}...` : s
}

/** Api_Podcast di AzuraCast (solo i campi che hanno senso qui; gli altri con valori neutri). */
export function apiPodcast(p: Program, episodes: number, base: string, station: string, stationName: string): Record<string, unknown> {
  const root = `${base}/api/station/${station}/public/podcast/${p.id}`
  return {
    id: p.id,
    storage_location_id: 0,
    source: 'manual',
    playlist_id: null,
    playlist_auto_publish: false,
    title: p.title,
    link: null,
    description: p.description,
    description_short: short(p.description),
    explicit: false,
    is_enabled: true,
    branding_config: { public_custom_html: null, enable_op3_prefix: false },
    language: 'it',
    language_name: 'Italian',
    author: p.author || stationName,
    email: '',
    has_custom_art: p.art !== '',
    art: `${root}/art${p.artUpdatedAt ? `-${p.artUpdatedAt}.jpg` : ''}`,
    art_updated_at: p.artUpdatedAt,
    guid: p.id,
    is_published: p.published,
    episodes,
    categories: [],
    links: {
      self: root,
      episodes: `${root}/episodes`,
      public_episodes: `${base}/podcast.html#${p.id}`,
      public_feed: ''
    }
  }
}

/** Api_PodcastEpisode di AzuraCast. */
export function apiEpisode(e: Episode, p: Program, base: string, station: string): Record<string, unknown> {
  const root = `${base}/api/station/${station}/public/podcast/${p.id}/episode/${e.id}`
  return {
    id: e.id,
    title: e.title,
    link: null,
    description: e.description,
    description_short: short(e.description),
    explicit: false,
    season_number: null,
    episode_number: null,
    created_at: Math.floor(e.createdAt / 1000),
    publish_at: e.publishAt,
    is_published: true,
    has_media: true,
    playlist_media_id: null,
    playlist_media: null,
    media: { id: e.id, original_name: `${e.id}.mp3`, length: e.length, length_text: mmss(e.length), path: `${e.id}.mp3`, size: e.size },
    has_custom_art: false,
    // la puntata usa la copertina del programma
    art: `${base}/api/station/${station}/public/podcast/${p.id}/art${p.artUpdatedAt ? `-${p.artUpdatedAt}.jpg` : ''}`,
    art_updated_at: 0,
    links: {
      self: root,
      public: `${base}/podcast.html#${p.id}/${e.id}`,
      download: `${root}/download.mp3`
    }
  }
}
