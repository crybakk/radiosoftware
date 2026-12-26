/**
 * Dettagli sugli ascoltatori (scelta di cristian, 06/12/2026: "base + nuovi e abituali"): da dove
 * ascoltano, con cosa, quanto restano, da quale flusso, quanti sono nuovi e quanti tornano.
 *
 * Privacy: l'indirizzo IP non si salva mai. Arriva già accorciato (ultima parte cancellata: per gli MP3
 * lo fa Caddy prima di scriverlo, per l'HLS lo fa il controllo), si usa solo per la posizione e per un
 * codice anonimo (impronta con un sale segreto che non esce dal server) che serve a riconoscere chi torna.
 * Tutto si cancella dopo un anno, come le altre statistiche.
 *
 * Un ascolto ("sessione") si scrive quando finisce: per gli MP3 Caddy scrive una riga quando l'ascoltatore
 * si scollega; per l'HLS la sessione finisce quando il lettore smette di chiedere la playlist.
 */
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { botName, isBot } from './bot.ts'
import { countryName, type Place } from './posizione.ts'

/** Flusso della diretta (hls, mp3, 8000) oppure una puntata ascoltata on demand. */
export type Stream = 'hls' | 'mp3' | '8000' | 'puntata'

export interface Session {
  /** Inizio (ms). */
  s: number
  /** Durata in secondi. */
  d: number
  f: Stream
  /** Codice anonimo dell'ascoltatore. */
  k: string
  /** 1 = la prima volta che si sente (nell'ultimo anno). */
  n: 0 | 1
  /** Paese (IT, LAN, "" se non si sa), regione, città. */
  p: string
  r: string
  c: string
  /** App o programma, dispositivo. */
  a: string
  v: string
  /** 1 = bot (programma automatico): escluso dai dettagli, contato a parte. */
  b?: 1
  /** Solo puntate: id della puntata e del programma, titoli (restano anche se la puntata si cancella). */
  e?: string
  g?: string
  et?: string
  gt?: string
  /** Solo puntate: secondi sentiti davvero (li misura la pagina delle puntate; mancano con gli altri lettori). */
  m?: number
  /** Solo puntate: durata della puntata in secondi, quando l'ascolto è misurato. */
  l?: number
}

/** Puntata ascoltata on demand. */
export interface EpisodeRef {
  episodeId: string
  programId: string
  title: string
  programTitle: string
  /** Durata in secondi. */
  length: number
}

const KEEP_DAYS = 366
/** Gli ascolti più corti sono quasi sempre prove dei lettori (TuneIn, Alexa controllano se il flusso c'è). */
export const MIN_SECONDS = 10
/**
 * Limiti contro chi inventa ascolti a raffica cambiando il nome del lettore (audit del 07/12/2026): ascolti aperti
 * insieme dalla stessa rete (indirizzo accorciato), ascolti scritti in un giorno dalla stessa rete, codici anonimi
 * ricordati. Valori larghi: una radio con 1000 ascoltatori non li raggiunge.
 */
export const MAX_APERTI_PER_RETE = 50
export const MAX_ASCOLTI_GIORNO_PER_RETE = 1000
export const MAX_VISITATORI = 300_000

const dayKey = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---------- indirizzo accorciato ----------

/** IPv4 senza l'ultimo numero (x.y.z.0), IPv6 tenendo i primi 48 bit: come fa Caddy (ip_mask 24 48). */
export function maskIp(ip: string): string {
  let s = ip.trim()
  if (s.toLowerCase().startsWith('::ffff:') && isIP(s.slice(7)) === 4) s = s.slice(7)
  if (isIP(s) === 4) return s.replace(/\.\d+$/, '.0')
  if (isIP(s) === 6) {
    // espande "::" e tiene i primi tre gruppi
    const [head, tail = ''] = s.toLowerCase().split('::')
    const h = head ? head.split(':') : []
    const t = s.includes('::') ? (tail ? tail.split(':') : []) : []
    const full = s.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h
    return `${full.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::`
  }
  return ''
}

// ---------- con cosa ascoltano ----------

export interface Agent {
  app: string
  device: string
}

const DEVICE_SPEAKER = 'Altoparlante smart'
const DEVICE_TV = 'TV o box TV'

