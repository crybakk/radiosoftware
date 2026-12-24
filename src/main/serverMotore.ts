/**
 * Server standalone: quello che nella regia si fa dalla sua finestra (libreria, playlist, jingle, SIAE, notiziari, voce,
 * backup) qui si fa dalla pagina Musica del pannello (richiesta di cristian, 24/12/2026: lo standalone deve poter
 * lavorare senza regia). La pagina usa le stesse schermate della regia: le sue richieste arrivano qui, sulla rete
 * interna del server, e le inoltra solo il servizio di controllo, dopo aver verificato l'utente.
 *
 *   POST /api/<funzione>   {"args": [...]} → {"data": ...}    (solo le funzioni di FUNZIONI)
 *   GET  /media/track/<id>, /media/file/<percorso>   preascolto
 *   PUT  /carica?tipo=music|jingle|spot&nome=<file>   file audio nuovo
 */
import { timingSafeEqual } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, statfs, utimes } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AUDIO_EXTENSIONS, readFileInfo } from '../core/scanner'
import { dentroCartella } from '../core/finestraSicura'
import { DEFAULT_PONTE, DEFAULT_SETTINGS, type Settings, type TrackKind } from '../core/types'

export const PORTA_MOTORE = 8099
const MAX_RICHIESTA = 2 * 1024 * 1024
const MAX_FILE = 300 * 1024 * 1024
/** Spazio da lasciare sempre sul disco: pieno, si fermerebbe anche la musica. */
const SPAZIO_MINIMO = 2 * 1024 ** 3
/** I file caricati dal pannello stanno in una sottocartella loro, la stessa della diretta autonoma. */
const CARICATI = 'caricati'

/** Le sole funzioni della regia che la pagina Musica può chiamare. */
export const FUNZIONI = new Set([
  // libreria
  'listFolders', 'scan', 'libraryStatus', 'search', 'getTrack', 'getTracks', 'updateTrack', 'categories', 'artists', 'cartelle', 'setUserTag',
  // pulizia
  'daControllare', 'doppioni', 'segnaRadiofonico', 'togliDallaLibreria', 'spostaNegliScarti', 'rimettiInLibreria', 'toltiPerFintiApplausi',
  'rimettiFintiApplausi', 'toltiDallaLibreria', 'aiTitoliStatus', 'titoliExportText', 'titoliImportText',
  // playlist
  'listPlaylists', 'createPlaylist', 'renamePlaylist', 'deletePlaylist', 'playlistTracks', 'addToPlaylist', 'removeFromPlaylist', 'movePlaylistItem',
  // impostazioni della musica, notiziari, voce
  'getSettings', 'saveSettings', 'newsTest', 'voiceList', 'voiceInstall', 'voiceRemove', 'voiceTest',
  // registro e SIAE
  'listLog', 'logCsvText', 'siaeReport', 'siaeCsvText', 'incompleteMusic',
  'mbStatus', 'mbStart', 'mbStop', 'mbRetry', 'tagStatus', 'tagStart', 'tagStop', 'tagRetry',
  // backup
  'ponteStatus', 'ponteBackupNow', 'ponteListBackups', 'ponteRestore', 'restoredFrom', 'restoredEventsOff',
  // coda
  'accoda'
])

/** Una chiave già salvata non torna mai nel browser: al suo posto questo segno, che salvando la lascia com'è. */
export const CHIAVE_SALVATA = '(già salvata)'
const CHIAVI = ['discogsToken', 'lastfmKey', 'acoustidKey'] as const

/** Impostazioni che dallo standalone si cambiano dalla pagina Musica (le altre le decide il server). */
const MODIFICABILI: (keyof Settings)[] = [
  'targetLoudness', 'crossfadeSeconds', 'artistSeparationMinutes', 'titleSeparationMinutes', 'jingleEvery', 'autoQueueLength', 'cartwall',
  'djMix', 'djMaxStretch', 'djStyles', 'djLevel', 'news', 'voice', 'discogsToken', 'lastfmKey', 'mbContact', 'acoustidKey', 'mostraAvanzate', 'testoGrande'
]

export function impostazioniPerPagina(s: Settings): Settings {
  const out: Settings = { ...s, ponte: { ...DEFAULT_PONTE, enabled: true }, voice: vocePerPagina(s.voice) }
  for (const k of CHIAVI) if (out[k]) out[k] = CHIAVE_SALVATA
  return out
}
const vocePerPagina = (v: Settings['voice']): Settings['voice'] => ({ ...v, googleKey: v.googleKey ? CHIAVE_SALVATA : '' })

