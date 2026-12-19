/**
 * Puntate dei programmi fatti dallo studio (scelte di cristian, 23/11/2026).
 *
 * La regia registra anche lei i programmi segnati "Va in onda dallo studio". A fine registrazione chiede
 * al server cosa fare (POST /api/programmi/regia/fine):
 *   - la regia non si è mai scollegata dal ponte e il ponte ha la sua registrazione → si tiene quella del
 *     ponte (già passata dal processore della diretta), tagliata sui segni di inizio e fine della regia,
 *     e si pubblica subito. Il file della regia non viaggia sul 4G.
 *   - ci sono state interruzioni (o il ponte non ha registrato) → la regia manda il suo file
 *     (PUT /api/programmi/regia/registrazione), che diventa la puntata al posto di quella del ponte, con i
 *     segni nei punti delle interruzioni. Alla pubblicazione passa in Stereo Tool come ultimo passaggio.
 * Se inizio e fine sono stati entrambi automatici (dal palinsesto, nessun segno) la puntata resta da
 * rivedere anche senza interruzioni. Si rivede dal pannello o da Telegram. Dal 19/12/2026 nessuna puntata si pubblica
 * da sola: anche quelle senza problemi restano da rivedere, con il taglio già messo (scelta di cristian).
 */
import { randomUUID } from 'node:crypto'
import type { CollegamentoStudio, Interruzione } from './collegamentoStudio.ts'
import type { Episode, Marker, Programs } from './programmi.ts'

export interface FineRegia {
  programId: string
  /** Inizio e fine della registrazione della regia (ms). */
  startedAt: number
  endedAt: number
  /** Segni di inizio e fine programma (ms), se messi in regia (o registrazione avviata/fermata a mano). */
  startMark: number | null
  endMark: number | null
  /** Inizio e fine automatici dal palinsesto, senza segni. */
  startAuto: boolean
  endAuto: boolean
}

/** Margine di tolleranza tra gli orologi di regia e server (ms). */
const TOLLERANZA = 5000
/**
 * Registrazione della regia più corta di così: non è il programma (19/12/2026: cristian l'ha fermata subito
 * perché non era in studio e il programma è andato in onda da fuori). Non decide il taglio della puntata del ponte.
 */
export const REGIA_TROPPO_BREVE_MS = 5 * 60_000
const minutiTesto = (s: number): string => (s < 90 ? `${Math.round(s)} secondi` : `${Math.round(s / 60)} minuti`)

export function leggiFine(q: Record<string, unknown>): FineRegia {
  const n = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
  const startedAt = n(q.startedAt)
  const endedAt = n(q.endedAt)
  if (!q.programId || startedAt === null || endedAt === null || endedAt <= startedAt) throw new Error('dati della registrazione non validi')
  return {
    programId: String(q.programId),
    startedAt,
    endedAt,
    startMark: n(q.startMark),
    endMark: n(q.endMark),
    startAuto: q.startAuto === true || q.startAuto === '1' || q.startAuto === 'true',
    endAuto: q.endAuto === true || q.endAuto === '1' || q.endAuto === 'true'
  }
}

/** Inizio e fine del programma (ms): i segni se ci sono, altrimenti la registrazione intera. */
function taglio(f: FineRegia): { from: number; to: number } {
  const from = f.startMark !== null && f.startMark >= f.startedAt && f.startMark < f.endedAt ? f.startMark : f.startedAt
  const to = f.endMark !== null && f.endMark > from && f.endMark <= f.endedAt ? f.endMark : f.endedAt
  return { from, to }
}

