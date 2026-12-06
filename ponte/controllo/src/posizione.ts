/**
 * Da dove ascoltano (scelta di cristian, 06/12/2026): paese, regione e città indicativa dall'indirizzo IP,
 * con il database gratuito "IP to City Lite" di DB-IP (licenza CC BY 4.0, va citato nel pannello). Il file
 * sta sul server e si aggiorna da solo una volta al mese: per sapere la posizione non si chiede niente a
 * nessuno. Gli indirizzi arrivano già accorciati (l'ultima parte è cancellata), la città resta indicativa.
 */
import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { readFile, rename, rm } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { Reader } from 'mmdb-lib'

export interface Place {
  /** Codice del paese (IT, DE...), "LAN" per la rete di casa, "" se non si sa. */
  country: string
  region: string
  city: string
}

export const UNKNOWN: Place = { country: '', region: '', city: '' }
const LAN: Place = { country: 'LAN', region: '', city: '' }

/** Indirizzi della rete di casa o speciali: non hanno una posizione. */
export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
  }
  if (v === 6) {
    const s = ip.toLowerCase()
    if (s.startsWith('::ffff:')) return isPrivateIp(s.slice(7))
    return s === '::1' || s === '::' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s)
  }
  return true
}

type Names = { names?: Record<string, string> }
/** Una voce del database: formato DB-IP/MaxMind (city.names...) oppure quello piatto (country_code, city). */
export function placeFromRecord(r: unknown): Place {
  if (!r || typeof r !== 'object') return UNKNOWN
  const x = r as {
    country?: { iso_code?: string }
    subdivisions?: Names[]
    city?: Names | string
    country_code?: string
    state1?: string
  }
  const name = (n?: Names): string => n?.names?.it ?? n?.names?.en ?? ''
  const country = x.country?.iso_code ?? x.country_code ?? ''
  const region = x.subdivisions?.length ? name(x.subdivisions[0]) : (x.state1 ?? '')
  const city = typeof x.city === 'string' ? x.city : name(x.city)
  return { country: country.toUpperCase(), region, city }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>
const FILE = 'dbip-city-lite.mmdb'
const MAX_AGE = 35 * 86_400_000

/** Indirizzo del file del mese (DB-IP lo pubblica all'inizio di ogni mese). */
export const dbipUrl = (d: Date): string =>
  `https://download.db-ip.com/free/dbip-city-lite-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.mmdb.gz`

export class Positions {
  private reader: Reader<Record<string, unknown>> | null = null
  private cache = new Map<string, Place>()
  private updating: Promise<void> | null = null
  private readonly dir: string
  private readonly fetchFn: Fetch
  private readonly log: (m: string) => void

  constructor(dir: string, fetchFn: Fetch = fetch, log: (m: string) => void = (m) => console.log(`[posizione] ${m}`)) {
    this.dir = dir
    this.fetchFn = fetchFn
    this.log = log
    mkdirSync(dir, { recursive: true })
  }

  get ready(): boolean {
    return this.reader !== null
  }

  /** Carica il file se c'è e lo scarica di nuovo se manca o ha più di un mese. */
  async start(): Promise<void> {
    const f = join(this.dir, FILE)
    if (existsSync(f)) await this.load(f)
    if (!existsSync(f) || Date.now() - statSync(f).mtimeMs > MAX_AGE) await this.update()
  }

  /** Scarica il file del mese (o del mese prima, se quello nuovo non è ancora uscito). */
  update(now = new Date()): Promise<void> {
    this.updating ??= (async () => {
      const f = join(this.dir, FILE)
      const tmp = `${f}.part`
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      for (const url of [dbipUrl(now), dbipUrl(prev)]) {
        try {
          const r = await this.fetchFn(url, { signal: AbortSignal.timeout(10 * 60_000) })
          if (!r.ok || !r.body) continue
          await pipeline(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream), createGunzip(), createWriteStream(tmp))
          await this.load(tmp)
          await rename(tmp, f)
          this.log(`database delle posizioni aggiornato (${url.split('/').pop()})`)
          return
        } catch (e) {
          await rm(tmp, { force: true })
          this.log(`download non riuscito (${url.split('/').pop()}): ${(e as Error).message}`)
        }
      }
    })().finally(() => (this.updating = null))
    return this.updating
  }

  private async load(f: string): Promise<void> {
    this.reader = new Reader(await readFile(f))
    this.cache.clear()
  }

  lookup(ip: string): Place {
    if (isPrivateIp(ip)) return LAN
    if (!this.reader) return UNKNOWN
    const hit = this.cache.get(ip)
    if (hit) return hit
    let p = UNKNOWN
    try {
      p = placeFromRecord(this.reader.get(ip))
    } catch {
      p = UNKNOWN
    }
    if (this.cache.size > 20_000) this.cache.clear()
    this.cache.set(ip, p)
    return p
  }
}

const countryNames = new Intl.DisplayNames(['it'], { type: 'region' })
/** Nome del paese in italiano ("Italia"), "Rete locale" o "Sconosciuto". */
export function countryName(code: string): string {
  if (code === 'LAN') return 'Rete locale'
  if (!code) return 'Sconosciuto'
  try {
    return countryNames.of(code) ?? code
  } catch {
    return code
  }
}
