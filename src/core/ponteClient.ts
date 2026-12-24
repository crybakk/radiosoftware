/** Dialogo con il servizio di controllo del ponte (HTTP + token). */
import type { FineRegia } from './registrazioneProgrammi'
import type { Periodo, Report, Sample } from '../../ponte/controllo/src/ascoltatori.ts'
import type { Details, LiveRow, Row } from '../../ponte/controllo/src/ascoltatoriDettagli.ts'

export interface PonteAlarm {
  key: string
  since: string
  message: string
}

export interface PonteBackup {
  name: string
  size: number
  date: string
}

/** Titolo parlato (quando non suona nessun brano): anteprima e testo libero. */
export interface SpokenTitleState {
  testo: string
  programma: string | null
  artist: string
  title: string
  /** Va in onda adesso. */
  inOnda: boolean
  max: number
}

export interface PonteState {
  studioConnected: boolean
  externalConnected?: boolean
  lastHeartbeat: string | null
  reconnectsLast10Min: number
  lastIcecastError: string | null
  alarms: PonteAlarm[]
  liquidsoap: { studio?: boolean; esterna?: boolean } | null
  notifiche: string[]
}

export class PonteError extends Error {
  /** Codice HTTP della risposta del ponte (assente se il ponte non è raggiungibile). */
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message)
  }
}

export interface PonteAddress {
  /** Solo il nome o l'IP del ponte (per SRT, che usa sempre la sua porta). */
  hostname: string
  /**
   * Indirizzo completo del servizio di controllo, se è stato scritto con http(s):// o ws(s)://
   * (es. https://ponte.esempio.it:8443): in quel caso vale la porta scritta lì.
   */
  base: string | null
  /** Porta scritta dopo il nome senza http(s):// (es. "radio.esempio.it:9080"): ambigua, non usata. */
  strayPort: number | null
}

/**
 * Unico punto in cui si interpreta l'indirizzo del ponte scritto nelle impostazioni:
 * toglie spazi e barre finali, accetta http(s):// e ws(s)://.
 */