/** Chiave arrivata dalla pagina: il segno da solo = quella di prima; incollata accanto al segno = quella nuova. */
const chiaveDaPagina = (v: string, salvata: string): string => (v === CHIAVE_SALVATA ? salvata : v.replaceAll(CHIAVE_SALVATA, '').trim())

/** Voce arrivata dalla pagina, con la chiave vera al posto del segno. */
export const voceDaPagina = (v: Settings['voice'], salvata: Settings['voice']): Settings['voice'] => ({
  ...v,
  googleKey: chiaveDaPagina(String(v?.googleKey ?? ''), salvata.googleKey)
})

/** Solo le impostazioni previste; i file dei notiziari devono stare nelle cartelle della musica. */
export function impostazioniDaPagina(patch: unknown, s: Settings, cartelle: string[]): Partial<Settings> {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Partial<Settings>
  const out: Record<string, unknown> = {}
  for (const k of MODIFICABILI) {
    if (p[k] === undefined) continue
    const atteso = DEFAULT_SETTINGS[k]
    if (Array.isArray(atteso) ? !Array.isArray(p[k]) : p[k] === null || typeof p[k] !== typeof atteso) throw new Error('impostazione non valida')
    if (typeof atteso === 'number' && !Number.isFinite(p[k])) throw new Error('impostazione non valida')
    out[k] = (CHIAVI as readonly string[]).includes(k) ? chiaveDaPagina(String(p[k]), String(s[k])) : p[k]
  }
  if (p.voice) out.voice = voceDaPagina(p.voice, s.voice)
  if (p.news) {
    out.news = p.news.map((n) =>
      n.fallbackFile && !cartelle.some((c) => dentroCartella(n.fallbackFile, c)) ? { ...n, fallbackFile: '', ifMissing: n.ifMissing === 'file' ? 'salta' : n.ifMissing } : n
    )
  }
  return out as Partial<Settings>
}

