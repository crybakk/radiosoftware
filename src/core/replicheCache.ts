import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { occurrencesOnDay } from './events'
import type { ScheduledEvent, Track } from './types'

/**
 * Puntate delle repliche scaricate in anticipo sul PC della regia.
 *
 * La replica arriva dal server: in streaming, una caduta del 4G di qualche secondo la farebbe finire a metà.
 * Per questo, nelle ore prima di una replica programmata negli eventi, la regia scarica la puntata in una
 * cartella sua e alla messa in onda la suona da lì. Se lo scaricamento non è finito, si va in streaming
 * (con la ripresa automatica, vedi flussoRipresa.ts).
 *
 * Le puntate scaricate servono solo alla messa in onda della regia: non si vedono in libreria e si
 * cancellano da sole dopo due giorni.
 */

/** Ore prima della replica in cui si comincia a scaricare la puntata. */
export const ANTICIPO_ORE = 3
/** Dopo quanto si cancella una puntata scaricata che non serve più. */
export const TIENI_MS = 2 * 24 * 3600_000
/** Velocità massima dello scaricamento (byte al secondo): non deve rubare linea alla diretta. */
export const VELOCITA_MAX = 600 * 1024
/** Tentativi di scaricamento prima di arrendersi (al giro dopo si riprova da dove si era arrivati). */
const TENTATIVI = 5

export interface ReplicaInArrivo {
  programId: string
  episodeId?: string
  at: Date
}

/** Repliche degli eventi che partono fra adesso e le prossime `ore`. */
export function replicheInArrivo(events: ScheduledEvent[], now: Date, ore = ANTICIPO_ORE): ReplicaInArrivo[] {
  const to = now.getTime() + ore * 3600_000
  const out: ReplicaInArrivo[] = []
  for (let d = 0; d <= Math.ceil(ore / 24) + 1; d++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d)
    for (const ev of events) {
      const replays = ev.actions.filter((a): a is Extract<typeof a, { type: 'replay' }> => a.type === 'replay')
      if (!replays.length) continue
      for (const at of occurrencesOnDay(ev, day)) {
        if (at.getTime() <= now.getTime() || at.getTime() > to) continue
        for (const a of replays) out.push({ programId: a.programId, episodeId: a.episodeId || undefined, at })
      }
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime())
}

type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>

