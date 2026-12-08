/**
 * Puntate che non nascono dalle registrazioni del ponte:
 *
 * - caricate dal pannello (registrate fuori, per esempio col telefono o in un altro studio): MP3, WAV, M4A, FLAC,
 *   OGG… Gli MP3 restano come sono, gli altri formati diventano MP3 a 128 kbit/s con ffmpeg;
 * - importate da AzuraCast (passaggio dal vecchio server): tutti i programmi pubblici con copertina, descrizione e
 *   puntate, con gli stessi identificativi, così gli indirizzi delle API per l'app restano uguali. Si può
 *   rilanciare: programmi e puntate già presenti si saltano.
 */
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type { Episode, Programs } from './programmi.ts'
import { mp3Seconds, type Spawn } from './puntate.ts'
import { spawn as nodeSpawn } from 'node:child_process'

/** Le prime righe del file dicono se è già un MP3 (intestazione ID3 o inizio di un fotogramma MPEG). */
export function looksLikeMp3(head: Uint8Array): boolean {
  if (head.length >= 3 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return true
  return head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06) !== 0
}

async function readHead(file: string): Promise<Uint8Array> {
  const f = await open(file, 'r')
  try {
    const b = Buffer.alloc(16)
    const { bytesRead } = await f.read(b, 0, 16, 0)
    return b.subarray(0, bytesRead)
  } finally {
    await f.close()
  }
}

/**
 * Formati audio accettati in entrata. Niente elenchi di file (concat), playlist (HLS) o indirizzi di rete: un file
 * di testo di 2 KB poteva diventare una puntata lunghissima fatta con le registrazioni vicine (audit 08/12/2026).
 */
export const FORMATI_AUDIO = 'mp3,wav,flac,ogg,mov,aac,matroska,webm,aiff,w64,asf'
/** Puntata convertita al massimo così lunga (le puntate vere durano qualche ora). */
export const MAX_DURATA_S = 6 * 3600
/** e così grande (6 ore a 128 kbit/s sono circa 350 MB) */
export const MAX_BYTE_MP3 = 1024 * 1024 * 1024
/** Conversione ferma per forza dopo questo tempo. */
export const MAX_CONVERSIONE_MS = 30 * 60_000

export function toMp3Args(input: string, output: string): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-protocol_whitelist', 'file', '-format_whitelist', FORMATI_AUDIO,
    '-i', input, '-t', String(MAX_DURATA_S), '-fs', String(MAX_BYTE_MP3),
    '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', '-f', 'mp3', output
  ]
}

const defaultSpawn: Spawn = (cmd, args) => {
  const c = nodeSpawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  let done = false
  const cbs: ((code: number | null) => void)[] = []
  const end = (code: number | null): void => {
    if (done) return
    done = true
    for (const cb of cbs) cb(code)
  }
  c.on('exit', (code) => end(code))
  c.on('error', () => end(null))
  return { stdout: null, stderr: c.stderr, on: (_e, cb) => void cbs.push(cb), kill: (s) => void c.kill(s) }
}

/** Porta il file in MP3 (`dest`); il file di partenza si toglie. */
export async function prepareMp3(src: string, dest: string, opts: { ffmpeg?: string; spawn?: Spawn; timeoutMs?: number } = {}): Promise<void> {
  try {
    if (looksLikeMp3(await readHead(src))) return await rename(src, dest)
    const proc = (opts.spawn ?? defaultSpawn)(opts.ffmpeg ?? 'ffmpeg', toMp3Args(src, `${dest}.tmp`))
    let err = ''
    proc.stderr?.on('data', (d: Buffer) => (err = (err + String(d)).slice(-500)))
    let scaduto = false
    const timer = setTimeout(() => {
      scaduto = true
      proc.kill('SIGKILL')
    }, opts.timeoutMs ?? MAX_CONVERSIONE_MS)
    const code = await new Promise<number | null>((r) => proc.on('exit', r)).finally(() => clearTimeout(timer))
    if (scaduto) {
      await rm(`${dest}.tmp`, { force: true })
      throw new Error('la conversione del file è durata troppo')
    }
    if (code !== 0) {
      await rm(`${dest}.tmp`, { force: true })
      throw new Error(`il file non è un audio leggibile${err.trim() ? ` (${err.trim().split('\n').pop()})` : ''}`)
    }
    await rename(`${dest}.tmp`, dest)
  } finally {
    await rm(src, { force: true })
  }
}