/** App e dispositivo dal "nome del lettore" (User-Agent). Sul flusso HLS i browser sono il player della radio. */
export function classifyAgent(ua: string, stream: Stream): Agent {
  const u = ua || ''
  const device = (): string => {
    if (/iPad|Tablet/i.test(u) || (/Android/i.test(u) && !/Mobile/i.test(u) && /Mozilla/.test(u))) return 'Tablet'
    if (/iPhone|iPod|Mobile|Android|CFNetwork|Darwin.*(iPhone|iOS)/i.test(u)) return 'Telefono'
    if (/Windows|Macintosh|Mac OS X|X11|Linux x86_64|CrOS/i.test(u)) return 'Computer'
    return 'Altro'
  }
  const rules: [RegExp, string, string?][] = [
    [/TuneIn/i, 'TuneIn'],
    [/radio\.?garden/i, 'Radio Garden'],
    [/radioline/i, 'Radioline'],
    [/myTuner/i, 'myTuner'],
    [/Radio\.?de|radio\.net|RadioNet/i, 'radio.net'],
    [/Alexa|AmazonEcho|Amazon-Echo|Echo\b|aiohttp.*Alexa/i, 'Alexa', DEVICE_SPEAKER],
    [/Sonos/i, 'Sonos', DEVICE_SPEAKER],
    [/CrKey|GoogleCast|Google-?Home|Google Nest|Chromecast/i, 'Google/Chromecast', DEVICE_SPEAKER],
    [/Kodi|XBMC/i, 'Kodi', DEVICE_TV],
    [/Roku|SmartTV|SMART-TV|Tizen|Web0S|webOS|BRAVIA|AppleTV|tvOS/i, 'TV', DEVICE_TV],
    [/VLC|LibVLC/i, 'VLC'],
    [/Winamp|NSPlayer|Windows-Media-Player|WMPlayer/i, 'Winamp/Windows Media'],
    [/foobar2000|AIMP|MusicBee|Clementine|Strawberry|Rhythmbox|Audacious/i, 'Lettore sul computer', 'Computer'],
    [/iTunes|Music\/\d/i, 'Apple Musica'],
    [/Lavf|ffmpeg|libmpv|mpv|GStreamer|curl|Wget|python/i, 'Altro programma']
  ]
  for (const [re, app, dev] of rules) if (re.test(u)) return { app, device: dev ?? device() }
  const browser = /Mozilla|AppleCoreMedia|stagefright|ExoPlayer|Dalvik/i.test(u)
  if ((stream === 'hls' || stream === 'puntata') && browser) return { app: 'Sito o app della radio', device: device() }
  if (/Edg\//.test(u)) return { app: 'Browser (Edge)', device: device() }
  if (/Firefox\//.test(u)) return { app: 'Browser (Firefox)', device: device() }
  if (/Chrome\//.test(u)) return { app: 'Browser (Chrome)', device: device() }
  if (/Safari\//.test(u) || /AppleCoreMedia/.test(u)) return { app: 'Browser (Safari)', device: device() }
  if (/ExoPlayer|stagefright|Dalvik/i.test(u)) return { app: 'App per Android', device: device() }
  if (!u.trim()) return { app: 'Sconosciuto', device: 'Altro' }
  // altre app: il primo nome del lettore ("RadioXY/2.1 ..." → "RadioXY"), senza numeri di versione
  const name = /^([A-Za-z][A-Za-z0-9 ._-]{1,29})/.exec(u)?.[1].replace(/[ ._-]+$/, '')
  return { app: name || 'Sconosciuto', device: device() }
}

// ---------- codice anonimo e "chi torna" ----------

/** Codici anonimi già visti, con l'ultimo giorno: dicono se un ascoltatore è nuovo o torna. */
export class Visitors {
  private readonly file: string
  private readonly salt: string
  private seen = new Map<string, number>()
  private dirty = false

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    const saltFile = join(dir, 'sale')
    if (!existsSync(saltFile)) writeFileSync(saltFile, randomBytes(32).toString('hex'), { mode: 0o600 })
    this.salt = readFileSync(saltFile, 'utf8').trim()
    this.file = join(dir, 'visitatori.json')
    try {
      this.seen = new Map(Object.entries(JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number>))
    } catch {
      this.seen = new Map()
    }
  }

  /** Codice anonimo da indirizzo accorciato e nome del lettore. */
  key(maskedIp: string, ua: string): string {
    return createHash('sha256').update(`${this.salt}\n${maskedIp}\n${ua}`).digest('hex').slice(0, 12)
  }

  /** Segna il codice come visto; true se è la prima volta (nell'ultimo anno). */
  visit(k: string, t: number): boolean {
    const last = this.seen.get(k)
    // elenco pieno (qualcuno inventa lettori a raffica): i codici nuovi contano come nuovi ma non si salvano
    if (last === undefined && this.seen.size >= MAX_VISITATORI) return true
    this.seen.set(k, Math.max(last ?? 0, t))
    this.dirty = true
    return last === undefined || t - last > KEEP_DAYS * 86_400_000
  }

  save(): void {
    if (!this.dirty) return
    // prima un file provvisorio: se manca la corrente a metà, tutti gli ascoltatori sembrerebbero nuovi
    writeFileSync(`${this.file}.tmp`, JSON.stringify(Object.fromEntries(this.seen)))
    renameSync(`${this.file}.tmp`, this.file)
    this.dirty = false
  }

  prune(now = Date.now()): void {
    for (const [k, t] of this.seen) if (now - t > KEEP_DAYS * 86_400_000) this.seen.delete(k)
    this.dirty = true
    this.save()
  }
}

// ---------- archivio degli ascolti ----------

/** Un file per giorno (giorno d'inizio dell'ascolto), una riga per ascolto. */
export class SessionLog {
  private readonly dir: string

  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
  }

  add(s: Session): void {
    appendFileSync(join(this.dir, `${dayKey(s.s)}.jsonl`), `${JSON.stringify(s)}\n`)
  }

  /** Ascolti iniziati in [from, to). */
  read(from: number, to: number): Session[] {
    const out: Session[] = []
    for (let d = new Date(new Date(from).setHours(0, 0, 0, 0)); d.getTime() < to; d.setDate(d.getDate() + 1)) {
      const f = join(this.dir, `${dayKey(d.getTime())}.jsonl`)
      if (!existsSync(f)) continue
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!line) continue
        try {
          const s = JSON.parse(line) as Session
          if (s.s >= from && s.s < to) out.push(s)
        } catch {
          // riga rovinata: si salta
        }
      }
    }
    return out
  }

  /** Primo giorno con dati (per dire "dati raccolti dal ..."). */
  firstDay(): string | null {
    const days = readdirSync(this.dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort()
    return days[0]?.slice(0, 10) ?? null
  }

  prune(now = Date.now()): void {
    const limit = dayKey(now - KEEP_DAYS * 86_400_000)
    for (const f of readdirSync(this.dir)) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < limit) rmSync(join(this.dir, f), { force: true })
    }
  }
}

