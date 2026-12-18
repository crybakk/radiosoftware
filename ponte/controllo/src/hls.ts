/**
 * Flusso HLS (scelte di cristian, 17/11/2026): Liquidsoap scrive in memoria tre qualità AAC (48, 64 e
 * 96 kbit/s dal 18/12/2026; prima 64, 128 e 192) a pezzi da 6 secondi. Gli indirizzi sono quelli di AzuraCast: /hls/<stazione>/live.m3u8.
 * Caddy manda i pezzi audio (.ts); le playlist passano da qui, così si contano gli ascoltatori: chi chiede
 * la playlist di una qualità la richiede ogni pochi secondi finché ascolta.
 */
import { createHash } from 'node:crypto'
import { isBot } from './bot.ts'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { indirizzoLimite, PerIndirizzo } from './limiti.ts'

/** Dopo quanto senza richieste un ascoltatore HLS non si conta più (la playlist si rilegge ogni ~6 s). */
const ATTIVO_MS = 30_000

/**
 * Lettori diversi (nomi del lettore diversi) contati al massimo per lo stesso indirizzo: una famiglia o un ufficio
 * ne hanno pochi; chi cambia il nome a ogni richiesta per gonfiare il numero si ferma qui (audit del 07/12/2026).
 */
export const MAX_LETTORI_PER_INDIRIZZO = 10

/** Tetto di ascoltatori HLS contati insieme: ben sopra i 1000 previsti, ma la memoria non cresce senza fine. */
export const MAX_ASCOLTATORI_HLS = 50_000

/** Ascoltatori HLS: uno per indirizzo e browser, finché richiedono la playlist. */
export class HlsListeners {
  private seen = new Map<string, { at: number; rete: string }>()
  /** ultima richiesta di playlist da ogni rete (indirizzo IPv4 o rete IPv6 /64) */
  private reti = new Map<string, number>()
  private readonly perIp = new PerIndirizzo(MAX_LETTORI_PER_INDIRIZZO)
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  private key(ip: string, userAgent: string): string {
    return createHash('sha1').update(`${ip}\n${userAgent}`).digest('hex')
  }

  hit(ip: string, userAgent: string): void {
    // i bot non sono ascoltatori
    if (isBot(userAgent)) return
    if (this.reti.size < MAX_ASCOLTATORI_HLS || this.reti.has(indirizzoLimite(ip))) this.reti.set(indirizzoLimite(ip), this.now())
    const k = this.key(ip, userAgent)
    const o = this.seen.get(k)
    if (o) {
      o.at = this.now()
      return
    }
    // IPv6: una casa ha miliardi di indirizzi nella stessa rete /64, quindi il limite vale per la rete (audit 08/12/2026)
    const rete = indirizzoLimite(ip)
    if (this.perIp.quante(rete) >= MAX_LETTORI_PER_INDIRIZZO || this.seen.size >= MAX_ASCOLTATORI_HLS) this.prune()
    if (this.seen.size >= MAX_ASCOLTATORI_HLS) return
    if (!this.perIp.prendi(rete)) return
    this.seen.set(k, { at: this.now(), rete })
  }

  /**
   * true se dalla stessa rete qualcuno ha chiesto la playlist negli ultimi 30 secondi (sta ascoltando in HLS).
   * Non si guarda il nome del lettore: su iPhone, iPad e Safari l'audio lo scarica il sistema ("AppleCoreMedia"),
   * mentre la misura del ritardo la manda la pagina con il nome di Safari (09/12/2026: dall'app su iPhone la
   * misura veniva scartata). Il voto resta comunque uno per rete.
   */
  ascolta(ip: string): boolean {
    const at = this.reti.get(indirizzoLimite(ip))
    return at !== undefined && this.now() - at <= ATTIVO_MS
  }

  private prune(): void {
    const t = this.now()
    for (const [r, at] of this.reti) if (t - at > ATTIVO_MS) this.reti.delete(r)
    for (const [k, o] of this.seen) {
      if (t - o.at <= ATTIVO_MS) continue
      this.seen.delete(k)
      this.perIp.togli(o.rete)
    }
  }

  count(): number {
    this.prune()
    return this.seen.size
  }
}

/** Nome di playlist accettato: live.m3u8 (principale) o quella di una qualità (aac_64k.m3u8). */
export function hlsPlaylistName(path: string, station: string): string | null {
  const m = /^\/hls\/([^/]+)\/([A-Za-z0-9_]+\.m3u8)$/.exec(path)
  if (!m) return null
  // come AzuraCast: il nome breve della stazione, oppure "1"
  if (m[1] !== station && m[1] !== '1') return null
  return m[2]
}

/** Playlist letta dalla cartella HLS; null se non c'è (flusso spento o appena partito). */
export async function readHlsPlaylist(dir: string, name: string): Promise<string | null> {
  return readFile(join(dir, name), 'utf8').catch(() => null)
}

/** Le playlist di una qualità (non quella principale) dicono che qualcuno sta ascoltando. */
export const isVariantPlaylist = (name: string): boolean => name !== 'live.m3u8'