/** Data "AAAA-MM-GG" (mezzogiorno, ora del server) in secondi; senza data, adesso. */
export function dayToSeconds(day: string, now = Date.now()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return Math.floor(now / 1000)
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : Math.floor(now / 1000)
}

/**
 * Puntata caricata dal pannello: il file ricevuto (`received`, qualsiasi formato audio) diventa la puntata
 * pubblicata del programma.
 */
export async function addUploadedEpisode(
  programs: Programs,
  received: string,
  meta: { programId: string; title: string; description: string; day: string },
  opts: { ffmpeg?: string; spawn?: Spawn; seconds?: (file: string) => Promise<number> } = {}
): Promise<Episode> {
  if (!programs.get(meta.programId)) {
    await rm(received, { force: true })
    throw new Error('programma non trovato')
  }
  const id = randomUUID()
  const file = programs.episodeFile(id)
  await prepareMp3(received, file, opts)
  const length = await (opts.seconds ?? mp3Seconds)(file)
  if (!(length >= 10)) {
    await rm(file, { force: true })
    throw new Error('la puntata deve durare almeno 10 secondi')
  }
  return programs.addReadyEpisode({ id, programId: meta.programId, title: meta.title, description: meta.description, publishAt: dayToSeconds(meta.day), length })
}

// ---------- importazione da AzuraCast ----------

export interface ImportState {
  running: boolean
  /** Cosa sta facendo, in parole semplici. */
  progress: string
  programs: number
  episodes: number
  skipped: number
  errors: string[]
  finishedAt: number | null
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>

interface AzPodcast {
  id: string
  title?: string
  description?: string
  author?: string
  art?: string
  links?: { episodes?: string; art?: string }
}
interface AzEpisode {
  id: string
  title?: string
  description?: string
  publish_at?: number | null
  created_at?: number
  has_media?: boolean
  media?: { length?: number; original_name?: string } | null
  links?: { download?: string }
}

/** Indirizzo scritto dalla persona: si aggiunge https:// se manca e si toglie la barra finale. */
export function normalizeBase(s: string): string {
  let b = s.trim().replace(/\/+$/, '')
  if (!/[a-z0-9]/i.test(b.replace(/^https?:/i, ''))) throw new Error('scrivi l\'indirizzo di AzuraCast')
  if (b && !/^https?:\/\//i.test(b)) b = `https://${b}`
  try {
    const u = new URL(b)
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    throw new Error('indirizzo di AzuraCast non valido')
  }
}

const safeId = (s: unknown): string => String(s ?? '').replace(/[^\w-]/g, '').slice(0, 80)

async function getJson(fetchFn: Fetch, url: string): Promise<unknown> {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`${url} ha risposto ${r.status}`)
  return r.json()
}

/** Elenco delle puntate: AzuraCast a volte lo dà diviso in pagine ({rows, total_pages}). */
async function listEpisodes(fetchFn: Fetch, url: string): Promise<AzEpisode[]> {
  const out: AzEpisode[] = []
  for (let page = 1; page <= 100; page++) {
    const sep = url.includes('?') ? '&' : '?'
    const data = (await getJson(fetchFn, `${url}${sep}per_page=100&page=${page}`)) as unknown
    if (Array.isArray(data)) return data as AzEpisode[]
    const d = data as { rows?: AzEpisode[]; total_pages?: number; page?: number }
    out.push(...(d.rows ?? []))
    if (!d.rows?.length || !d.total_pages || page >= d.total_pages) break
  }
  return out
}

async function download(fetchFn: Fetch, url: string, file: string): Promise<void> {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(30 * 60_000) })
  if (!r.ok || !r.body) throw new Error(`scaricamento non riuscito (${r.status})`)
  try {
    await pipeline(Readable.fromWeb(r.body as unknown as WebReadableStream), createWriteStream(file))
  } catch (e) {
    await rm(file, { force: true })
    throw e
  }
}