/** Nome sicuro del file caricato (senza cartelle), o null se non è audio. */
export function nomeAudio(nome: string): string | null {
  const base = nome.normalize('NFC').split(/[\\/]/).pop() ?? ''
  const ext = extname(base).toLowerCase()
  if (!AUDIO_EXTENSIONS.has(ext)) return null
  const stem = base
    .slice(0, -ext.length)
    .replace(/[^\p{L}\p{N} ._()&',!+-]/gu, '_')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 100)
  return stem ? `${stem}${ext}` : null
}

export class ErroreRichiesta extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export interface ServerMotoreDeps {
  token: string
  cartelle: { path: string; kind: TrackKind }[]
  /** Esegue una funzione della regia. */
  esegui: (nome: string, args: unknown[]) => Promise<unknown>
  /** File di un indirizzo di preascolto (stesse regole della finestra della regia). */
  percorsoMedia: (url: URL) => string | null | 'vietato'
  servi: (path: string, request: Request) => Response
  /** File nuovo nella libreria: si legge subito. */
  arrivato: (cartella: string) => Promise<void>
  log: (riga: string) => void
}

export function serverMotore(d: ServerMotoreDeps): Server {
  const atteso = Buffer.from(`Bearer ${d.token}`)
  const permesso = (req: IncomingMessage): boolean => {
    const h = Buffer.from(req.headers.authorization ?? '')
    return h.length === atteso.length && timingSafeEqual(h, atteso)
  }
  const server = createServer((req, res) => {
    void rispondi(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy()
      const status = e instanceof ErroreRichiesta ? e.status : 400
      json(res, status, { error: e instanceof Error ? e.message : String(e) })
      // un caricamento rifiutato a metà: si butta via il resto, così chi carica legge il motivo
      req.resume()
    })
  })
  // file grandi su linee lente
  server.requestTimeout = 60 * 60_000

  const rispondi = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!permesso(req)) throw new ErroreRichiesta(401, 'non permesso')
    const url = new URL(req.url ?? '/', 'http://motore')
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const nome = url.pathname.slice(5)
      if (!FUNZIONI.has(nome)) throw new ErroreRichiesta(404, 'funzione sconosciuta')
      const body = JSON.parse((await corpo(req)) || '{}') as { args?: unknown }
      return json(res, 200, { data: (await d.esegui(nome, Array.isArray(body.args) ? body.args : [])) ?? null })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
      const path = d.percorsoMedia(new URL(`media://${url.pathname.slice('/media/'.length)}`))
      if (path === 'vietato') throw new ErroreRichiesta(403, 'file non permesso')
      if (!path) throw new ErroreRichiesta(404, 'brano non trovato')
      const r = d.servi(path, new Request('http://motore/', { headers: req.headers.range ? { range: req.headers.range } : {} }))
      res.writeHead(r.status, Object.fromEntries(r.headers))
      if (!r.body) return void res.end()
      // chi ascolta cambia brano o chiude la pagina: non è un errore
      return pipeline(Readable.fromWeb(r.body as never), res).catch(() => {})
    }
    if (req.method === 'PUT' && url.pathname === '/carica') return json(res, 200, { data: await carica(req, url.searchParams.get('tipo') ?? '', url.searchParams.get('nome') ?? '') })
    throw new ErroreRichiesta(404, 'non trovato')
  }

  const carica = async (req: IncomingMessage, tipo: string, nome: string): Promise<{ nome: string; giaPresente: boolean }> => {
    const cartella = d.cartelle.find((c) => c.kind === tipo)
    if (!cartella) throw new ErroreRichiesta(400, 'scegli se è musica, un jingle o uno spot')
    const file = nomeAudio(nome)
    if (!file) throw new ErroreRichiesta(400, 'non è un file audio (vanno bene mp3, m4a, aac, flac, ogg, opus, wav)')
    if (Number(req.headers['content-length']) > MAX_FILE) throw new ErroreRichiesta(413, 'file troppo grande (massimo 300 MB)')
    const dir = tipo === 'music' ? join(cartella.path, CARICATI) : cartella.path
    await mkdir(dir, { recursive: true })
    const disco = await statfs(dir)
    if (disco.bavail * disco.bsize < SPAZIO_MINIMO) throw new ErroreRichiesta(507, 'il disco del server è quasi pieno: libera spazio prima di caricare')
    // il punto davanti lo nasconde alla libreria finché non è completo; l'estensione vera serve a leggerlo
    const tmp = join(dir, `.${Date.now()}-${Math.random().toString(36).slice(2)}${extname(file)}`)
    try {
      let size = 0
      const limite = new Transform({
        transform(c: Buffer, _enc, cb) {
          size += c.length
          cb(size > MAX_FILE ? new ErroreRichiesta(413, 'file troppo grande (massimo 300 MB)') : null, c)
        }
      })
      await pipeline(req, limite, createWriteStream(tmp))
      await readFileInfo(tmp, cartella.kind).catch(() => {
        throw new ErroreRichiesta(400, 'il file è rovinato o non contiene audio')
      })
      const { dest, giaPresente } = await destinazione(dir, file, size)
      if (!giaPresente) {
        // completo e controllato: non va scambiato per un file che si sta ancora copiando
        const prima = new Date(Date.now() - 5 * 60_000)
        await utimes(tmp, prima, prima)
        await rename(tmp, dest)
        // con un controllo di tutta la libreria in corso si aspetta poco: il brano entra appena finisce
        let t: ReturnType<typeof setTimeout> | undefined
        await Promise.race([d.arrivato(dir), new Promise((fine) => (t = setTimeout(fine, 8000)))])
        clearTimeout(t)
        d.log(`caricato dal pannello: ${dest}`)
      }
      return { nome: file, giaPresente }
    } finally {
      await rm(tmp, { force: true })
    }
  }
  return server
}

/** Dove mettere il file: con lo stesso nome ma diverso diventa "nome (2).mp3"; identico = c'è già. */
async function destinazione(dir: string, file: string, size: number): Promise<{ dest: string; giaPresente: boolean }> {
  const ext = extname(file)
  const stem = file.slice(0, -ext.length)
  const presenti = new Map((await readdir(dir)).map((n) => [n.normalize('NFC').toLowerCase(), n]))
  for (let i = 1; ; i++) {
    const nome = i === 1 ? file : `${stem} (${i})${ext}`
    const c = presenti.get(nome.toLowerCase())
    if (!c && !existsSync(join(dir, nome))) return { dest: join(dir, nome), giaPresente: false }
    const dest = join(dir, c ?? nome)
    if ((await stat(dest).catch(() => null))?.size === size) return { dest, giaPresente: true }
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const dati = Buffer.from(JSON.stringify(body))
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': dati.length })
  res.end(dati)
}

async function corpo(req: IncomingMessage): Promise<string> {
  const pezzi: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_RICHIESTA) throw new ErroreRichiesta(413, 'richiesta troppo grande')
    pezzi.push(c as Buffer)
  }
  return Buffer.concat(pezzi).toString('utf8')
}