const hms = (s: number): string => {
  const t = Math.max(0, Math.round(s))
  return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

/** Segni di inizio, fine e interruzioni, in secondi dall'inizio del file che comincia a `base` (ms). */
export function segni(f: FineRegia, base: number, interr: Interruzione[], chi: 'regia' | 'esterna' = 'regia'): Marker[] {
  const out: Marker[] = []
  const t = taglio(f)
  if (f.startMark !== null || !f.startAuto) out.push({ at: Math.max(0, (t.from - base) / 1000), kind: 'inizio' })
  for (const i of interr) {
    out.push({
      at: Math.max(0, (i.from - base) / 1000),
      kind: 'interruzione',
      length: Math.round((i.to - i.from) / 1000),
      note: i.kind === 'avvio' ? 'il server è ripartito' : chi === 'esterna' ? 'Radio Esterna scollegata dal ponte' : 'regia scollegata dal ponte'
    })
  }
  if (f.endMark !== null || !f.endAuto) out.push({ at: Math.max(0, (t.to - base) / 1000), kind: 'fine' })
  return out.sort((a, b) => a.at - b.at)
}

function motivo(interr: Interruzione[], f: FineRegia): string | undefined {
  if (interr.length) return `${interr.length} ${interr.length === 1 ? 'interruzione' : 'interruzioni'} del collegamento: controlla i segni rossi`
  if (f.startAuto && f.endAuto) return 'inizio e fine automatici dal palinsesto: controlla dove iniziare e finire'
  return undefined
}

/** Quanto prima dell'inizio della registrazione del server può partire il file della regia o dell'app (margine delle fasce). */
const COPERTURA_INIZIO = 15 * 60_000

/** Il file arrivato (regia o app) copre la registrazione del server, dall'inizio alla fine (con un margine)? */
function copre(f: FineRegia, old: Episode): boolean {
  if (f.startedAt > old.recordedFrom + COPERTURA_INIZIO) return false
  if (old.status === 'registrazione') return true
  return f.endedAt >= old.recordedTo - COPERTURA_INIZIO
}

/** Minuti di registrazione del server che un taglio può lasciare fuori senza chiedere di rivedere. */
const FUORI_TAGLIO_S = 15 * 60

/** Il taglio lascia fuori più di 15 minuti all'inizio o alla fine? Descrizione per il motivo, null se no. */
function parziali(from: number, to: number, length: number): string | null {
  const parti: string[] = []
  if (from > FUORI_TAGLIO_S) parti.push(`mancano i primi ${minutiTesto(from)}`)
  if (length > 0 && length - to > FUORI_TAGLIO_S) parti.push(`mancano gli ultimi ${minutiTesto(length - to)}`)
  return parti.length ? parti.join(', ') : null
}

export interface PuntateRegiaDeps {
  programs: Programs
  studio: CollegamentoStudio
  /** Pubblica una bozza tagliata (secondi). */
  publish: (id: string, meta: { from: number; to: number; title: string; description: string }) => Promise<Episode>
  /** Nuova puntata da rivedere (pannello + Telegram). */
  daRivedere: (e: Episode) => void
  /** Durata del file in secondi. */
  seconds: (file: string) => Promise<number>
  /** Chi registra: la regia dello studio o l'app Radio Esterna (cambia solo le note dei segni). */
  chi?: 'regia' | 'esterna'
  /**
   * C'è stata una diretta esterna in onda tra `from` e `to` (ms)? Solo per la regia: in quel caso il suo file
   * non è quello andato in onda e non si usa mai (vale la registrazione del server o quella dell'app Radio Esterna).
   */
  esterna?: (from: number, to: number) => boolean
  log?: (s: string) => void
}

export class PuntateRegia {
  private readonly d: PuntateRegiaDeps
  private readonly log: (s: string) => void

  /** "la regia" o "Radio Esterna", per i motivi delle puntate da rivedere. */
  private get chiTesto(): string {
    return this.d.chi === 'esterna' ? 'Radio Esterna' : 'la regia'
  }

  constructor(d: PuntateRegiaDeps) {
    this.d = d
    this.log = d.log ?? ((s) => console.log(`[puntate regia] ${s}`))
  }

  /** Registrazione del ponte dello stesso programma che copre il programma. */
  private registrazionePonte(f: FineRegia): Episode | undefined {
    const t = taglio(f)
    return this.d.programs
      .episodes(f.programId)
      .find(
        (e) =>
          e.source !== 'regia' &&
          !e.replaced &&
          (e.status === 'registrazione' || e.status === 'bozza') &&
          e.recordedFrom <= t.from + TOLLERANZA &&
          (e.status === 'registrazione' || e.recordedTo >= t.to - TOLLERANZA)
      )
  }

  /** Registrazione del ponte dello stesso programma in corso (o appena finita) quando la regia registrava. */
  private registrazionePonteVicina(f: FineRegia): Episode | undefined {
    return this.d.programs
      .episodes(f.programId)
      .find(
        (e) =>
          e.source !== 'regia' &&
          !e.replaced &&
          (e.status === 'registrazione' || e.status === 'bozza') &&
          e.recordedFrom <= f.endedAt + TOLLERANZA &&
          (e.status === 'registrazione' || e.recordedTo >= f.startedAt - TOLLERANZA)
      )
  }

  /** Fine registrazione in regia: si tiene quella del ponte ("ponte") o serve il file della regia ("regia"). */
  async fine(f: FineRegia): Promise<{ usa: 'ponte' | 'regia'; interruzioni: Interruzione[]; revisione: boolean }> {
    if (!this.d.programs.get(f.programId)) throw new Error('programma non trovato')
    const interr = this.d.studio.interruzioni(f.startedAt, f.endedAt)
    const why = motivo(interr, f)
    const t = taglio(f)
    // fermata subito (nessuno in studio): la puntata del ponte resta intera, da rivedere come le altre bozze
    if (t.to - t.from < REGIA_TROPPO_BREVE_MS) {
      const ponte = this.registrazionePonteVicina(f)
      if (ponte) {
        this.log(`${ponte.title}: la regia ha registrato solo ${minutiTesto((t.to - t.from) / 1000)}, la registrazione del ponte resta intera da rivedere`)
        return { usa: 'ponte', interruzioni: [], revisione: true }
      }
    }
    // nel programma c'era una diretta esterna (19/12/2026: RickyDJ con Radio Esterna, nessuno in studio): il file
    // della regia non è quello andato in onda e non si usa mai, nemmeno se la regia si è scollegata. Vale la
    // registrazione del server (con i segni delle cadute della regia, da rivedere); se l'app Radio Esterna manda il
    // suo file perché il suo collegamento è caduto, vale quello (vedi ricevuto, chi = 'esterna').
    const esterna = this.d.chi !== 'esterna' && !!this.d.esterna?.(f.startedAt, f.endedAt)
    if (esterna && interr.length) {
      const ponte = this.registrazionePonteVicina(f)
      if (!ponte) {
        this.log(`${f.programId}: c'era una diretta esterna in onda, il file della regia non si usa (registrazione del server non trovata: controlla le puntate)`)
        return { usa: 'ponte', interruzioni: [], revisione: true }
      }
      const cut = { from: Math.max(0, (t.from - ponte.recordedFrom) / 1000), to: (t.to - ponte.recordedFrom) / 1000 }
      const reason = `${interr.length === 1 ? 'la regia si è scollegata una volta' : `la regia si è scollegata ${interr.length} volte`} mentre c'era anche una diretta esterna: tenuta la registrazione del server, controlla i segni rossi`
      const markers = segni(f, ponte.recordedFrom, interr)
      const e = this.d.programs.patchEpisode(ponte.id, ponte.status === 'registrazione' ? { markers, cut, reason, autoPublish: undefined } : { markers, cut: { ...cut, to: Math.min(cut.to, ponte.length || cut.to) }, reason })
      if (ponte.status === 'bozza') this.d.daRivedere(e)
      this.log(`${ponte.title}: c'era una diretta esterna in onda, tenuta la registrazione del server (da rivedere)`)
      return { usa: 'ponte', interruzioni: [], revisione: true }
    }
    const ep = interr.length ? undefined : this.registrazionePonte(f)
    if (!ep) {
      if (esterna) {
        this.log(`${f.programId}: c'era una diretta esterna in onda, il file della regia non si usa (registrazione del server non trovata: controlla le puntate)`)
        return { usa: 'ponte', interruzioni: [], revisione: true }
      }
      return { usa: 'regia', interruzioni: interr, revisione: !!why }
    }
    const cut = { from: Math.max(0, (t.from - ep.recordedFrom) / 1000), to: (t.to - ep.recordedFrom) / 1000 }
    const markers = segni(f, ep.recordedFrom, [])
    if (ep.status === 'registrazione') {
      // si pubblica (o si segnala) appena il ponte chiude la sua registrazione: vedi dopoRegistrazione
      this.d.programs.patchEpisode(ep.id, { markers, cut, reason: why, autoPublish: why ? undefined : t })
    } else {
      const to = Math.min(cut.to, ep.length || cut.to)
      const parziale = why ? null : parziali(cut.from, to, ep.length)
      const e = this.d.programs.patchEpisode(ep.id, {
        markers,
        cut: parziale ? { from: 0, to: ep.length } : { ...cut, to },
        reason: parziale ? `${this.chiTesto} ha registrato solo una parte (${parziale}): la puntata è intera, controlla dove iniziare e finire` : why
      })
      if (why || parziale) this.d.daRivedere(e)
      else await this.pubblica(e)
    }
    this.log(`${ep.title}: tenuta la registrazione del ponte${why ? ', da rivedere' : ''}`)
    return { usa: 'ponte', interruzioni: [], revisione: !!why }
  }

  /**
   * Puntata pronta, con il taglio sui segni di chi conduce: si rivede sempre prima di pubblicarla, niente
   * pubblicazione automatica (scelta di cristian, 19/12/2026: "rivediamo sempre per sicurezza").
   */
  private async pubblica(e: Episode): Promise<void> {
    this.log(`${e.title}: pronta, da rivedere e pubblicare`)
    this.d.daRivedere(e)
  }

  /**
   * Il ponte ha chiuso una sua registrazione: se la regia l'ha sostituita si toglie, se la regia ha
   * chiesto di pubblicarla lo si fa adesso. Restituisce true se ci ha pensato lei (niente avviso solito).
   */
  dopoRegistrazione(e: Episode): boolean {
    const cur = this.d.programs.episode(e.id)
    if (!cur) return true
    if (cur.replaced) {
      this.d.programs.removeEpisode(cur.id)
      this.log(`${cur.title}: registrazione del ponte tolta, si usa quella della regia`)
      return true
    }
    if (cur.autoPublish) {
      const from = Math.max(0, (cur.autoPublish.from - cur.recordedFrom) / 1000)
      const to = Math.min(cur.length || Infinity, (cur.autoPublish.to - cur.recordedFrom) / 1000)
      // la regia ha segnato molto meno della registrazione (fermata subito, programma andato in onda da fuori):
      // pubblicando si terrebbero pochi secondi e il resto si cancellerebbe. Si tiene tutto, da rivedere.
      if (to - from < REGIA_TROPPO_BREVE_MS / 1000 || (cur.length > 0 && to - from < cur.length / 2)) {
        const e2 = this.d.programs.patchEpisode(cur.id, {
          autoPublish: undefined,
          cut: { from: 0, to: cur.length },
          markers: [],
          reason: `la registrazione ${this.d.chi === 'esterna' ? 'di Radio Esterna' : 'della regia'} è durata solo ${minutiTesto(Math.max(0, to - from))} su ${minutiTesto(cur.length)}: controlla dove iniziare e finire`
        })
        this.log(`${cur.title}: ${this.chiTesto} ha segnato solo ${minutiTesto(Math.max(0, to - from))}, puntata intera da rivedere`)
        this.d.daRivedere(e2)
        return true
      }
      // 19/12/2026: RickyDJ ha premuto Registra un'ora dopo l'inizio di "Non c'è sabato senza sale": la puntata è
      // stata pubblicata da sola dalle 10:59 e il resto cancellato. Se il taglio lascia fuori più di 15 minuti
      // all'inizio o alla fine della registrazione del server, niente pubblicazione automatica: intera, da rivedere.
      const parziale = parziali(from, to, cur.length)
      if (parziale) {
        const e2 = this.d.programs.patchEpisode(cur.id, {
          autoPublish: undefined,
          cut: { from: 0, to: cur.length },
          markers: [
            ...(cur.markers ?? []).filter((m) => m.kind === 'interruzione'),
            { at: from, kind: 'inizio' } satisfies Marker,
            { at: to, kind: 'fine' } satisfies Marker
          ].sort((a, b) => a.at - b.at),
          reason: `${this.chiTesto} ha registrato solo una parte (${parziale}): la puntata è intera, controlla dove iniziare e finire`
        })
        this.log(`${cur.title}: ${this.chiTesto} ha registrato solo una parte (${parziale}), puntata intera da rivedere`)
        this.d.daRivedere(e2)
        return true
      }
      const e2 = this.d.programs.patchEpisode(cur.id, { autoPublish: undefined, cut: { from, to } })
      void this.pubblica(e2)
      return true
    }
    if (cur.markers?.length || cur.reason) {
      this.d.daRivedere(cur)
      return true
    }
    return false
  }

  /** File della regia ricevuto (già salvato in registrazioni/<id>.mp3 con l'id dato da nuovoId()). */
  async ricevuto(id: string, f: FineRegia): Promise<Episode> {
    if (!this.d.programs.get(f.programId)) throw new Error('programma non trovato')
    const interr = this.d.studio.interruzioni(f.startedAt, f.endedAt)
    const why = motivo(interr, f)
    const length = (await this.d.seconds(this.d.programs.rawFile(id)).catch(() => 0)) || Math.round((f.endedAt - f.startedAt) / 1000)
    const t = taglio(f)
    const cut = { from: Math.max(0, (t.from - f.startedAt) / 1000), to: Math.min(length, (t.to - f.startedAt) / 1000) }
    if (this.d.chi !== 'esterna' && this.d.esterna?.(f.startedAt, f.endedAt)) {
      // file della regia arrivato lo stesso (deciso prima): si tiene da parte, senza togliere le altre puntate
      const reason = 'durante il programma era in onda una diretta esterna: questo è l\'audio dello studio, non quello andato in onda'
      const e = this.d.programs.addStudioEpisode({ id, programId: f.programId, from: f.startedAt, to: f.endedAt, length, markers: [], cut, reason })
      this.log(`ricevuta la registrazione della regia: ${e.title}, ma c'era una diretta esterna in onda: tenuta da parte, da rivedere`)
      this.d.daRivedere(e)
      return this.d.programs.episode(id) ?? e
    }
    const e = this.d.programs.addStudioEpisode({ id, programId: f.programId, from: f.startedAt, to: f.endedAt, length, markers: segni(f, f.startedAt, interr, this.d.chi), cut, reason: why })
    // la registrazione del ponte dello stesso programma non serve più
    for (const old of this.d.programs.episodes(f.programId)) {
      if (old.source === 'regia' || old.id === id) continue
      if (old.recordedFrom > f.endedAt + TOLLERANZA || (old.status !== 'registrazione' && old.recordedTo < f.startedAt - TOLLERANZA)) continue
      // il file nuovo copre solo un pezzo (per esempio 10 minuti di un ospite da fuori con Radio Esterna dentro un
      // programma di 2 ore): la registrazione del server resta, altrimenti si perderebbe il resto del programma
      if (!copre(f, old)) {
        this.log(`${e.title}: copre solo una parte di "${old.title}", che resta`)
        continue
      }
      if (old.status === 'bozza') this.d.programs.removeEpisode(old.id)
      else if (old.status === 'registrazione') this.d.programs.patchEpisode(old.id, { replaced: true })
    }
    this.log(`ricevuta la registrazione della regia: ${e.title} (${hms(length)})${why ? `, da rivedere: ${why}` : ''}`)
    if (why) this.d.daRivedere(e)
    else await this.pubblica(e)
    return this.d.programs.episode(id) ?? e
  }

  nuovoId(): string {
    return randomUUID()
  }
}