/**
 * Importa da AzuraCast (indirizzo del vecchio server, stazione col nome breve o col numero) tutti i programmi
 * pubblici e le loro puntate. `onState` riceve l'avanzamento.
 */
export async function importFromAzuracast(
  programs: Programs,
  address: string,
  opts: { station?: string; fetch?: Fetch; ffmpeg?: string; spawn?: Spawn; seconds?: (file: string) => Promise<number>; onState?: (s: ImportState) => void; noSpace?: () => string | null } = {}
): Promise<ImportState> {
  const fetchFn: Fetch = opts.fetch ?? ((u, i) => fetch(u, i))
  const st: ImportState = { running: true, progress: 'lettura dei programmi su AzuraCast…', programs: 0, episodes: 0, skipped: 0, errors: [], finishedAt: null }
  const emit = (): void => opts.onState?.({ ...st, errors: [...st.errors] })
  emit()
  try {
    const base = normalizeBase(address)
    const station = encodeURIComponent(opts.station || '1')
    const root = `${base}/api/station/${station}/public`
    const list = (await getJson(fetchFn, `${root}/podcasts`)) as AzPodcast[]
    if (!Array.isArray(list)) throw new Error('AzuraCast non ha dato l\'elenco dei programmi')
    for (const pod of list) {
      const id = safeId(pod.id)
      if (!id || !pod.title) continue
      const isNew = !programs.get(id)
      const p = programs.importProgram({ id, title: pod.title, description: pod.description ?? '', author: pod.author ?? '' })
      if (isNew) {
        st.programs++
        const art = pod.art || pod.links?.art
        if (art) {
          try {
            const r = await fetchFn(art, { signal: AbortSignal.timeout(60_000) })
            if (r.ok) programs.setArt(p.id, new Uint8Array(await r.arrayBuffer()))
          } catch {
            // copertina in un formato diverso da PNG/JPG o non raggiungibile: si può caricare dopo dal pannello
          }
        }
      }
      let eps: AzEpisode[]
      try {
        eps = await listEpisodes(fetchFn, pod.links?.episodes || `${root}/podcast/${encodeURIComponent(pod.id)}/episodes`)
      } catch (e) {
        st.errors.push(`${p.title}: puntate non lette (${e instanceof Error ? e.message : String(e)})`)
        continue
      }
      for (const [n, ep] of eps.entries()) {
        const eid = safeId(ep.id)
        if (!eid || ep.has_media === false) continue
        if (programs.episode(eid)) {
          st.skipped++
          continue
        }
        const full = opts.noSpace?.()
        if (full) throw new Error(full)
        st.progress = `${p.title}: puntata ${n + 1} di ${eps.length} (${ep.title ?? ''})`
        emit()
        const url = ep.links?.download || `${root}/podcast/${encodeURIComponent(pod.id)}/episode/${encodeURIComponent(ep.id)}/download`
        const tmp = `${programs.episodeFile(eid)}.scaricata`
        try {
          await download(fetchFn, url, tmp)
          await prepareMp3(tmp, programs.episodeFile(eid), opts)
          const length = (await (opts.seconds ?? mp3Seconds)(programs.episodeFile(eid))) || Math.round(ep.media?.length ?? 0)
          programs.addReadyEpisode({
            id: eid,
            programId: p.id,
            title: ep.title ?? '',
            description: ep.description ?? '',
            publishAt: ep.publish_at || ep.created_at || 0,
            length
          })
          st.episodes++
        } catch (e) {
          await rm(programs.episodeFile(eid), { force: true })
          st.errors.push(`${p.title} – ${ep.title ?? eid}: ${e instanceof Error ? e.message : String(e)}`)
        }
        emit()
      }
    }
    st.progress = 'finito'
  } catch (e) {
    st.errors.push(e instanceof Error ? e.message : String(e))
    st.progress = 'interrotta'
  }
  st.running = false
  st.finishedAt = Date.now()
  emit()
  return st
}