const pausa = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class ReplicheCache {
  private inCorso = new Map<string, Promise<string>>()

  constructor(
    readonly dir: string,
    private fetchFn: Fetch,
    private log: (riga: string) => void = () => {},
    private opts: { velocitaMax?: number; attesaTentativiMs?: number; silenzioMs?: number } = {}
  ) {}

  /** Il file in cui finisce la puntata di questo indirizzo. */
  fileFor(url: string): string {
    return join(this.dir, `${createHash('sha1').update(url).digest('hex').slice(0, 20)}.mp3`)
  }

  /** Il file della puntata, se è già scaricata tutta. */
  pronto(url: string): string | null {
    const f = this.fileFor(url)
    return existsSync(f) ? f : null
  }

  /** La replica da mandare in onda: dal file sul PC se è pronto, altrimenti in streaming. */
  perLaMessaInOnda(track: Track): Track {
    if (!/^https?:\/\//i.test(track.path)) return track
    const f = this.pronto(track.path)
    return f ? { ...track, path: f } : track
  }

  /** Scarica la puntata (una volta sola anche se chiesta più volte). Restituisce il file. */
  scarica(url: string, titolo = ''): Promise<string> {
    const f = this.pronto(url)
    if (f) return Promise.resolve(f)
    let p = this.inCorso.get(url)
    if (!p) {
      p = this.scaricaOra(url, titolo).finally(() => this.inCorso.delete(url))
      this.inCorso.set(url, p)
    }
    return p
  }

  private async scaricaOra(url: string, titolo: string): Promise<string> {
    mkdirSync(this.dir, { recursive: true })
    const file = this.fileFor(url)
    const parte = `${file}.part`
    const nome = titolo ? `"${titolo}"` : 'della replica'
    let ultimoErrore = ''
    for (let i = 0; i < TENTATIVI; i++) {
      if (i > 0) await pausa((this.opts.attesaTentativiMs ?? 10_000) * i)
      try {
        // si riprende da dove ci si era fermati (il server accetta le richieste parziali)
        const gia = existsSync(parte) ? statSync(parte).size : 0
        const res = await this.fetchFn(url, gia ? { headers: { Range: `bytes=${gia}-` } } : undefined)
        if (res.status === 416 && gia) {
          // già tutto scaricato, se la grandezza è quella giusta; altrimenti la puntata sul server è cambiata
          // (rifatta più corta): il pezzo vecchio non serve e si ricomincia da capo
          await res.body?.cancel().catch(() => undefined)
          if (this.totale(res, 0) === gia) {
            renameSync(parte, file)
            return file
          }
          unlinkSync(parte)
          throw new Error('la puntata sul server è cambiata')
        }
        if (!res.ok || !res.body) throw new Error(`il server risponde ${res.status}`)
        const riparte = gia > 0 && res.status === 206
        const totale = this.totale(res, riparte ? gia : 0)
        await this.scrivi(res.body, parte, riparte)
        const scritti = statSync(parte).size
        if (totale && scritti < totale) throw new Error(`interrotto a ${Math.round((scritti / totale) * 100)}%`)
        renameSync(parte, file)
        this.log(`replica: puntata ${nome} scaricata sul PC (${Math.round(scritti / 1048576)} MB), andrà in onda da qui`)
        return file
      } catch (err) {
        ultimoErrore = err instanceof Error ? err.message : String(err)
      }
    }
    this.log(`replica: puntata ${nome} non scaricata (${ultimoErrore}), si riprova fra poco; se non ci si riesce andrà in streaming`)
    throw new Error(ultimoErrore)
  }

  private totale(res: Response, da: number): number {
    const range = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')
    if (range) return Number(range[1])
    const len = Number(res.headers.get('content-length'))
    return Number.isFinite(len) && len > 0 ? da + len : 0
  }

  private async scrivi(body: ReadableStream<Uint8Array>, file: string, accoda: boolean): Promise<void> {
    const out = createWriteStream(file, { flags: accoda ? 'a' : 'w' })
    // disco pieno o cartella non scrivibile: l'errore arriva da qui e ferma solo lo scaricamento, non la regia
    const guasto = new Promise<never>((_, j) => out.once('error', j))
    guasto.catch(() => undefined)
    const max = this.opts.velocitaMax ?? VELOCITA_MAX
    const inizio = Date.now()
    let byte = 0
    const reader = body.getReader()
    try {
      for (;;) {
        // linea appesa senza errori (succede col 4G): dopo un po' si considera caduta e si riprova
        let t: ReturnType<typeof setTimeout> | undefined
        const scaduto = new Promise<never>((_, j) => {
          t = setTimeout(() => {
            void reader.cancel().catch(() => undefined)
            j(new Error('nessun dato dal server'))
          }, this.opts.silenzioMs ?? 30_000)
        })
        const { done, value } = await Promise.race([reader.read(), scaduto, guasto]).finally(() => clearTimeout(t))
        if (done) break
        if (!out.write(value)) await Promise.race([new Promise<void>((r) => out.once('drain', () => r())), guasto])
        byte += value.length
        // velocità limitata: la linea serve prima di tutto alla diretta
        const anticipo = (byte / max) * 1000 - (Date.now() - inizio)
        if (max > 0 && anticipo > 50) await pausa(anticipo)
      }
      await Promise.race([new Promise<void>((r) => out.end(() => r())), guasto])
    } catch (e) {
      void reader.cancel().catch(() => undefined)
      // quello che è arrivato resta sul disco: il tentativo dopo riprende da lì
      if (!out.errored) await Promise.race([new Promise<void>((r) => out.end(() => r())), guasto]).catch(() => undefined)
      throw e
    } finally {
      out.destroy()
    }
  }

  /** Cancella le puntate scaricate da più di due giorni (e i pezzi rimasti a metà da tanto). */
  pulisci(now = Date.now()): void {
    if (!existsSync(this.dir)) return
    for (const nome of readdirSync(this.dir)) {
      const f = join(this.dir, nome)
      try {
        if (now - statSync(f).mtimeMs > TIENI_MS) unlinkSync(f)
      } catch {
        // un file in uso o già tolto: ci si riprova la volta dopo
      }
    }
  }
}