export function parsePonteHost(input: string): PonteAddress {
  const h = input.trim().replace(/\/+$/, '')
  if (/^(https?|wss?):\/\//i.test(h)) {
    // ws:// → http://, wss:// → https://
    const http = h.replace(/^ws/i, 'http')
    try {
      const u = new URL(http)
      const path = u.pathname.replace(/\/+$/, '')
      return { hostname: u.hostname, base: `${u.protocol}//${u.host}${path}`, strayPort: null }
    } catch {
      return { hostname: h.replace(/^[a-z]+:\/\//i, '').split('/')[0], base: null, strayPort: null }
    }
  }
  const bare = h.split('/')[0]
  const m = /^([^:]+):(\d+)$/.exec(bare)
  if (m) return { hostname: m[1], base: null, strayPort: Number(m[2]) }
  return { hostname: bare, base: null, strayPort: null }
}

/** Problema nell'indirizzo del ponte da segnalare prima di salvare, oppure null. */
export function ponteHostProblem(input: string): string | null {
  const a = parsePonteHost(input)
  if (input.trim() && !a.hostname) return 'Indirizzo del server non valido'
  if (a.strayPort !== null)
    return 'Scrivi l\'indirizzo del server senza ":porta" (es. radio.esempio.it): le porte vanno nei campi «Porta SRT» e «Porta del servizio di controllo»'
  return null
}

/** Indirizzo http(s) del servizio di controllo (e del pannello). */
export function ponteControlBase(host: string, port: number, https: boolean): string {
  const a = parsePonteHost(host)
  return a.base ?? `${https ? 'https' : 'http'}://${a.hostname}:${port}`
}

export class PonteClient {
  private base: string
  private token: string

  constructor(host: string, port: number, token: string, https = false) {
    // si può scrivere anche l'indirizzo completo (https://ponte.esempio.it:8443)
    this.base = ponteControlBase(host, port, https)
    this.token = token
  }

  private async request(
    method: string,
    path: string,
    body?: BodyInit,
    type?: string,
    timeoutMs = 10_000,
    signal?: AbortSignal
  ): Promise<Response> {
    let r: Response
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      r = await fetch(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(type ? { 'Content-Type': type } : {}) },
        body,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        // corpo in streaming (file della libreria)
        ...(body && typeof (body as ReadableStream).getReader === 'function' ? { duplex: 'half' } : {})
      } as RequestInit)
    } catch (e) {
      const msg = e instanceof Error && e.name === 'TimeoutError' ? 'il ponte non risponde' : 'ponte non raggiungibile'
      throw new PonteError(msg)
    }
    if (r.status === 401) {
      // corpo non letto = collegamento tenuto occupato (con il token sbagliato capita a ogni segnale di vita)
      await r.body?.cancel().catch(() => {})
      throw new PonteError('token del ponte errato', 401)
    }
    if (!r.ok) {
      const j = (await r.json().catch(() => null)) as { error?: string } | null
      throw new PonteError(j?.error ?? `errore del ponte (HTTP ${r.status})`, r.status)
    }
    return r
  }

  /**
   * Segnale di vita: risponde con gli allarmi e le durate massima e minima dei brani scelte nel pannello
   * (null = il server non le conosce, per esempio un server più vecchio).
   */
  async heartbeat(
    payload: Record<string, unknown>
  ): Promise<{ alarms: PonteAlarm[]; maxTrackMinutes: number | null; minTrackSeconds: number | null; ritardoAscolto: number | null }> {
    const r = await this.request('POST', '/api/heartbeat', JSON.stringify(payload), 'application/json')
    const j = (await r.json()) as { alarms?: PonteAlarm[]; maxTrackMinutes?: unknown; minTrackSeconds?: unknown; ritardoAscolto?: unknown }
    const num = (v: unknown): number | null => {
      const n = Number(v)
      return v != null && Number.isFinite(n) && n >= 0 ? n : null
    }
    return { alarms: j.alarms ?? [], maxTrackMinutes: num(j.maxTrackMinutes), minTrackSeconds: num(j.minTrackSeconds), ritardoAscolto: num(j.ritardoAscolto) }
  }

  /** La regia si sta chiudendo per aggiornarsi: il ponte lo scrive su Telegram invece di dare l'allarme. */
  async updating(versione: string, avvio: string): Promise<void> {
    await this.request('POST', '/api/regia/aggiornamento', JSON.stringify({ versione, avvio }), 'application/json', 3000)
  }

  async metadata(artist: string, title: string, duration = 0): Promise<void> {
    await this.request('POST', '/api/metadata', JSON.stringify({ artist, title, duration }), 'application/json', 5000)
  }

  /** Non suona nessun brano: il ponte manda il titolo parlato (programma e conduttore, o nome della radio). */
  async spoken(): Promise<void> {
    await this.request('POST', '/api/metadata', JSON.stringify({ parlato: true }), 'application/json', 5000)
  }

  /** Titolo parlato: anteprima e testo libero. */
  async spokenTitle(): Promise<SpokenTitleState> {
    return (await (await this.request('GET', '/api/titolo-parlato', undefined, undefined, 5000)).json()) as SpokenTitleState
  }

  async setSpokenText(testo: string): Promise<SpokenTitleState> {
    return (await (await this.request('POST', '/api/titolo-parlato', JSON.stringify({ testo }), 'application/json', 5000)).json()) as SpokenTitleState
  }

  async state(): Promise<PonteState> {
    return (await (await this.request('GET', '/api/stato')).json()) as PonteState
  }

  async testNotification(): Promise<{ ok: boolean; results: { channel: string; ok: boolean; error?: string }[] }> {
    return (await (await this.request('POST', '/api/test-notifica', undefined, undefined, 20_000)).json()) as {
      ok: boolean
      results: { channel: string; ok: boolean; error?: string }[]
    }
  }

  async uploadBackup(data: Uint8Array): Promise<string> {
    const r = await this.request('PUT', '/api/backup', new Blob([data as Uint8Array<ArrayBuffer>]), 'application/octet-stream', 5 * 60_000)
    return ((await r.json()) as { name: string }).name
  }

  async listBackups(): Promise<PonteBackup[]> {
    return (await (await this.request('GET', '/api/backup')).json()) as PonteBackup[]
  }

  /** Brani della regia già presenti sul server. */
  async listLibrary(): Promise<{ id: string; size: number }[]> {
    return (await (await this.request('GET', '/api/libreria', undefined, undefined, 60_000)).json()) as { id: string; size: number }[]
  }

  /** Carica un file nella libreria del server (in streaming). */
  async uploadLibraryFile(meta: LibraryMeta, body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<void> {
    const q = new URLSearchParams({
      id: meta.id,
      titolo: meta.title,
      artista: meta.artist,
      durata: String(meta.duration),
      guadagno: String(meta.gainDb),
      inizio: String(meta.cueIn ?? 0),
      fine: String(meta.cueOut ?? 0)
    })
    await this.request('PUT', `/api/libreria?${q}`, body, 'application/octet-stream', 60 * 60_000, signal)
  }

  async deleteLibraryFile(id: string): Promise<void> {
    await this.request('DELETE', `/api/libreria?${new URLSearchParams({ id })}`)
  }

  /** Titoli e volumi aggiornati (anche per i file copiati a mano). */
  async sendLibraryMeta(tracks: LibraryMeta[]): Promise<number> {
    const r = await this.request('POST', '/api/libreria/dati', JSON.stringify({ tracks }), 'application/json', 60_000)
    return ((await r.json()) as { updated: number }).updated
  }

  /** Impronte audio già sul server: id e numero di valori. */
  async listFingerprints(): Promise<{ id: string; n: number }[]> {
    return (await (await this.request('GET', '/api/impronte', undefined, undefined, 60_000)).json()) as { id: string; n: number }[]
  }

  /** Più impronte in un corpo solo: [lunghezza u32 LE][file impronta]… */
  async uploadFingerprints(body: Uint8Array): Promise<number> {
    const r = await this.request('PUT', '/api/impronte', new Blob([body as Uint8Array<ArrayBuffer>]), 'application/octet-stream', 5 * 60_000)
    return ((await r.json()) as { saved: number }).saved
  }

  async deleteFingerprints(ids: string[]): Promise<void> {
    await this.request('DELETE', '/api/impronte', JSON.stringify({ ids }), 'application/json', 60_000)
  }

  /** Brani caricati dal pannello sul server, da scaricare in regia. */
  async listUploaded(): Promise<UploadedTrack[]> {
    return (await (await this.request('GET', '/api/caricati', undefined, undefined, 60_000)).json()) as UploadedTrack[]
  }

  async downloadUploaded(id: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const r = await this.request('GET', `/api/caricati/file?${new URLSearchParams({ id })}`, undefined, undefined, 60 * 60_000, signal)
    if (!r.body) throw new PonteError('risposta vuota dal ponte')
    return r.body
  }

  /** Il brano scaricato prende sul server il percorso che ha in regia (così non si ricarica). */
  async moveUploaded(from: string, to: string): Promise<void> {
    await this.request('POST', '/api/caricati/sposta', JSON.stringify({ da: from, a: to }), 'application/json', 60_000)
  }

  /** Brani suonati dal server (diretta autonoma, musica di riserva) con inizio in [from, to). */
  async listPlays(from: Date, to: Date): Promise<ServerPlay[]> {
    const q = new URLSearchParams({ da: from.toISOString(), a: to.toISOString() })
    return (await (await this.request('GET', `/api/registro?${q}`, undefined, undefined, 60_000)).json()) as ServerPlay[]
  }

  /** Statistiche degli ascoltatori di un giorno o di una settimana (data AAAA-MM-GG). */
  async listenerStats(periodo: Periodo, data: string): Promise<ListenerStats> {
    const q = new URLSearchParams({ periodo, data })
    return (await (await this.request('GET', `/api/ascoltatori?${q}`, undefined, undefined, 30_000)).json()) as ListenerStats
  }

  /** Statistiche del periodo in Excel o PDF (server dal 06/12/2026 in poi). */
  async listenerExport(formato: 'excel' | 'pdf', periodo: Periodo, data: string): Promise<{ name: string; data: Buffer }> {
    const q = new URLSearchParams({ formato, periodo, data })
    const r = await this.request('GET', `/api/ascoltatori/esporta?${q}`, undefined, undefined, 60_000).catch((e: unknown) => {
      if (e instanceof PonteError && /non trovat/.test(e.message)) throw new PonteError('aggiorna il server per esportare le statistiche')
      throw e
    })
    const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? `ascoltatori.${formato === 'pdf' ? 'pdf' : 'xlsx'}`
    return { name, data: Buffer.from(await r.arrayBuffer()) }
  }

  /** Programmi del server con le puntate pubblicate (dalla più recente), per le repliche. */
  async listPrograms(): Promise<PonteProgram[]> {
    const list = (await (await this.request('GET', '/api/programmi/regia')).json()) as PonteProgram[]
    // l'audio si ascolta dall'indirizzo pubblico del ponte
    return list.map((p) => ({ ...p, episodes: p.episodes.map((e) => ({ ...e, path: this.base + e.path })) }))
  }

  /** Programmi completi, per gestirli dalla regia (server dalla 0.1.26). */
  async managePrograms(): Promise<ManagedPrograms> {
    try {
      return (await (await this.request('GET', '/api/programmi/regia/gestione')).json()) as ManagedPrograms
    } catch (e) {
      throw oldServer(e)
    }
  }

  async saveProgram(p: ManagedProgramInput): Promise<ManagedPrograms> {
    try {
      const r = await this.request('POST', '/api/programmi/regia/gestione', JSON.stringify({ azione: 'salva', programma: p }), 'application/json')
      return (await r.json()) as ManagedPrograms
    } catch (e) {
      throw oldServer(e)
    }
  }

  async deleteProgram(id: string): Promise<ManagedPrograms> {
    try {
      const r = await this.request('POST', '/api/programmi/regia/gestione', JSON.stringify({ azione: 'elimina', id }), 'application/json')
      return (await r.json()) as ManagedPrograms
    } catch (e) {
      throw oldServer(e)
    }
  }

  /** Copertina come indirizzo "data:" da mostrare (null se non c'è). */
  async programArt(id: string): Promise<string | null> {
    try {
      const r = await this.request('GET', `/api/programmi/regia/copertina?id=${encodeURIComponent(id)}`)
      const type = r.headers.get('content-type') || 'image/jpeg'
      return `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`
    } catch (e) {
      if (e instanceof PonteError && e.status === 404) return null
      throw e
    }
  }

  async setProgramArt(id: string, data: Uint8Array): Promise<ManagedPrograms> {
    try {
      const r = await this.request('PUT', `/api/programmi/regia/copertina?id=${encodeURIComponent(id)}`, data as BodyInit, 'application/octet-stream', 60_000)
      return (await r.json()) as ManagedPrograms
    } catch (e) {
      throw oldServer(e)
    }
  }

  /** Fine della registrazione in regia: il ponte dice se tiene la sua ("ponte") o se serve il file ("regia"). */
  async fineRegistrazione(f: FineRegia): Promise<{ usa: 'ponte' | 'regia' }> {
    const r = await this.request('POST', '/api/programmi/regia/fine', JSON.stringify(f), 'application/json', 30_000)
    return (await r.json()) as { usa: 'ponte' | 'regia' }
  }

  /** Manda il file della registrazione della regia (in streaming). */
  async inviaRegistrazione(f: FineRegia, body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<void> {
    const q = new URLSearchParams({
      programId: f.programId,
      startedAt: String(f.startedAt),
      endedAt: String(f.endedAt),
      startMark: f.startMark === null ? '' : String(f.startMark),
      endMark: f.endMark === null ? '' : String(f.endMark),
      startAuto: f.startAuto ? '1' : '0',
      endAuto: f.endAuto ? '1' : '0'
    })
    await this.request('PUT', `/api/programmi/regia/registrazione?${q}`, body, 'audio/mpeg', 6 * 3600_000, signal)
  }

  /** Server che era uno standalone: i suoi file, e da quando ci sono dati da portare qui (null = già presi). */
  async standalone(): Promise<{ quando: string | null; file: { id: string; size: number }[] } | null> {
    try {
      return (await (await this.request('GET', '/api/standalone', undefined, undefined, 60_000)).json()) as { quando: string | null; file: { id: string; size: number }[] }
    } catch (e) {
      // server normale, o di una versione vecchia
      if (e instanceof PonteError && e.status === 404) return null
      throw e
    }
  }

  async standaloneDati(): Promise<Uint8Array> {
    return new Uint8Array(await (await this.request('GET', '/api/standalone/dati', undefined, undefined, 30 * 60_000)).arrayBuffer())
  }

  async standalonePresi(): Promise<void> {
    await this.request('POST', '/api/standalone/presi', '{}', 'application/json', 30_000)
  }

  async standaloneFile(id: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const r = await this.request('GET', `/api/standalone/file?${new URLSearchParams({ id })}`, undefined, undefined, 60 * 60_000, signal)
    if (!r.body) throw new PonteError('risposta vuota dal ponte')
    return r.body
  }

  async downloadDatiRegia(): Promise<Uint8Array> {
    // il pannello aspetta la risposta: sulla rete interna del server bastano pochi secondi
    const r = await this.request('GET', '/api/importa-regia', undefined, undefined, 60_000)
    return new Uint8Array(await r.arrayBuffer())
  }

  async downloadBackup(name: string): Promise<Uint8Array> {
    const r = await this.request('GET', `/api/backup/${encodeURIComponent(name)}`, undefined, undefined, 5 * 60_000)
    return new Uint8Array(await r.arrayBuffer())
  }
}

export type ListenerStats = Report & {
  now: Sample | null
  /** Icecast secondario configurato sul server. */
  secondary: boolean
  periodo: Periodo
  /** Dettagli (luogo, app, durata...): manca sui server vecchi. */
  dettagli?: Details
  /** Database delle posizioni pronto sul server. */
  posizioni?: boolean
  /** Chi sta ascoltando adesso e quanti per flusso (server dal 07/12/2026). */
  adesso?: { rows: LiveRow[]; byStream: Row[] }
}

/** Un server vecchio non conosce gli indirizzi della gestione dei programmi. */
function oldServer(e: unknown): unknown {
  // un server vecchio risponde "non trovato" agli indirizzi che non conosce
  return e instanceof PonteError && e.status === 404 && (e.message === 'non trovato' || /HTTP 404/.test(e.message))
    ? new PonteError('Il server non gestisce ancora i programmi dalla regia: aggiornalo dal pannello (Controlla aggiornamenti)', 404)
    : e
}

export interface ManagedProgram {
  id: string
  title: string
  description: string
  author: string
  slots: { days: number[]; start: string; end: string }[]
  record: boolean
  studio: boolean
  published: boolean
  art: '' | 'jpg' | 'png'
  artUpdatedAt: number
  createdAt: number
}

export type ManagedProgramInput = Omit<ManagedProgram, 'id' | 'art' | 'artUpdatedAt' | 'createdAt'> & { id?: string }

export interface ManagedPrograms {
  settings: { station: string; marginMinutes: number }
  programs: ManagedProgram[]
}

export interface PonteProgram {
  id: string
  title: string
  /** Fasce del palinsesto (giorni 0 = domenica, orari "HH:MM"); assenti con un ponte vecchio. */
  slots?: { days: number[]; start: string; end: string }[]
  /** Va in onda dallo studio: la regia lo registra anche lei (assente con un ponte vecchio). */
  studio?: boolean
  /** Minuti registrati dopo la fascia (impostazione del pannello). */
  marginMinutes?: number
  /** Puntate pubblicate; path è l'indirizzo completo dell'audio. */
  episodes: { id: string; title: string; length: number; path: string; recordedFrom?: number }[]
}

export interface UploadedTrack {
  id: string
  size: number
  title: string
  artist: string
  duration: number
}

/** Voce del registro del server (vedi ponte/controllo/src/registro.ts). */
export interface ServerPlay {
  at: string
  source: 'autonoma' | 'riserva' | 'esterna'
  id: string
  title: string
  artist: string
  duration: number
  /** Quando il server ha scritto la voce, se diverso dall'inizio (brano etichettato dopo): non serve all'importazione. */
  added?: string
  /** Solo per i brani sconosciuti etichettati dal pannello. */
  composer?: string
  publisher?: string
}

export interface LibraryMeta {
  id: string
  title: string
  artist: string
  duration: number
  gainDb: number
  /** Secondi: inizio e fine della musica (0 e 0 = non si sa, si suona tutto il file). */
  cueIn?: number
  cueOut?: number
}

/** Il backup automatico è dovuto? Una volta al giorno, all'ora scelta o appena dopo. */
export function backupDue(now: Date, hour: number, last: Date | null): boolean {
  if (hour < 0 || hour > 23) return false
  const today = new Date(now)
  today.setHours(hour, 0, 0, 0)
  if (now < today) return false
  return !last || last < today
}

/**
 * Secondi tra quando la regia manda in onda un suono e quando lo sente chi ascolta in HLS (richiesta di cristian,
 * 07/12/2026): il tratto studio → server (latenza SRT più circa un secondo di codifica e attesa) più il ritardo HLS
 * misurato dal server. 0 se il server non lo dice (server vecchio o non raggiungibile da subito).
 */
export function ritardoAscoltoRegia(ritardoServer: number | null, latenzaSrtMs: number): number {
  if (ritardoServer === null || !Number.isFinite(ritardoServer) || ritardoServer < 0) return 0
  const srt = Number.isFinite(latenzaSrtMs) && latenzaSrtMs > 0 ? latenzaSrtMs / 1000 : 0
  return Math.round(ritardoServer + srt + 1)
}