/** Raccoglie gli ascolti finiti: codice anonimo, nuovo/abituale, posizione, app e dispositivo. */
export class SessionRecorder {
  readonly log: SessionLog
  readonly visitors: Visitors
  private readonly locate: (ip: string) => Place
  /** ascolti scritti oggi per ogni rete (si azzera a ogni giorno nuovo) */
  private oggi = { giorno: '', n: new Map<string, number>() }

  constructor(dir: string, locate: (ip: string) => Place) {
    this.log = new SessionLog(join(dir, 'sessioni'))
    this.visitors = new Visitors(dir)
    this.locate = locate
  }

  /** true se la rete può scrivere ancora un ascolto oggi (e lo conta). */
  private dentroIlGiorno(ipm: string, t: number): boolean {
    const g = dayKey(t)
    if (this.oggi.giorno !== g) this.oggi = { giorno: g, n: new Map() }
    const n = this.oggi.n.get(ipm) ?? 0
    if (n >= MAX_ASCOLTI_GIORNO_PER_RETE) return false
    this.oggi.n.set(ipm, n + 1)
    return true
  }

  record(x: { ip: string; ua: string; start: number; seconds: number; stream: Stream; episode?: EpisodeRef; heard?: number | null }): Session | null {
    // una puntata conta anche se il lettore l'ha scaricata in pochi secondi (la richiesta è una sola)
    if (!(x.seconds >= MIN_SECONDS) && !x.episode) return null
    if (!this.dentroIlGiorno(maskIp(x.ip), x.start)) return null
    const ep = x.episode ? { e: x.episode.episodeId, g: x.episode.programId, et: x.episode.title, gt: x.episode.programTitle } : {}
    const misura = x.episode && x.heard ? { m: Math.round(x.heard), l: Math.round(x.episode.length) } : {}
    const ip = maskIp(x.ip)
    // i bot si contano a parte e non entrano tra gli ascoltatori (né tra i nuovi/abituali)
    if (isBot(x.ua)) {
      const s: Session = { s: Math.round(x.start), d: Math.round(x.seconds), f: x.stream, k: '', n: 0, p: '', r: '', c: '', a: botName(x.ua), v: '', b: 1, ...ep }
      this.log.add(s)
      return s
    }
    const k = this.visitors.key(ip, x.ua)
    const place = this.locate(ip)
    const agent = classifyAgent(x.ua, x.stream)
    const s: Session = {
      s: Math.round(x.start),
      d: Math.round(x.seconds),
      f: x.stream,
      k,
      n: this.visitors.visit(k, x.start + x.seconds * 1000) ? 1 : 0,
      p: place.country,
      r: place.region,
      c: place.city,
      a: agent.app,
      v: agent.device,
      ...ep,
      ...misura
    }
    this.log.add(s)
    return s
  }
}

// ---------- ascolti HLS ----------

/** Ascolti aperti per rete (indirizzo accorciato): oltre il massimo i nuovi di quella rete non si aprono. */
function contaRete(perRete: Map<string, number>, ipm: string): boolean {
  const n = perRete.get(ipm) ?? 0
  if (n >= MAX_APERTI_PER_RETE) return false
  perRete.set(ipm, n + 1)
  return true
}
function toglieRete(perRete: Map<string, number>, ipm: string): void {
  const n = (perRete.get(ipm) ?? 1) - 1
  if (n > 0) perRete.set(ipm, n)
  else perRete.delete(ipm)
}

/** Un ascolto HLS dura finché il lettore chiede la playlist (ogni ~6 s); dopo 30 s di silenzio è finito. */
/** Qualità HLS dal nome della playlist (aac_48k.m3u8 → 48; i vecchi nomi aac_lofi/midfi/hifi → 64/128/192). */
export function hlsQuality(playlist: string): number | null {
  const k = /aac_(\d+)k/.exec(playlist)
  if (k) return Number(k[1])
  return /lofi/.test(playlist) ? 64 : /midfi/.test(playlist) ? 128 : /hifi/.test(playlist) ? 192 : null
}

export class HlsSessions {
  private open = new Map<string, { ip: string; ua: string; start: number; last: number; q: number | null }>()
  private readonly perRete = new Map<string, number>()
  private readonly idleMs: number

  constructor(idleMs = 30_000) {
    this.idleMs = idleMs
  }

  hit(ip: string, ua: string, now = Date.now(), quality: number | null = null): void {
    const ipm = maskIp(ip)
    const id = `${ipm}\n${ua}`
    const o = this.open.get(id)
    if (o) {
      o.last = now
      if (quality) o.q = quality
    } else if (this.open.size < 20_000 && contaRete(this.perRete, ipm)) this.open.set(id, { ip: ipm, ua, start: now, last: now, q: quality })
  }

  /** Ascolti HLS in corso, con la qualità che il lettore sta usando. */
  current(now = Date.now()): { ip: string; ua: string; start: number; q: number | null }[] {
    return [...this.open.values()].filter((o) => now - o.last <= this.idleMs)
  }

  /** Ascolti finiti (da registrare); con all = true chiude anche quelli in corso (spegnimento). */
  finished(now = Date.now(), all = false): { ip: string; ua: string; start: number; seconds: number; stream: Stream }[] {
    const out = []
    for (const [id, o] of this.open) {
      if (!all && now - o.last <= this.idleMs) continue
      this.open.delete(id)
      toglieRete(this.perRete, o.ip)
      // l'ultima playlist copre ancora un pezzo da 6 secondi
      out.push({ ip: o.ip, ua: o.ua, start: o.start, seconds: (o.last - o.start) / 1000 + 6, stream: 'hls' as const })
    }
    return out
  }
}

// ---------- ascolti delle puntate (on demand) ----------

/** Codice che la pagina delle puntate inventa per ogni ascolto (non dice chi ascolta). */
const CODICE_ASCOLTO = /^[A-Za-z0-9]{8,40}$/
/** Codici ricordati per ogni ascolto (chi ricarica la pagina ne usa uno nuovo). */
const MAX_CODICI = 20

interface OpenEpisode {
  ip: string
  ua: string
  start: number
  last: number
  episode: EpisodeRef
  /** Secondi sentiti per ogni codice, misurati dalla pagina delle puntate. */
  heard: Map<string, number>
}

/**
 * Il lettore chiede l'audio di una puntata a pezzi (richieste "Range") mentre si ascolta o ci si sposta.
 * Un ascolto va dalla prima all'ultima richiesta; finisce dopo 10 minuti senza richieste.
 *
 * Tempo di ascolto (richiesta di cristian, 26/12/2026): i lettori scaricano in anticipo, quindi dalle richieste non
 * si ricava. Lo misura la pagina delle puntate, che dice ogni mezzo minuto quanti secondi di puntata ha suonato
 * (POST /api/player/puntata). Il codice messo nell'indirizzo dell'audio lega le misure all'ascolto anche se il
 * lettore audio si presenta con un altro nome (iPhone) o il telefono cambia rete. Con gli altri lettori il tempo
 * resta sconosciuto e non entra nella media.
 */
export class EpisodeSessions {
  private open = new Map<string, OpenEpisode>()
  private readonly codici = new Map<string, string>()
  private readonly perRete = new Map<string, number>()
  private readonly idleMs: number

  constructor(idleMs = 10 * 60_000) {
    this.idleMs = idleMs
  }

  hit(ip: string, ua: string, episode: EpisodeRef, now = Date.now(), codice = ''): void {
    const ipm = maskIp(ip)
    const valido = CODICE_ASCOLTO.test(codice)
    // stesso ascolto da un'altra rete (dal Wi-Fi al 4G): continua quello di prima
    const noto = valido ? this.codici.get(codice) : undefined
    const id = noto && this.open.get(noto)?.episode.episodeId === episode.episodeId ? noto : `${ipm}\n${ua}\n${episode.episodeId}`
    let o = this.open.get(id)
    if (o) o.last = now
    else if (this.open.size < 20_000 && contaRete(this.perRete, ipm)) {
      o = { ip: ipm, ua, start: now, last: now, episode, heard: new Map() }
      this.open.set(id, o)
    }
    if (o && valido && !this.codici.has(codice) && o.heard.size < MAX_CODICI) {
      o.heard.set(codice, 0)
      this.codici.set(codice, id)
    }
  }

  /** Secondi di puntata suonati finora dalla pagina; false se l'ascolto non è (più) aperto o la misura non vale. */
  listened(codice: string, seconds: number, now = Date.now()): boolean {
    const o = this.open.get(this.codici.get(codice) ?? '')
    if (!o || !Number.isFinite(seconds) || seconds <= 0) return false
    o.heard.set(codice, Math.max(o.heard.get(codice) ?? 0, seconds))
    o.last = now
    return true
  }

  /** Ascolti in corso (per l'elenco "chi sta ascoltando adesso"). */
  current(now = Date.now()): { ip: string; ua: string; start: number; episode: EpisodeRef }[] {
    return [...this.open.values()].filter((o) => now - o.last <= this.idleMs)
  }

  finished(now = Date.now(), all = false): { ip: string; ua: string; start: number; seconds: number; stream: Stream; episode: EpisodeRef; heard: number | null }[] {
    const out = []
    for (const [id, o] of this.open) {
      const sentiti = [...o.heard.values()].reduce((a, b) => a + b, 0)
      // chi mette in pausa la pagina riprende senza nuove richieste: si aspetta di più prima di chiudere
      if (!all && now - o.last <= this.idleMs * (sentiti ? 3 : 1)) continue
      this.open.delete(id)
      for (const c of o.heard.keys()) this.codici.delete(c)
      toglieRete(this.perRete, o.ip)
      const seconds = (o.last - o.start) / 1000
      // mai più della puntata intera né del tempo passato: una misura inventata non gonfia la media
      const heard = sentiti ? Math.min(sentiti, seconds, o.episode.length) : null
      out.push({ ip: o.ip, ua: o.ua, start: o.start, seconds, stream: 'puntata' as const, episode: o.episode, heard })
    }
    return out
  }
}

// ---------- chi sta ascoltando adesso ----------

export interface LiveRow {
  /** "Diretta" oppure "Puntata: titolo". */
  what: string
  program: string
  /** Città o paese (vuoto se non si sa: gli MP3 si localizzano solo a fine ascolto). */
  place: string
  app: string
  device: string
  stream: string
  /** Inizio dell'ascolto (ms). */
  since: number
}

/** Elenco degli ascoltatori collegati adesso, senza bot, dal più recente. */
export function liveRows(x: {
  hls: { ip: string; ua: string; start: number; q?: number | null }[]
  mp3: { ua: string; seconds: number }[]
  episodes: { ip: string; ua: string; start: number; episode: EpisodeRef }[]
  locate: (ip: string) => Place
  now?: number
}): LiveRow[] {
  const now = x.now ?? Date.now()
  const where = (ip: string): string => {
    const p = x.locate(ip)
    return p.country ? cityName({ p: p.country, r: p.region, c: p.city }) : 'Sconosciuto'
  }
  const rows: LiveRow[] = []
  for (const h of x.hls) {
    if (isBot(h.ua)) continue
    const a = classifyAgent(h.ua, 'hls')
    rows.push({ what: 'Diretta', program: '', place: where(h.ip), app: a.app, device: a.device, stream: h.q ? `${STREAM_NAMES.hls} (${h.q} kbit/s)` : STREAM_NAMES.hls, since: h.start })
  }
  for (const m of x.mp3) {
    if (isBot(m.ua)) continue
    const a = classifyAgent(m.ua, 'mp3')
    rows.push({ what: 'Diretta', program: '', place: '', app: a.app, device: a.device, stream: STREAM_NAMES.mp3, since: now - m.seconds * 1000 })
  }
  for (const e of x.episodes) {
    if (isBot(e.ua)) continue
    const a = classifyAgent(e.ua, 'puntata')
    rows.push({ what: `Puntata: ${e.episode.title}`, program: e.episode.programTitle, place: where(e.ip), app: a.app, device: a.device, stream: STREAM_NAMES.puntata, since: e.start })
  }
  return rows.sort((a, b) => b.since - a.since).slice(0, 300)
}

/** Quanti ascoltano adesso su ogni flusso (dall'elenco, più l'Icecast secondario che si conta e basta). */
export function liveByStream(rows: LiveRow[], secondary: number | null): Row[] {
  const m = new Map<string, number>()
  for (const r of rows) m.set(r.stream, (m.get(r.stream) ?? 0) + 1)
  const out = [...m].map(([name, n]) => ({ name, n }))
  if (secondary !== null) out.push({ name: 'Icecast secondario', n: secondary })
  return out.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'it'))
}

/** Ascoltatori MP3 collegati adesso dall'elenco di Icecast (/admin/listclients): nome del lettore e secondi. */
export function listClients(xml: string): { ua: string; seconds: number }[] {
  return [...xml.matchAll(/<listener\b[^>]*>[\s\S]*?<\/listener>/g)].map((m) => {
    const ua = (/<UserAgent>([\s\S]*?)<\/UserAgent>/.exec(m[0])?.[1] ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    return { ua, seconds: Number(/<Connected>(\d+)<\/Connected>/.exec(m[0])?.[1] ?? 0) }
  })
}

// ---------- ascolti MP3 dal registro di Caddy ----------

interface CaddyEntry {
  ts?: number
  duration?: number
  status?: number
  request?: { remote_ip?: string; client_ip?: string; method?: string; headers?: Record<string, string[]> }
}

/** Una riga del registro di Caddy → ascolto (null se non è un ascolto vero). */
export function sessionFromCaddy(line: string, stream: Stream): { ip: string; ua: string; start: number; seconds: number; stream: Stream } | null {
  let e: CaddyEntry
  try {
    e = JSON.parse(line) as CaddyEntry
  } catch {
    return null
  }
  if (e.status !== 200 || e.request?.method !== 'GET' || typeof e.ts !== 'number' || typeof e.duration !== 'number') return null
  const ua = e.request.headers?.['User-Agent']?.[0] ?? ''
  return { ip: e.request.client_ip || e.request.remote_ip || '', ua, start: (e.ts - e.duration) * 1000, seconds: e.duration, stream }
}

/**
 * Legge le righe nuove dei registri di Caddy (https.log, porta8000.log). Ricorda fin dove è arrivato,
 * così dopo un riavvio non conta due volte; se Caddy ha rinnovato il file ricomincia dall'inizio.
 */
export class CaddyTail {
  private readonly dir: string
  private readonly stateFile: string
  private state: Record<string, { ino: number; pos: number }> = {}

  constructor(dir: string, stateFile: string) {
    this.dir = dir
    this.stateFile = stateFile
    try {
      this.state = JSON.parse(readFileSync(stateFile, 'utf8')) as typeof this.state
    } catch {
      this.state = {}
    }
  }

  read(): { line: string; stream: Stream }[] {
    const out: { line: string; stream: Stream }[] = []
    for (const [file, stream] of [['https.log', 'mp3'], ['porta8000.log', '8000']] as const) {
      const path = join(this.dir, file)
      if (!existsSync(path)) continue
      const st = statSync(path)
      let { ino, pos } = this.state[file] ?? { ino: st.ino, pos: 0 }
      if (ino !== st.ino || st.size < pos) pos = 0
      if (st.size === pos) {
        this.state[file] = { ino: st.ino, pos }
        continue
      }
      // al massimo 8 MB alla volta
      const len = Math.min(st.size - pos, 8 * 1024 * 1024)
      const buf = Buffer.alloc(len)
      const fd = openSync(path, 'r')
      try {
        readSync(fd, buf, 0, len, pos)
      } finally {
        closeSync(fd)
      }
      const text = buf.toString('utf8')
      const end = text.lastIndexOf('\n')
      if (end < 0) continue
      for (const line of text.slice(0, end).split('\n')) if (line) out.push({ line, stream })
      pos += Buffer.byteLength(text.slice(0, end + 1))
      ino = st.ino
      this.state[file] = { ino, pos }
    }
    try {
      writeFileSync(this.stateFile, JSON.stringify(this.state))
    } catch {
      // si riprova al giro dopo
    }
    return out
  }
}

// ---------- calcoli ----------

export interface Row {
  name: string
  /** Ascoltatori diversi. */
  n: number
}

/** Ascolto medio di una puntata o di un programma, solo dagli ascolti misurati (null = nessuno). */
export interface AvgListen {
  avgMinutes: number | null
  /** Parte della puntata sentita in media, in percentuale. */
  avgPercent: number | null
  /** Già scritto per le tabelle: "23 min (45%)", "–" se non si sa. */
  avgText: string
}

export interface Details {
  /** Ascoltatori diversi nel periodo. */
  listeners: number
  newListeners: number
  returning: number
  sessions: number
  /** Durata media di un ascolto, in minuti. */
  avgMinutes: number
  durations: Row[]
  countries: Row[]
  cities: Row[]
  apps: Row[]
  devices: Row[]
  streams: Row[]
  /** Puntate ascoltate on demand nel periodo (ascoltatori diversi e ascolti), e per programma. */
  episodes: ({ id: string; title: string; program: string; listeners: number; plays: number } & AvgListen)[]
  episodePrograms: ({ id: string; title: string; listeners: number; plays: number } & AvgListen)[]
  episodeListeners: number
  /** Collegamenti di bot tolti dalle statistiche, e quali. */
  bots: number
  botNames: Row[]
  /** Primo giorno con dettagli raccolti (AAAA-MM-GG). */
  since: string | null
}

export const STREAM_NAMES: Record<Stream, string> = {
  hls: 'Player del sito o dell\'app',
  mp3: 'Indirizzo MP3',
  '8000': 'Indirizzo vecchio :8000 (TuneIn, radio internet)',
  puntata: 'Puntata on demand'
}

const DURATIONS: [number, string][] = [
  [5 * 60, 'meno di 5 minuti'],
  [30 * 60, 'da 5 a 30 minuti'],
  [2 * 3600, 'da 30 minuti a 2 ore'],
  [Infinity, 'più di 2 ore']
]

/** Riattacchi entro un minuto (rete del telefono che cade) contano come un solo ascolto. */
export function mergeSessions(list: Session[]): Session[] {
  const sorted = [...list].sort((a, b) => (a.k === b.k ? a.s - b.s : a.k < b.k ? -1 : 1))
  const out: Session[] = []
  for (const s of sorted) {
    const prev = out.at(-1)
    if (prev && prev.k === s.k && prev.f === s.f && s.s <= prev.s + prev.d * 1000 + 60_000) {
      prev.d = Math.max(prev.d, Math.round((s.s - prev.s) / 1000 + s.d))
      prev.n = (prev.n || s.n) as 0 | 1
    } else out.push({ ...s })
  }
  return out
}

function rank(list: Session[], name: (s: Session) => string, limit = 0): Row[] {
  const m = new Map<string, Set<string>>()
  for (const s of list) {
    const k = name(s)
    const set = m.get(k) ?? new Set<string>()
    set.add(s.k)
    m.set(k, set)
  }
  const rows = [...m].map(([n, set]) => ({ name: n, n: set.size })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'it'))
  if (!limit || rows.length <= limit) return rows
  const rest = rows.slice(limit).reduce((n, r) => n + r.n, 0)
  return [...rows.slice(0, limit), { name: 'Altri', n: rest }]
}

/** Città: "Padova (Veneto)" in Italia, "Monaco di Baviera, Germania" all'estero. */
export function cityName(s: Pick<Session, 'p' | 'r' | 'c'>): string {
  if (!s.p || s.p === 'LAN') return countryName(s.p)
  if (!s.c) return s.p === 'IT' && s.r ? `${s.r} (città sconosciuta)` : `${countryName(s.p)} (città sconosciuta)`
  return s.p === 'IT' ? (s.r ? `${s.c} (${s.r})` : s.c) : `${s.c}, ${countryName(s.p)}`
}

/** Media dei secondi sentiti negli ascolti misurati. */
function avgListen(list: Session[]): AvgListen {
  const misurati = list.filter((s) => s.m && s.l)
  if (!misurati.length) return { avgMinutes: null, avgPercent: null, avgText: '–' }
  const media = (f: (s: Session) => number): number => misurati.reduce((n, s) => n + f(s), 0) / misurati.length
  const sec = media((s) => s.m!)
  const pct = Math.round(media((s) => Math.min(1, s.m! / s.l!)) * 100)
  const min = Math.round(sec / 60)
  const tempo = sec < 60 ? 'meno di 1 min' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
  return { avgMinutes: Math.round((sec / 60) * 10) / 10, avgPercent: pct, avgText: `${tempo} (${pct}%)` }
}

/** Ascoltatori diversi e ascolti per puntata o per programma, dal più ascoltato. */
function group<T extends object>(list: Session[], id: (s: Session) => string, info: (s: Session) => T): (T & { id: string; listeners: number; plays: number } & AvgListen)[] {
  const m = new Map<string, { info: T; keys: Set<string>; list: Session[] }>()
  for (const s of list) {
    const k = id(s)
    const x = m.get(k) ?? { info: info(s), keys: new Set<string>(), list: [] }
    x.keys.add(s.k)
    x.list.push(s)
    m.set(k, x)
  }
  return [...m]
    .map(([k, x]) => ({ ...x.info, id: k, listeners: x.keys.size, plays: x.list.length, ...avgListen(x.list) }))
    .sort((a, b) => b.listeners - a.listeners || b.plays - a.plays)
}

export function details(all: Session[], since: string | null): Details {
  const raw = all.filter((s) => !s.b && s.f !== 'puntata')
  const eps = all.filter((s) => !s.b && s.f === 'puntata')
  const botList = all.filter((s) => s.b)
  const botNames = [...botList.reduce((m, s) => m.set(s.a, (m.get(s.a) ?? 0) + 1), new Map<string, number>())]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n)
  const list = mergeSessions(raw)
  const keys = new Set(list.map((s) => s.k))
  const fresh = new Set(list.filter((s) => s.n).map((s) => s.k))
  const total = list.reduce((n, s) => n + s.d, 0)
  const durations = DURATIONS.map(([, label]) => ({ name: label, n: 0 }))
  for (const s of list) durations[DURATIONS.findIndex(([max]) => s.d < max)].n++
  return {
    listeners: keys.size,
    newListeners: fresh.size,
    returning: keys.size - fresh.size,
    sessions: list.length,
    avgMinutes: list.length ? Math.round((total / list.length / 60) * 10) / 10 : 0,
    durations,
    countries: rank(list, (s) => countryName(s.p), 10),
    cities: rank(list, cityName, 15),
    apps: rank(list, (s) => s.a, 10),
    devices: rank(list, (s) => s.v),
    streams: rank(list, (s) => STREAM_NAMES[s.f] ?? s.f),
    episodes: group(eps, (s) => s.e ?? '', (s) => ({ title: s.et ?? '', program: s.gt ?? '' })),
    episodePrograms: group(eps, (s) => s.g ?? '', (s) => ({ title: s.gt ?? '' })),
    episodeListeners: new Set(eps.map((s) => s.k)).size,
    bots: botList.length,
    botNames: botNames.slice(0, 10),
    since
  }
}
