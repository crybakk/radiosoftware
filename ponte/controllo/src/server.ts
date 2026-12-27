/**
 * Servizio di controllo del ponte.
 *
 * Porta pubblica (CONTROLLO_PORTA, predefinita 9080), protetta da token:
 *   POST /api/heartbeat   segnali di vita e stato dalla regia
 *   POST /api/regia/aggiornamento   la regia si chiude per aggiornarsi
 *   POST /api/metadata    titolo/artista in onda → Liquidsoap → Icecast
 *   PUT  /api/backup      copia del database della regia
 *   GET  /api/backup      elenco copie;  GET /api/backup/<nome> scarica una copia
 *   GET  /api/importa-regia   dati della regia di oggi caricati dal pannello (li prende il motore dello standalone)
 *   GET  /api/stato       stato del ponte e allarmi attivi
 *   GET  /api/registro?da=<ISO>&a=<ISO>   brani suonati dal server (diretta autonoma, riserva, esterne riconosciute)
 *   GET/PUT/DELETE /api/impronte   impronte audio della libreria della regia (riconoscimento nelle esterne)
 *   GET  /api/caricati, GET /api/caricati/file?id=, POST /api/caricati/sposta   brani caricati dal pannello,
 *        che la regia scarica e cataloga
 *   POST /api/test-notifica  invia una notifica di prova
 *   GET  /health          senza token, per i controlli automatici
 *   WS   /ws/regia        canale in tempo reale con la regia (autenticazione col token nel primo messaggio)
 *
 * Pannello remoto (accesso con nome e password, sessione in un cookie):
 *   GET  /                pagine del pannello
 *   GET  /guida, /guida/immagini/<nome>   guida d'uso con gli screenshot (dopo l'accesso)
 *   POST /api/login, POST /api/logout, GET /api/io, POST /api/io/benvenuto (benvenuto del primo accesso visto)
 *   GET/POST /api/utenti, DELETE /api/utenti/<nome>, POST /api/utenti/funzioni   (solo amministratori)
 *   POST /api/utenti/inviti, DELETE /api/utenti/inviti/<link>   inviti per nuovi utenti (solo amministratori)
 *   GET /invito.html#t=<link>, GET/POST /api/invito   chi è invitato sceglie la sua password
 *   WS   /ws/pannello     stato della regia e comandi, microfono, diretta autonoma, ospiti
 *   GET  /ospite.html?t=<link>, WS /ws/ospite?t=<link>   pagina e canale degli ospiti (link creato dal pannello)
 *   PUT  /api/autonoma/carica?nome=<file>   carica un brano nella libreria del server (conduttori)
 *   GET/PUT /api/video/logo   immagine delle dirette video su YouTube e Facebook (conduttori)
 *   GET/POST /api/sconosciuti, GET /api/sconosciuti/clip?id=   brani non riconosciuti nelle esterne (etichette)
 *
 * Statistiche degli ascoltatori: GET /api/ascoltatori?periodo=giorno|settimana&data=AAAA-MM-GG (pannello o token)
 * Titolo in onda come AzuraCast (senza accesso): GET /api/nowplaying, /api/nowplaying/<stazione>,
 *   /api/nowplaying_static/<stazione>.json, /api/station/<stazione>/playlist.m3u|pls, GET /api/logo,
 *   GET /api/copertina/<chiave>.jpg (copertine dei brani, vedi copertine.ts)
 * Player pubblico: GET /api/player (ritardo dei titoli quando si ascolta in HLS),
 *   POST /api/player/puntata (secondi di puntata sentiti, per l'ascolto medio).
 * Flusso HLS come AzuraCast: GET /hls/<stazione>/live.m3u8 e le playlist delle tre qualità (i pezzi .ts li
 *   manda Caddy); chi rilegge la playlist di una qualità conta come ascoltatore (vedi hls.ts).
 * Stereo Tool (amministratori): GET /api/impostazioni/stereotool, PUT /api/impostazioni/stereotool?nome=<file.sts>,
 *   POST /api/impostazioni/stereotool/usa?nome=<file.sts> (preset già caricato), DELETE /api/impostazioni/stereotool?nome=
 * Programmi e puntate on demand: vedi programmiApi.ts (API pubbliche come quelle dei podcast di AzuraCast,
 *   player pubblico su / e podcast.html, gestione dal pannello, ultime puntate per le repliche della regia).
 *
 * Libreria del server copiata dalla regia (token): GET /api/libreria, PUT /api/libreria?id=regia/...,
 *   DELETE /api/libreria?id=regia/..., POST /api/libreria/dati (titoli e volumi corretti)
 *
 * Di solito davanti c'è Caddy, che fa l'HTTPS (porta 443). Senza Caddy, con CERTIFICATO_TLS e CHIAVE_TLS
 * la porta pubblica usa HTTPS da sola.
 * Porta interna 8091 (solo rete Docker): POST /internal/event da Liquidsoap, GET /internal/riserva
 * (brano a caso per la riserva del ponte).
 */
import { CambioModalita } from './modalita.ts'
import { filePagina, passaAlMotore, percorsoMotore } from './paginaMusica.ts'
import { apiSchedule, azuracastPublic, isOldRadioPath, playlistText, sseMessage } from './paginePubblicheAzuracast.ts'
import { creaCodice, indirizzoLocale } from './codiceCollegamento.ts'
import { DjUsers } from './djUtenti.ts'
import { scriviPezzo } from './ascoltoLento.ts'
import { nomeLibero } from './nomeLibero.ts'
import { Frequenza, indirizzoLimite, PerIndirizzo } from './limiti.ts'
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { dirname, extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createHash, randomBytes } from 'node:crypto'
import { Alarms, DEFAULT_ALARM_CONFIG, type Avviso } from './alarms.ts'
import { ControlloMixer, type StatoMixer } from './controlloMixer.ts'
import { Notifier } from './notifier.ts'
import { Relay } from './relay.ts'
import { eventSections } from './eventiBot.ts'
import { can, FUNZIONI, FUNZIONI_RUOLO, ROLES, sameSecret, Users, type PublicUser, type Role } from './users.ts'
import { INVITE_DAYS, UserInvites } from './invitiUtenti.ts'
import { OPUS_APP, VoiceHub, voiceSockets, weriftFactory } from './voce.ts'
import { loadOpus } from './opus.ts'
import { Guests } from './ospiti.ts'
import { AUDIO_EXT, Library } from './libreria.ts'
import { AutonomousPlayer } from './autonoma.ts'
import { VideoLive } from './video.ts'
import { PlayLog, type PlaySource } from './registro.ts'
import { FpStore, parseFpFile, UnknownStore, type UnknownLabel } from './riconoscimento.ts'
import { EsterneRecognition } from './esterne.ts'
import { LabelBot, type BotExtension, type Section } from './telegram.ts'
import { CollegamentoStudio } from './collegamentoStudio.ts'
import { PuntateRegia } from './puntateRegia.ts'
import { AppEsterna } from './appEsterna.ts'
import { BranoRegia, inCorsoAdesso } from './fineBrano.ts'
import { RevisioneTelegram } from './revisioneTelegram.ts'
import { elaboraConStereoTool, stereoToolMancante } from './stereotoolFile.ts'
import { ElaboraPuntate } from './elaboraPuntate.ts'
import { findGuideDir, guideImageName, guidePage } from './guida.ts'
import { AnnounceScheduler, AnnounceStore, publicConfig, withStoredKey } from './annunciRadio.ts'
import { programContext, Synth } from './sintesi.ts'
import { activeSlot, Programs } from './programmi.ts'
import { apiNowPlaying, icecastListeners, NowPlaying, type Song } from './nowplaying.ts'
import { CoverArt, isImage } from './copertine.ts'
import { ListenerLog, parsePeriodo, period, readSecondary, report, type SecondaryConfig } from './ascoltatori.ts'
import { CaddyTail, details, EpisodeSessions, HlsSessions, hlsQuality, listClients, liveByStream, liveRows, sessionFromCaddy, SessionRecorder } from './ascoltatoriDettagli.ts'
import { buildExcel, buildPdf, fileName, type ExportData } from './esportaAscoltatori.ts'
import { Positions } from './posizione.ts'
import { isBot } from './bot.ts'
import { MAX_PRESET_BYTES, StereoTool } from './stereotool.ts'
import { eStereoTool, passaHttp, passaWebsocket } from './stereotoolWeb.ts'
import { HlsListeners, hlsPlaylistName, isVariantPlaylist, readHlsPlaylist } from './hls.ts'
import { configuraElaborazione, fixInterrupted, mp3Seconds, publishEpisode, Recorder } from './puntate.ts'
import { DEFAULT_MIN_FREE_MB, DiskGuard } from './disco.ts'
import { handleProgramApi } from './programmiApi.ts'
import { appTitle, SpokenText, SpokenTitles, spokenTitle, TESTO_MAX, type SpokenSong, type SpokenTarget } from './titoloParlato.ts'
import { Impostazioni, NOMI_PARTI } from './impostazioni.ts'
import { Attivazione, PAGINA_ATTIVAZIONE } from './attivazione.ts'
import { AggiornamentoServer } from './aggiornamentoServer.ts'
import { IconeApp, manifest, nomeIcona } from './installabile.ts'
import { distanzaDallaDiretta, fraseRitardo, OreDeiPezzi, RitardoHls } from './ritardoHls.ts'
import { ErroriImprevisti } from './erroriImprevisti.ts'
import { RegistroServer } from './registroServer.ts'
import { ChiaveMcp, gestisciMcp, type StrumentoMcp } from './mcp.ts'
import { DatiRegia } from './datiRegia.ts'
import { EsterneInOnda, StoricoEsterne, type IngressoEsterna } from './esterneInOnda.ts'

// errori sfuggiti: si scrivono nel log e si va avanti quando è sicuro (vedi erroriImprevisti.ts)
const erroriImprevisti = new ErroriImprevisti({
  log: (testo, errore) => console.error(testo, errore),
  // un attimo per scrivere il log, poi Docker fa ripartire il controllo
  esci: (codice) => void setTimeout(() => process.exit(codice), 300)
})
erroriImprevisti.installa()

const env = (k: string, d = ''): string => process.env[k] ?? d
const num = (k: string, d: number): number => {
  const v = Number(process.env[k])
  return Number.isFinite(v) && process.env[k] !== '' ? v : d
}

const TOKEN = env('CONTROLLO_TOKEN')
/** Server standalone: la musica la fa il motore del server (standalone/), senza il PC della regia. */
const STANDALONE = env('STANDALONE') === 'si'
/** Standalone a cui è stata aggiunta una regia su PC: il motore è spento, il pacchetto resta quello (modalita.ts). */
const CON_REGIA = env('STANDALONE') === 'regia'
const MOTORE_WEB = env('MOTORE_WEB', 'http://motore:8099')
const PUBLIC_PORT = num('CONTROLLO_PORTA', 9080)
const INTERNAL_PORT = num('CONTROLLO_PORTA_INTERNA', 8091)
const LIQUIDSOAP = env('LIQUIDSOAP_INTERNO', 'http://liquidsoap:8092')
const DATA_DIR = env('CARTELLA_DATI', '/data')
// tutto quello che il controllo scrive va anche in un file, leggibile da remoto con il collegamento con Claude
const registroServer = new RegistroServer(join(DATA_DIR, 'registro-controllo.log'))
registroServer.aggancia()
const chiaveMcp = new ChiaveMcp(join(DATA_DIR, 'collegamento-claude.json'))
const BACKUP_DIR = join(DATA_DIR, 'backup')
const BACKUP_KEEP = num('BACKUP_DA_TENERE', 14)
const MAX_BACKUP_BYTES = 1024 * 1024 * 1024
const CERT_FILE = env('CERTIFICATO_TLS')
const KEY_FILE = env('CHIAVE_TLS')
const LISTEN_URL = env('ASCOLTO_URL') || (env('DOMINIO') ? `https://${env('DOMINIO')}${env('ICECAST_MOUNT', '/radio.mp3')}` : '')
// impostazioni del server modificabili dal pannello: il file .env montato e la cartella delle richieste
// di riavvio, che un servizio sul server (installato da installa-server.sh) controlla
const impostazioni = new Impostazioni(env('IMPOSTAZIONI_FILE', '/impostazioni/.env'), env('IMPOSTAZIONI_RICHIESTE', '/richieste'))
// aggiornamento del server dalle release (solo quando un amministratore preme "Aggiorna server")
// Stereo Tool: libreria scaricata da riavvia.sh e preset caricato dal pannello (vedi stereotool.ts)
const stereoTool = new StereoTool(env('STEREOTOOL_CARTELLA', '/stereotool'))
// il preset in uso entra nell'elenco dei preset da scegliere (server aggiornato da una versione senza elenco)
if (existsSync(env('STEREOTOOL_CARTELLA', '/stereotool'))) stereoTool.conservaAttivo().catch((e) => console.log(`[stereotool] ${(e as Error).message}`))
// pagina di Stereo Tool (libreria dentro Liquidsoap, solo rete interna) aperta dal pannello: vedi stereotoolWeb.ts
const STEREOTOOL_WEB = env('STEREOTOOL_WEB', 'http://liquidsoap:8080')
// preset salvati nella pagina di Stereo Tool: entrano da soli nell'elenco e vanno in uso (senza riavviare l'audio)
setInterval(() => {
  stereoTool
    .importaDaStereoTool()
    .then((nome) => nome && console.log(`[stereotool] preset salvato nella pagina di Stereo Tool, ora in uso: ${nome}`))
    .catch((e) => console.log(`[stereotool] preset dalla pagina di Stereo Tool: ${(e as Error).message}`))
}, 10_000).unref()
const aggiornamento = new AggiornamentoServer({
  attuale: env('VERSIONE_SERVER'),
  // server standalone (standalone/docker-compose.motore.yml): si aggiorna con il suo pacchetto
  standalone: STANDALONE || CON_REGIA,
  cartellaRichieste: env('IMPOSTAZIONI_RICHIESTE', '/richieste'),
  // le novità da mostrare dopo l'aggiornamento stanno coi dati (la cartella delle richieste la usa lo script di root)
  fileNovita: join(DATA_DIR, 'novita-aggiornamento.json')
})
if (existsSync(env('IMPOSTAZIONI_RICHIESTE', '/richieste'))) aggiornamento.avvia()
// chiave di attivazione: senza, il server risponde solo con la pagina per incollarla
const attivazione = new Attivazione(process.env.CHIAVE_ATTIVAZIONE, env('IMPOSTAZIONI_FILE', '/impostazioni/.env'))
if (!attivazione.attivo()) console.log('Server non attivato: apri il pannello e incolla la chiave di attivazione')
const PANEL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'pannello')
// hls.js per il player pubblico (browser senza HLS nativo: Chrome, Firefox, Edge su computer)
const HLS_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'hls.js', 'dist', 'hls.light.min.js')
// guida d'uso (docs/GUIDA.md e immagini), aperta dal menu del pannello
const GUIDE_DIR = findGuideDir(join(dirname(fileURLToPath(import.meta.url)), '..'), env('CARTELLA_GUIDA'))

if (TOKEN.length < 16) {
  console.error('CONTROLLO_TOKEN mancante o troppo corto (almeno 16 caratteri): il servizio non parte.')
  process.exit(1)
}

const notifier = new Notifier({
  telegramToken: env('TELEGRAM_BOT_TOKEN'),
  telegramChatId: env('TELEGRAM_CHAT_ID'),
  smtpHost: env('SMTP_HOST'),
  smtpPort: num('SMTP_PORTA', 587),
  smtpUser: env('SMTP_UTENTE'),
  smtpPassword: env('SMTP_PASSWORD'),
  smtpSecure: env('SMTP_SSL', 'no') === 'si',
  emailFrom: env('EMAIL_MITTENTE'),
  emailTo: env('EMAIL_DESTINATARI'),
  stationName: env('NOME_RADIO', 'Radio')
})

const alarms = new Alarms(
  {
    disconnectedSeconds: num('ALLARME_SCOLLEGATO_SECONDI', DEFAULT_ALARM_CONFIG.disconnectedSeconds),
    heartbeatSeconds: num('ALLARME_REGIA_MUTA_SECONDI', DEFAULT_ALARM_CONFIG.heartbeatSeconds),
    flapCount: num('ALLARME_RICONNESSIONI', DEFAULT_ALARM_CONFIG.flapCount)
  },
  (text: string, key: Avviso, open: boolean) => {
    console.log(`[allarme] ${open ? 'APERTO' : 'chiuso'} ${key}: ${text}`)
    void notifier.send(text)
    // il pannello vede gli allarmi aggiornati (dopo che la classe ha aggiornato il suo stato)
    queueMicrotask(() => relay.setAlarms(alarms.status().alarms))
  }
)
setInterval(() => alarms.tick(), 2000)

const relay = new Relay(TOKEN)
relay.onStudioChange = (c) => {
  console.log(`[regia] canale di controllo ${c ? 'collegato' : 'scollegato'}`)
  // l'app Radio Esterna mostra se la regia c'è (va dichiarata più sotto: si usa solo dopo l'avvio)
  setImmediate(() => appEsterna.studioChanged())
}
// segnale di vita a livello di applicazione: la regia capisce se il canale è ancora vivo
setInterval(() => relay.pingStudio(), 15_000)

await mkdir(DATA_DIR, { recursive: true })
let guests: Guests | null = null
/** Posti voce (microfono e ospiti), per nome nel mixer: li usa il controllo del mixer (controlloMixer.ts). */
let voiceSlots: { name: string; hub: VoiceHub }[] = []

// ---------- microfono remoto e ospiti (WebRTC) ----------

function portRange(v: string): [number, number] {
  const m = /^(\d+)\s*-\s*(\d+)$/.exec(v.trim())
  const a = m ? Number(m[1]) : 40000
  const b = m ? Number(m[2]) : 40049
  return a > 0 && b >= a && b < 65536 ? [a, b] : [40000, 40049]
}

// Posti audio in Liquidsoap: il primo è il microfono del conduttore, gli altri gli ospiti.
// voce = porta verso Liquidsoap, ritorno = porta da Liquidsoap (rete interna; pari perché RTP usa la successiva
// per RTCP). Devono essere le stesse di ponte.liq e dei file .sdp; 41050 e 41060 sono dell'app Radio Esterna.
const POSTI_VOCE = [
  { name: 'voce', voce: 41030, ritorno: 41040 },
  { name: 'ospite1', voce: 41032, ritorno: 41042 },
  { name: 'ospite2', voce: 41034, ritorno: 41044 },
  { name: 'ospite3', voce: 41036, ritorno: 41046 },
  { name: 'ospite4', voce: 41038, ritorno: 41048 },
  { name: 'ospite5', voce: 41070, ritorno: 41072 }
]
const VOICE_HOST = env('VOCE_LIQUIDSOAP_HOST', 'liquidsoap')
const setVoiceOnAir = (slot: string, on: boolean, volume = 1): Promise<boolean> => lqPost('/voce', { slot, on, volume })

// WebRTC (microfono, ospiti, app Radio Esterna) e libopus per il ricevitore automatico: buffer che si regola
// da solo, correzione degli errori (FEC), ricostruzione dei pezzi persi
const rtcOptions = {
  portRange: portRange(env('WEBRTC_PORTE', '40000-40049')),
  stun: env('WEBRTC_STUN', 'stun:stun.l.google.com:19302'),
  addresses: env('WEBRTC_INDIRIZZI')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}
const codec = loadOpus()
console.log(codec ? '[microfono] ricevitore automatico attivo (libopus)' : '[microfono] libopus non trovata: voci passate come arrivano')

if (env('MICROFONO_REMOTO', 'si') !== 'no') {
  const factory = weriftFactory(rtcOptions)
  const slots = POSTI_VOCE.map(({ name, voce, ritorno }) => {
    const sockets = voiceSockets({ host: VOICE_HOST, port: voce }, ritorno, (pkt) => hub.sendReturn(pkt))
    const hub: VoiceHub = new VoiceHub({
      factory,
      sendVoice: (pkt) => sockets.sendVoice(pkt),
      setOnAir: (on, volume) => setVoiceOnAir(name, on, volume),
      setVolume: (volume) => lqPost('/voce', { slot: name, volume }),
      codec
    })
    return hub
  })
  voiceSlots = slots.map((hub, n) => ({ name: POSTI_VOCE[n].name, hub }))
  const voice = slots[0]
  voice.onChange = (m) => {
    console.log(`[microfono] ${m.user ? `${m.user}, ${m.onAir ? 'IN ONDA' : 'fuori onda'}` : 'chiuso'}`)
    relay.setMic(m)
  }
  relay.voice = voice
  guests = new Guests({
    file: join(DATA_DIR, 'inviti-ospiti.json'),
    slots: slots.slice(1),
    station: env('NOME_RADIO', 'Radio'),
    listenUrl: LISTEN_URL
  })
  // nel registro solo quando cambia chi c'è o chi è in onda (non a ogni ritocco del volume)
  let ultimiOspiti = ''
  guests.onChange = (list) => {
    const testo = list.map((g) => `${g.name} (${g.state}${g.onAir ? ', IN ONDA' : ''})`).join(', ') || 'nessuno'
    if (testo !== ultimiOspiti) console.log(`[ospiti] ${testo}`)
    ultimiOspiti = testo
    relay.setGuests(list)
  }
  relay.guests = guests
  // all'avvio tutte le voci sono chiuse: se Liquidsoap era rimasto con una voce aperta la togliamo
  setTimeout(() => POSTI_VOCE.forEach((p) => void setVoiceOnAir(p.name, false)), 3000)
}

const users = new Users(join(DATA_DIR, 'utenti.json'), join(DATA_DIR, 'sessioni.json'))
// utenti DJ delle dirette esterne (BUTT, Larix…), più il vecchio utente unico se compilato (vedi djUtenti.ts)
const djUsers = new DjUsers(join(DATA_DIR, 'dj.json'), { user: env('ESTERNA_UTENTE', 'esterna'), password: env('ESTERNA_PASSWORD') })
const userInvites = new UserInvites(join(DATA_DIR, 'inviti-utenti.json'), users)
if (users.count() === 0) {
  const pw = env('PANNELLO_ADMIN_PASSWORD')
  if (pw.length >= 8) {
    users.save('admin', 'amministratore', pw)
    console.log('Creato l\'utente "admin" del pannello remoto')
  } else {
    console.log('Nessun utente del pannello: imposta PANNELLO_ADMIN_PASSWORD (almeno 8 caratteri) per creare "admin"')
  }
}

let lastStudio: Record<string, unknown> | null = null
let lastMetadata: { artist: string; title: string; at: string } | null = null

// ---------- diretta autonoma (musica dalla libreria del server) ----------

const MUSIC_DIR = env('CARTELLA_MUSICA', '/musica')
const UPLOAD_DIR = join(MUSIC_DIR, 'caricati')
const MAX_UPLOAD_BYTES = 300 * 1024 * 1024

// spazio sul disco: sotto la soglia niente registrazioni né file ricevuti, e allarme finché non torna
const disk = new DiskGuard({
  dirs: [DATA_DIR, MUSIC_DIR],
  minFreeMB: num('SPAZIO_MINIMO_MB', DEFAULT_MIN_FREE_MB),
  onAlarm: (full, detail) => alarms.setDiskFull(full, detail)
})
disk.check()
setInterval(() => disk.check(), 60_000)
/** Prima di ricevere un file: con il disco quasi pieno si risponde 507 con il motivo. */
function needSpace(dir: string): void {
  const full = disk.check(dir)
  if (full) throw new HttpError(507, full)
}
const library = new Library(MUSIC_DIR, join(DATA_DIR, 'libreria.json'))
// durata massima dei brani (premixati): la usa anche la regia, che la riceve a ogni battito
const MAX_TRACK_MINUTES = Math.max(0, num('DURATA_MASSIMA_MINUTI', 10))
library.maxSeconds = MAX_TRACK_MINUTES * 60
// durata minima NETTA (solo musica, senza silenzi, parlato e applausi tagliati): anche questa va alla regia
const MIN_TRACK_SECONDS = Math.max(0, num('DURATA_MINIMA_SECONDI', 120))
library.minSeconds = MIN_TRACK_SECONDS

async function lqPost(path: string, body: unknown = {}): Promise<boolean> {
  const r = await fetch(`${LIQUIDSOAP}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  }).catch(() => null)
  return !!r?.ok
}

const auto = new AutonomousPlayer(library, {
  setActive: (on) => lqPost('/autonoma', { on }),
  push: (uri) => lqPost('/autonoma/aggiungi', { uri }),
  skip: () => lqPost('/autonoma/salta')
})
auto.onChange = (st) => relay.setAuto(st)
auto.onActive = (on, by) => {
  alarms.setAutonomous(on)
  // diretta autonoma fermata: il suo brano finisce qui
  if (!on) {
    playLog.end(['autonoma'])
    tornaTitoloRegia()
  }
  const text = on
    ? `📻 Diretta autonoma avviata${by ? ` da ${by}` : ''}: il ponte suona la libreria del server al posto della regia.`
    : `🏠 Diretta autonoma fermata${by ? ` da ${by}` : ''}.`
  console.log(`[autonoma] ${text}`)
  void notifier.send(text)
}
relay.auto = auto

// registro dei brani suonati dal server, per il report SIAE della regia
const playLog = new PlayLog(join(DATA_DIR, 'registro-server.jsonl'))
const logPlay = (source: PlaySource, file: string): void => {
  const t = library.byPath(file)
  if (!t) {
    // il brano prima è comunque finito
    playLog.end()
    if (file.startsWith(join(MUSIC_DIR, '.annunci'))) return mostraParlato()
    return console.log(`[registro] ${source}: brano non in libreria ${file}`)
  }
  // si scrive quando finisce, con i secondi suonati davvero
  playLog.begin({ source, id: t.id, title: t.title, artist: t.artist, duration: t.duration })
}
// titolo in onda per le app (formato AzuraCast): ogni brano del registro, più i metadati della regia
const nowPlaying = new NowPlaying()
// copertine dei brani in onda (player pubblico e app): si cercano appena un brano va in onda
const covers = new CoverArt(join(DATA_DIR, 'copertine'))
const setNowPlaying = (s: Song): void => {
  nowPlaying.set(s)
  const cur = nowPlaying.current()
  // il titolo parlato non è un brano: niente copertina (si usa quella del programma o il logo)
  if (cur && cur.source !== 'parlato') void covers.lookup(cur.artist, cur.title)
}
/** Brano che la regia sta suonando, anche mentre in onda c'è altro (null = si parla). */
let branoDellaRegia: Song | null = null
/** Finita un'esterna o la autonoma, o tornata la regia: il titolo torna quello del suo brano, se sta ancora suonando. */
const tornaTitoloRegia = (): void => {
  if (!branoDellaRegia || esternaSince !== null || auto.state().active || !alarms.status().studioConnected) return
  if (nowPlaying.riprende(branoDellaRegia)) void covers.lookup(branoDellaRegia.artist, branoDellaRegia.title)
}
playLog.onAdd = (e) => {
  setNowPlaying({ artist: e.artist, title: e.title, duration: e.duration, at: Date.parse(e.at), source: e.source })
  // con l'app Radio Esterna in onda il brano riconosciuto va nel titolo per la sua durata, poi torna il programma
  if (e.source === 'esterna' && e.duration > 0) appEsterna.brano(e.artist, e.title, e.duration - (Date.now() - Date.parse(e.at)) / 1000)
}
let esternaSince: number | null = null
/** DJ collegato con BUTT, Larix… (utenti DJ), null se non c'è o se è il vecchio utente unico. */
let esternaDj: string | null = null
/** BUTT/Larix e app Radio Esterna in onda, ognuno per conto suo (possono esserci tutti e due). */
const esterneInOnda = new EsterneInOnda()
/** Quando c'è stata un'esterna in onda: con un'esterna nel programma il file della regia non vale (puntateRegia). */
const storicoEsterne = new StoricoEsterne(join(DATA_DIR, 'esterne-in-onda.json'))
/** Titolo dell'app Radio Esterna in onda (per /api/nowplaying), null se non è in onda. */
let esternaTitolo: string | null = null

// ---------- app Radio Esterna (dirette da fuori in HTTPS, vedi appEsterna.ts) ----------
const APP_PASSWORD = env('APP_ESTERNA_PASSWORD_INTERNA')
// cosa suona adesso e quando finisce: chi è fuori può andare in onda alla fine del brano (vedi fineBrano.ts)
const branoRegia = new BranoRegia()
relay.onState = (s) => branoRegia.stato(s, Date.now())
const appEsterna = new AppEsterna({
  inCorso: () =>
    inCorsoAdesso({
      altraEsterna: esterneInOnda.inOnda() === 'butt',
      autonomaAttiva: auto.state().active,
      autonoma: auto.inCorso(),
      studio: alarms.status().studioConnected,
      regia: branoRegia.adesso(Date.now()),
      riserva: auto.riservaInCorso(),
      now: Date.now()
    }),
  lq: (path, body) => lqPost(path, body),
  icecastUrl: APP_PASSWORD
    ? `icecast://source:${encodeURIComponent(APP_PASSWORD)}@${env('APP_ESTERNA_HOST_INTERNO', 'liquidsoap')}:${num('APP_ESTERNA_PORTA_INTERNA', 9011)}/app`
    : null,
  programTitle: (id) => programs.get(id)?.title ?? null,
  stationName: env('NOME_RADIO', 'Radio'),
  studioConnected: () => relay.studioConnected(),
  onAir: (on, user, titolo) => {
    esternaTitolo = on ? titolo : null
    esternaCambia('app', on, user)
    // l'app manda sempre il suo titolo (programma – riga): niente titolo parlato sopra
    if (on) spoken.esternaAppTitle()
  },
  onTitle: (titolo) => {
    esternaTitolo = titolo
    setNowPlaying({ artist: '', title: titolo, duration: 0, at: Date.now(), source: 'esterna' })
  },
  onChange: (st) => relay.setEsterna(st),
  // audio dell'app in WebRTC: a Liquidsoap sulla 41050, ritorno in cuffia da Liquidsoap sulla 41060 (rete interna)
  rtc: APP_PASSWORD
    ? {
        factory: weriftFactory({ ...rtcOptions, opus: OPUS_APP, rinvio: true }),
        codec,
        sendAudio: (pkt) => appSockets?.sendVoice(pkt)
      }
    : undefined,
  onAudio: (on) => collegamentoEsterna.collegata(on),
  // player dell'app: il titolo subito, il registro (SIAE) dopo 30 secondi suonati
  onBranoInizio: (b) => setNowPlaying({ artist: b.artist, title: b.title, duration: b.duration, at: Date.now(), source: 'esterna' }),
  onBranoSuonato: (b) => void playLog.add({ at: b.at, source: 'esterna', id: '', title: b.title, artist: b.artist, duration: b.duration }),
  avvisa: (t) => void notifier.send(t)
})
const appSockets = APP_PASSWORD ? voiceSockets({ host: VOICE_HOST, port: 41050 }, 41060, (pkt) => appEsterna.ritornoRtc(pkt)) : null


// ---------- titolo parlato: cosa va come titolo quando non suona nessun brano (vedi titoloParlato.ts) ----------
const currentProgram = (now = Date.now()): ReturnType<Programs['list']>[number] | null =>
  programs.list().find((x) => activeSlot(x.slots, new Date(now))) ?? null
const spokenText = new SpokenText()
const spokenNow = (): SpokenSong => {
  const prog = currentProgram()
  return spokenTitle({
    program: prog ? { id: prog.id, title: prog.title, author: prog.author } : null,
    text: spokenText.get(prog?.id ?? null),
    radioName: env('NOME_RADIO', 'Radio'),
    slogan: env('DESCRIZIONE_RADIO')
  })
}
/** Il titolo di quando si parla nel player e nelle app (senza ripetere quello già mostrato). */
function mostraParlato(s: SpokenSong = spokenNow()): void {
  const cur = nowPlaying.current()
  if (!s.title || (cur && cur.artist === s.artist && cur.title === s.title)) return
  setNowPlaying({ artist: s.artist, title: s.title, duration: 0, at: Date.now(), source: 'parlato' })
}
// annunci della diretta autonoma e della riserva: titolo di quando si parla, come in regia
auto.titoloAnnuncio = spokenNow
const spoken = new SpokenTitles({
  compute: spokenNow,
  send: async (target: SpokenTarget, s) => {
    const r = await fetch(`${LIQUIDSOAP}/${target === 'esterna' ? 'metadata_esterna' : 'metadata'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artist: s.artist, title: s.title }),
      signal: AbortSignal.timeout(5000)
    }).catch(() => null)
    if (r?.ok) console.log(`[titolo parlato] ${target}: ${s.artist ? `${s.artist} - ` : ''}${s.title}`)
    if (r?.ok && target === 'studio') lastMetadata = { artist: s.artist, title: s.title, at: new Date().toISOString() }
    return !!r?.ok
  },
  show: (s) => mostraParlato(s)
})
const spokenContext = (): Parameters<SpokenTitles['tick']>[0] => {
  const cur = nowPlaying.current()
  return {
    now: Date.now(),
    autonoma: auto.state().active,
    studio: alarms.status().studioConnected,
    // brano riconosciuto in un'esterna: finché suona resta il suo titolo
    recognizedUntil: cur && cur.source === 'esterna' && cur.duration > 0 ? cur.at + cur.duration * 1000 : 0
  }
}
const spokenTick = (): void => void spoken.tick(spokenContext()).catch(() => {})
// ogni 5 secondi: cambio di programma, brano riconosciuto finito, esterna senza titolo
setInterval(spokenTick, 5000).unref()
// gli annunci non vanno nel registro, ma chiudono il brano di prima
auto.onPlay = (t) => {
  if (!t.id.startsWith('.annunci/')) return playLog.begin({ source: 'autonoma', id: t.id, title: t.title, artist: t.artist, duration: t.duration })
  playLog.end()
  // con un'esterna sopra la autonoma non si sente
  if (esternaSince === null) mostraParlato()
}
// ---------- riconoscimento dei brani nelle dirette esterne ----------

const fpStore = new FpStore(join(DATA_DIR, 'impronte'))
const unknowns = new UnknownStore(join(DATA_DIR, 'sconosciuti'), fpStore.index)
let lastUnknownAlert = 0

/** Etichetta un brano sconosciuto (dal pannello o dal bot Telegram). */
function labelUnknown(id: string, label: UnknownLabel, by: string): void {
  const had = unknowns.get(id)?.label
  const u = unknowns.setLabel(id, label)
  // la prima volta: nel registro vanno tutti i passaggi già sentiti
  if (!had && u.label) {
    for (const at of u.heard) {
      playLog.add({ at, source: 'esterna', id: u.id, title: u.label.title, artist: u.label.artist, duration: u.seconds, composer: u.label.composer, publisher: u.label.publisher })
    }
  }
  console.log(`[riconoscimento] ${by} ha etichettato ${id}: ${u.label?.artist} - ${u.label?.title}`)
}
function discardUnknown(id: string, by: string): void {
  unknowns.discard(id)
  console.log(`[riconoscimento] ${by} ha scartato ${id}`)
}

/** Sezioni del menu del bot Telegram (solo lettura). */
function botSections(): Section[] {
  const n = (x: number): string => (Math.round(x * 10) / 10).toLocaleString('it-IT')
  const hm = (t: number | string): string => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  return [
    {
      key: 'onda',
      label: '📻 In onda',
      render: async () => {
        const ls = (await fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
          .then((r) => r.json())
          .catch(() => null)) as { studio?: boolean; esterna?: boolean; app_onda?: boolean; autonoma?: boolean; voce?: [string, boolean][] } | null
        const st = alarms.status()
        const lines: string[] = []
        if (!ls) lines.push('⚠️ Il mixer del ponte non risponde.')
        else if (ls.app_onda) lines.push(`📡 In onda: diretta esterna con Radio Esterna (${appEsterna.status().user ?? '?'}): ${appEsterna.titolo()}`)
        else if (ls.esterna) lines.push('📡 In onda: diretta esterna')
        else if (ls.autonoma) lines.push('🤖 In onda: diretta autonoma')
        else if (ls.studio) lines.push('🎚 In onda: regia dello studio')
        else lines.push('🆘 In onda: flusso di emergenza (musica casuale dalla libreria)')
        const voices = (ls?.voce ?? []).filter(([, on]) => on).map(([name]) => name)
        if (voices.length) lines.push(`🎙 Voci in onda dal pannello: ${voices.join(', ')}`)
        const cur = nowPlaying.current()
        if (cur) lines.push(`🎵 ${cur.artist ? `${cur.artist} - ` : ''}${cur.title} (dalle ${hm(cur.at)})`)
        lines.push(`Regia ${st.studioConnected ? 'collegata' : 'non collegata'} al ponte.`)
        if (st.alarms.length) lines.push('', '🚨 Allarmi attivi:', ...st.alarms.map((a) => `• ${a.message} (dalle ${hm(a.since)})`))
        else lines.push('Nessun allarme attivo.')
        return lines.join('\n')
      }
    },
    {
      key: 'ascoltatori',
      label: '🎧 Ascoltatori',
      render: () => {
        const now = listenerLog.latest()
        const lines: string[] = []
        if (now && Date.now() - now.t < 5 * 60_000) {
          lines.push(`🎧 Adesso: ${now.a + (now.b ?? 0)}${now.b === null ? '' : ` (${now.a} sul principale, ${now.b} sul secondario)`}`)
        } else lines.push('🎧 Adesso: non disponibile')
        for (const kind of ['giorno', 'settimana'] as const) {
          const p = period(kind, '')
          const r = report(listenerLog.read(p.from, p.to), p.from, p.to, p.step, programs.list())
          const peakAt = r.peakAt ? ` alle ${kind === 'giorno' ? hm(r.peakAt) : new Date(r.peakAt).toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''
          lines.push('', kind === 'giorno' ? 'Oggi:' : 'Questa settimana:', `picco ${r.peak}${peakAt}, media ${n(r.avg)}, ${n(r.hours)} ore di ascolto`)
        }
        return lines.join('\n')
      }
    },
    {
      key: 'puntate',
      label: '🎙 Puntate',
      render: () => {
        const titles = new Map(programs.list().map((p) => [p.id, p.title]))
        const eps = programs.episodes()
        const rec = eps.filter((e) => e.status === 'registrazione')
        const drafts = eps.filter((e) => e.status === 'bozza')
        const lines: string[] = []
        if (rec.length) lines.push('🔴 In registrazione:', ...rec.map((e) => `• ${titles.get(e.programId) ?? e.programId} (dalle ${hm(e.recordedFrom)})`), '')
        if (drafts.length) {
          lines.push('📝 Bozze da pubblicare (dal pannello):')
          for (const e of drafts.slice(-15)) lines.push(`• ${titles.get(e.programId) ?? e.programId}: ${e.title} (${Math.round(e.length / 60)} min)`)
        } else lines.push('Nessuna puntata da pubblicare.')
        return lines.join('\n')
      }
    }
  ]
}

// revisione delle puntate da Telegram (vedi revisioneTelegram.ts): si crea più sotto, dopo i programmi
let revisione: RevisioneTelegram | null = null
const revisioneBot: BotExtension = {
  callback: (data, ctx) => (revisione ? revisione.callback(data, ctx) : Promise.resolve(false)),
  reply: (to, text, ctx) => (revisione ? revisione.reply(to, text, ctx) : Promise.resolve(false))
}

// bot Telegram per etichettare (diverso da quello degli allarmi)
let labelBot: LabelBot | null = null
if (env('TELEGRAM_ETICHETTE_TOKEN') && env('TELEGRAM_ETICHETTE_CHAT_ID')) {
  labelBot = new LabelBot({
    token: env('TELEGRAM_ETICHETTE_TOKEN'),
    chatId: env('TELEGRAM_ETICHETTE_CHAT_ID'),
    stateFile: join(DATA_DIR, 'telegram-etichette.json'),
    stationName: env('NOME_RADIO', 'Radio'),
    get: (id) => unknowns.get(id),
    pending: () => unknowns.list().filter((u) => !u.label),
    labelled: () => unknowns.list().filter((u) => u.label),
    // eventi e rotazione della regia: chi è nella chat li comanda come dal pannello
    sections: [...botSections(), ...eventSections((cmd, by) => relay.command(cmd, by))],
    clipFile: (id) => unknowns.clipFile(id),
    label: labelUnknown,
    discard: discardUnknown,
    extensions: [revisioneBot]
  })
  labelBot.start()
}

const esterne = new EsterneRecognition({
  fp: fpStore,
  unknowns,
  playLog,
  url: env('RICONOSCIMENTO_AUDIO_URL', 'http://liquidsoap:8093/programma'),
  pausa: () => appEsterna.playerAttivo(),
  onUnknown: (n, u) => {
    // con il bot delle etichette arriva subito l'audio da etichettare
    if (labelBot) {
      labelBot.sendUnknown(u).catch((e: unknown) => console.error(`[telegram] invio non riuscito: ${e instanceof Error ? e.message : String(e)}`))
      return
    }
    // altrimenti un avviso ogni tanto, non a ogni brano
    if (Date.now() - lastUnknownAlert < 30 * 60_000) return
    lastUnknownAlert = Date.now()
    void notifier.send(`🎵 Diretta esterna: ${n} ${n === 1 ? 'brano sconosciuto' : 'brani sconosciuti'} da etichettare nel pannello (Brani sconosciuti).`)
  }
})
const riconoscimentoAttivo = env('RICONOSCIMENTO', 'si') !== 'no'
// se il controllo riparte durante un'esterna, si riprende l'ascolto; regia ed esterna già collegate
// non sono "scollegate" (Liquidsoap avvisa solo dei cambiamenti)
setTimeout(() => {
  void fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.json() as Promise<{ studio?: boolean; esterna?: boolean; app?: boolean; stereotool?: string }>)
    .then((st) => {
      alarms.sync(!!st?.studio, !!st?.esterna)
      // app Radio Esterna: dopo un riavvio del controllo torna fuori onda (si rientra con IN ONDA)
      if (st) appEsterna.sync(!!st.app)
      if (st) collegamentoEsterna.collegata(!!st.app)
      if (st) collegamentoStudio.collegata(!!st.studio)
      // Stereo Tool non partito prima del riavvio del controllo: l'allarme torna aperto
      if (st?.stereotool && st.stereotool !== 'attivo' && st.stereotool !== 'spento') alarms.onEvent('stereotool_errore', st.stereotool)
      // anche la diretta esterna in corso torna "live" per /api/nowplaying
      if (st?.esterna) esternaSince ??= Date.now()
      if (st?.esterna) esterneInOnda.cambia('butt', true, null)
      if (st?.esterna) storicoEsterne.inizio()
      // esterna già in onda: non si sa se l'app manda il titolo, quindi non lo si copre
      if (st?.esterna) {
        spoken.esternaConnected(Date.now())
        spoken.esternaAppTitle()
      }
      if (riconoscimentoAttivo) esterne.setActive(!!st?.esterna)
      // esterna già in onda alla ripartenza del controllo: si ricomincia a registrarla
      if (st?.esterna) recorder?.setEsterna(true)
    })
    .catch(() => {})
}, 4000)

// all'avvio la diretta autonoma è ferma: se Liquidsoap era rimasto acceso la spegniamo
setTimeout(() => void lqPost('/autonoma', { on: false }), 3000)

// mixer riavviato da solo (impostazioni audio, preset di Stereo Tool, crash): ogni 10 secondi si confronta lo stato
// di Liquidsoap con quello del controllo e si rimette in onda quello che c'era (vedi controlloMixer.ts)
const controlloMixer = new ControlloMixer({
  leggi: () =>
    fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? (r.json() as Promise<StatoMixer>) : null))
      .catch(() => null),
  controllo: () => {
    const app = appEsterna.onda()
    return {
      autonoma: auto.state().active,
      voci: voiceSlots.filter((v) => v.hub.inOnda()).map((v) => v.name),
      app: app.inOnda,
      appDavvero: app.davvero
    }
  },
  riaccendiAutonoma: async () => {
    // il brano che suonava è finito con il mixer
    playLog.end(['autonoma'])
    return auto.mixerRiavviato()
  },
  riprendiAutonoma: () => auto.riprendi(),
  rifornisciAutonoma: () => {
    playLog.end(['autonoma'])
    return auto.rifornisci()
  },
  voce: (name) => voiceSlots.find((v) => v.name === name)?.hub.riallinea() ?? Promise.resolve(true),
  app: () => appEsterna.riallinea(),
  allarme: (text) => alarms.mixerRiavviato(text),
  log: (text) => console.warn(text)
})
// dopo i comandi di avvio qui sopra (voci e diretta autonoma spente)
setTimeout(() => controlloMixer.avvia(), 15_000).unref()
const rescan = (): void =>
  void library
    .scan()
    .then((n) => {
      console.log(`[autonoma] libreria del server: ${n} brani`)
      relay.setAuto(auto.state())
    })
    .catch((e: unknown) => console.error(`[autonoma] scansione: ${e instanceof Error ? e.message : String(e)}`))
rescan()
setInterval(rescan, 30 * 60_000)
/** Canzoni caricate dalla pagina Musica: poco dopo l'ultima le conosce anche la musica di riserva. */
let rescanPresto: ReturnType<typeof setTimeout> | null = null
const rescanDopoCaricamento = (): void => {
  if (rescanPresto) clearTimeout(rescanPresto)
  rescanPresto = setTimeout(rescan, 10_000)
}

// ---------- programmi e puntate on demand ----------

const programs = new Programs(join(DATA_DIR, 'programmi'))
// registrazioni intere delle puntate pubblicate: si tengono 14 giorni, poi si cancellano (vedi Programs.tieniIntera)
const pulisciIntere = (): void => {
  try {
    const n = programs.pulisciIntere()
    if (n) console.log(`[puntate] cancellate ${n} registrazioni intere più vecchie di 14 giorni`)
  } catch (e) {
    console.log(`[puntate] pulizia delle registrazioni intere non riuscita: ${e instanceof Error ? e.message : String(e)}`)
  }
}
pulisciIntere()
setInterval(pulisciIntere, 6 * 3600_000).unref()

// collegamenti della regia dello studio: a fine programma dicono se la registrazione del ponte è completa
const collegamentoStudio = new CollegamentoStudio(join(DATA_DIR, 'collegamento-studio.json'))
collegamentoStudio.avvio()
// Stereo Tool sulle registrazioni della regia, ultimo passaggio prima della pubblicazione
configuraElaborazione({
  elabora: (input, output, from, to) =>
    elaboraConStereoTool(input, output, from, to, {
      dir: env('STEREOTOOL_CARTELLA', '/stereotool'),
      key: impostazioni.valore('STEREOTOOL_CHIAVE') ?? '',
      bitrate: env('PUNTATE_BITRATE', '128k')
    }),
  avvisa: (text) => void notifier.send(text)
})
// puntate arrivate da fuori (importate da AzuraCast o caricate dal pannello): anche loro in Stereo Tool, da sole
const elaboraPuntate = new ElaboraPuntate({
  programs,
  elabora: (input, output, from, to) =>
    elaboraConStereoTool(input, output, from, to, {
      dir: env('STEREOTOOL_CARTELLA', '/stereotool'),
      key: impostazioni.valore('STEREOTOOL_CHIAVE') ?? '',
      bitrate: env('PUNTATE_BITRATE', '128k')
    }),
  mancante: () => stereoToolMancante(env('STEREOTOOL_CARTELLA', '/stereotool')),
  avvisa: (text) => void notifier.send(text),
  noSpace: () => disk.check(DATA_DIR),
  log: (s) => console.log(s)
})
elaboraPuntate.avvio()
const publishDraft = (id: string, meta: { from: number; to: number; title: string; description: string }) => publishEpisode(programs, id, meta)
if (labelBot) {
  revisione = new RevisioneTelegram({
    bot: labelBot,
    programs,
    stateFile: join(DATA_DIR, 'telegram-revisione.json'),
    tmpDir: join(DATA_DIR, 'programmi'),
    publish: publishDraft
  })
}
/** Puntata da rivedere: avviso e, se c'è il bot, revisione da Telegram. */
function daRivedere(title: string, e: Parameters<RevisioneTelegram['invia']>[0]): void {
  void notifier.send(`🎙️ Puntata di "${title}" da rivedere${e.reason ? ` (${e.reason})` : ''}: dal pannello (Programmi e puntate)${revisione ? ' o qui sotto nel bot' : ''}.`)
  void revisione?.invia(e).catch(() => {})
}
const puntateRegia = new PuntateRegia({
  programs,
  studio: collegamentoStudio,
  publish: publishDraft,
  daRivedere: (e) => daRivedere(programs.get(e.programId)?.title ?? e.programId, e),
  seconds: mp3Seconds,
  esterna: (from, to) => storicoEsterne.cera(from, to)
})
// app Radio Esterna: stesse regole dei programmi dallo studio, con i collegamenti dell'app al posto della regia
const collegamentoEsterna = new CollegamentoStudio(join(DATA_DIR, 'collegamento-esterna.json'))
collegamentoEsterna.avvio()
const puntateEsterna = new PuntateRegia({
  programs,
  studio: collegamentoEsterna,
  chi: 'esterna',
  publish: publishDraft,
  daRivedere: (e) => daRivedere(programs.get(e.programId)?.title ?? e.programId, e),
  seconds: mp3Seconds,
  log: (s) => console.log(`[puntate esterna] ${s}`)
})

// ---------- annunci con la voce sintetica (solo quando trasmette il server) ----------

// gli MP3 vanno nella cartella della musica (la vede anche Liquidsoap), in una sottocartella nascosta
// che la libreria non legge; le voci scaricate stanno con i dati
const synth = new Synth({ voicesDir: join(DATA_DIR, 'voci'), outDir: join(MUSIC_DIR, '.annunci'), ffmpeg: 'ffmpeg', log: (riga) => console.log(riga) })
const announceStore = new AnnounceStore(join(DATA_DIR, 'annunci.json'))
/** true se adesso va in onda il server: diretta autonoma, oppure riserva (né regia né esterna). */
async function serverOnAir(): Promise<boolean> {
  if (auto.state().active) return true
  const ls = (await fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json())) as { studio?: boolean; esterna?: boolean; app_onda?: boolean; autonoma?: boolean }
  return !ls.studio && !ls.esterna && !ls.app_onda && !ls.autonoma
}
function announceContext() {
  const a = auto.state()
  const cur = nowPlaying.current()
  const next = a.active ? (a.prepared ?? a.queue[0] ?? null) : null
  return {
    track: cur ? { title: cur.title, artist: cur.artist } : null,
    nextTrack: next && next.artist !== 'Annuncio vocale' ? { title: next.title, artist: next.artist } : null,
    ...programContext(programs.list(), new Date())
  }
}
// annunci in preparazione adesso: una voce non si toglie mentre si sta usando (sintesi.ts non lo dice)
let speaking = 0
const speak = (...a: Parameters<Synth['speak']>): ReturnType<Synth['speak']> => {
  speaking++
  return synth.speak(...a).finally(() => speaking--)
}
/** Prove degli annunci: al massimo una ogni 5 secondi per utente (la voce usa molto processore). */
const lastTry = new Map<string, number>()
const MAX_TRY_TEXT = 3000

// ---------- ritardo vero di chi ascolta in HLS (vedi ritardoHls.ts) ----------
const ritardoHls = new RitardoHls(join(DATA_DIR, 'ritardo-hls.json'))
/** Secondi scelti a mano nelle impostazioni avanzate; null = misurato (normale). */
function ritardoManuale(): number | null {
  const v = env('RITARDO_HLS_SECONDI').trim()
  const n = Number(v)
  return v !== '' && Number.isFinite(n) && n >= 0 ? n : null
}
const statoRitardo = () => ritardoHls.stato(ritardoManuale())
/** Secondi di ritardo di chi ascolta in HLS, usati da annunci e titoli (0 con l'HLS spento). */
const ritardoAdesso = (): number => (HLS_ATTIVO ? statoRitardo().secondi : 0)

const announcer = new AnnounceScheduler({
  store: announceStore,
  speak: (text, voice) => speak(text, voice),
  onAir: serverOnAir,
  context: announceContext,
  stationName: env('NOME_RADIO', 'Radio'),
  folder: '.annunci',
  // scelta di cristian (07/12/2026): l'ora detta è giusta per chi ascolta in HLS
  anticipoSecondi: ritardoAdesso
})
auto.interject = (airsAt) => announcer.take(airsAt)
announcer.start()
let recorder: Recorder | null = null
if (env('REGISTRAZIONE_PUNTATE', 'si') !== 'no') {
  recorder = new Recorder({
    programs,
    url: env('PUNTATE_AUDIO_URL', 'http://liquidsoap:8093/programma'),
    bitrate: env('PUNTATE_BITRATE', '128k'),
    noSpace: () => disk.check(DATA_DIR),
    esterne: env('REGISTRA_ESTERNE', 'si') !== 'no',
    // programma scelto nell'app Radio Esterna: la registrazione dell'esterna va lì (19/12/2026)
    programmaEsterna: () => {
      const st = appEsterna.status()
      return st.inOnda ? st.programId : null
    },
    // registrazione partita, non partita, senza audio, scartata: subito sul bot (scelta di cristian, 17/12/2026)
    avvisa: (text) => void notifier.send(text).catch(() => {}),
    onDraft: (e) => {
      // programma dallo studio: ci pensa la regia (pubblicazione diretta, sostituzione o revisione)
      if (puntateRegia.dopoRegistrazione(e)) return
      daRivedere(programs.get(e.programId)?.title ?? e.programId, e)
    }
  })
  recorder.start()
} else {
  // registrazioni interrotte da uno spegnimento improvviso: la durata si legge dal file
  void fixInterrupted(programs).catch(() => {})
}

// ---------- titolo in onda come AzuraCast ----------

const ICECAST_INTERNO = env('ICECAST_INTERNO', 'http://icecast:8000')
const MOUNT = env('ICECAST_MOUNT', '/radio.mp3')
let icecastCache = { at: 0, listeners: 0, online: true, reachable: false }
async function icecastStatus(fresh = false): Promise<{ listeners: number; online: boolean; reachable: boolean }> {
  if (!fresh && Date.now() - icecastCache.at < 15_000) return icecastCache
  const st = await fetch(`${ICECAST_INTERNO}/status-json.xsl`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.json())
    .catch(() => null)
  // Icecast non raggiungibile: si dice "in onda" (il ponte manda sempre qualcosa) e 0 ascoltatori
  icecastCache = { at: Date.now(), reachable: !!st, ...(st ? icecastListeners(st, MOUNT) : { listeners: 0, online: true }) }
  return icecastCache
}

/** Ascoltatori collegati adesso all'Icecast principale (nome del lettore e secondi); [] se non si legge. */
async function icecastClients(): Promise<{ ua: string; seconds: number }[]> {
  const pw = env('ICECAST_PASSWORD_ADMIN')
  if (!pw) return []
  const auth = Buffer.from(`admin:${pw}`).toString('base64')
  const xml = await fetch(`${ICECAST_INTERNO}/admin/listclients?mount=${encodeURIComponent(MOUNT)}`, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(3000) })
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '')
  return listClients(xml)
}
/** Bot collegati adesso all'Icecast principale (0 se l'elenco non si legge). */
const icecastBots = async (): Promise<number> => (await icecastClients()).filter((c) => isBot(c.ua)).length

// ---------- flusso HLS (vedi hls.ts) ----------

const HLS_ATTIVO = env('HLS', 'si') !== 'no'
const HLS_DIR = env('HLS_CARTELLA', '/hls')
const hlsListeners = new HlsListeners()
const oreHls = new OreDeiPezzi(HLS_DIR)

/** Playlist HLS: /hls/<stazione>/live.m3u8 e quelle delle tre qualità (i pezzi audio li manda Caddy). */
async function handleHls(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith('/hls/') || (req.method !== 'GET' && req.method !== 'HEAD')) return false
  const cors = { 'Access-Control-Allow-Origin': '*' }
  const name = HLS_ATTIVO ? hlsPlaylistName(url.pathname, programs.settings().station) : null
  const letta = name ? await readHlsPlaylist(HLS_DIR, name) : null
  if (!name || letta === null) return json(res, 404, { error: 'flusso HLS non disponibile' }, cors), true
  // l'ora di ogni pezzo: così il player sa quanto è indietro (ritardoHls.ts)
  const body = isVariantPlaylist(name) ? distanzaDallaDiretta(oreHls.aggiungi(letta)) : letta
  if (isVariantPlaylist(name)) {
    hlsListeners.hit(clientIp(req), String(req.headers['user-agent'] ?? ''))
    hlsSessions.hit(clientIp(req), String(req.headers['user-agent'] ?? ''), Date.now(), hlsQuality(name))
  }
  res.writeHead(200, { ...cors, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache', 'Content-Length': Buffer.byteLength(body) })
  res.end(req.method === 'HEAD' ? undefined : body)
  return true
}

// ---------- statistiche degli ascoltatori (ogni minuto, storico di un anno) ----------

const listenerLog = new ListenerLog(join(DATA_DIR, 'ascoltatori'))
const secondaryIcecast: SecondaryConfig = {
  host: env('ICECAST_ESTERNO_HOST'),
  port: num('ICECAST_ESTERNO_PORTA', 8000),
  mount: env('ICECAST_ESTERNO_MOUNT', '/radio.mp3'),
  adminUser: env('ICECAST_ESTERNO_ADMIN_UTENTE', 'admin'),
  adminPassword: env('ICECAST_ESTERNO_ADMIN_PASSWORD'),
  https: env('ICECAST_ESTERNO_HTTPS', 'no') === 'si'
}
let secondaryWarned = false
async function sampleListeners(): Promise<void> {
  const ice = await icecastStatus(true)
  // senza l'Icecast principale non si scrive nulla: meglio un buco che uno zero falso
  if (!ice.reachable) return
  const b = await readSecondary(secondaryIcecast)
  if (secondaryIcecast.host && b === null && !secondaryWarned) {
    secondaryWarned = true
    console.log('[ascoltatori] Icecast secondario non leggibile: pagina status-json.xsl chiusa? Imposta ICECAST_ESTERNO_ADMIN_PASSWORD')
  }
  // "principale" = il server della radio: Icecast principale più gli ascoltatori HLS (cristian: bastano i totali)
  // i bot (programmi automatici) non sono ascoltatori: si tolgono (HLS li scarta già da sé)
  const bots = Math.min(ice.listeners, await icecastBots())
  listenerLog.add({ t: Date.now(), a: ice.listeners - bots + (HLS_ATTIVO ? hlsListeners.count() : 0), b })
}
setInterval(() => void sampleListeners().catch(() => {}), 60_000)
setTimeout(() => void sampleListeners().catch(() => {}), 10_000)
listenerLog.prune()
setInterval(() => listenerLog.prune(), 24 * 3600_000)

// ---------- dettagli sugli ascoltatori: luogo, app, durata, flusso, nuovi e abituali (ascoltatoriDettagli.ts) ----------

const positions = new Positions(join(DATA_DIR, 'posizione'))
void positions.start().catch(() => {})
// il database delle posizioni esce una volta al mese: si controlla ogni giorno se è vecchio
setInterval(() => void positions.start().catch(() => {}), 24 * 3600_000)
const sessionRecorder = new SessionRecorder(join(DATA_DIR, 'ascoltatori-dettagli'), (ip) => positions.lookup(ip))
const hlsSessions = new HlsSessions()
const episodeSessions = new EpisodeSessions()
const caddyTail = new CaddyTail(env('CARTELLA_ASCOLTI', '/ascolti'), join(DATA_DIR, 'ascoltatori-dettagli', 'registro-caddy.json'))
function collectSessions(all = false): void {
  for (const s of hlsSessions.finished(Date.now(), all)) sessionRecorder.record(s)
  for (const s of episodeSessions.finished(Date.now(), all)) sessionRecorder.record(s)
  for (const { line, stream } of caddyTail.read()) {
    const s = sessionFromCaddy(line, stream)
    if (s) sessionRecorder.record(s)
  }
  sessionRecorder.visitors.save()
}
setInterval(() => {
  try {
    collectSessions()
  } catch (e) {
    console.log(`[ascoltatori] dettagli non registrati: ${(e as Error).message}`)
  }
}, 30_000)
setInterval(() => {
  sessionRecorder.log.prune()
  sessionRecorder.visitors.prune()
}, 24 * 3600_000)

function listenerData(url: URL): ExportData & { now: ReturnType<typeof listenerLog.latest>; secondary: boolean; posizioni: boolean } {
  const kind = parsePeriodo(url.searchParams.get('periodo'))
  const p = period(kind, url.searchParams.get('data') ?? '')
  return {
    radio: env('NOME_RADIO', 'Radio'),
    periodo: kind,
    from: p.from,
    to: p.to,
    now: listenerLog.latest(),
    secondary: !!secondaryIcecast.host,
    posizioni: positions.ready,
    report: report(listenerLog.read(p.from, p.to), p.from, p.to, p.step, programs.list()),
    details: details(sessionRecorder.log.read(p.from, p.to), sessionRecorder.log.firstDay())
  }
}

/** Chi sta ascoltando adesso (diretta o puntata) e quanti per flusso. */
async function listenersNow(): Promise<{ rows: ReturnType<typeof liveRows>; byStream: ReturnType<typeof liveByStream> }> {
  const rows = liveRows({
    hls: HLS_ATTIVO ? hlsSessions.current() : [],
    mp3: await icecastClients(),
    episodes: episodeSessions.current(),
    locate: (ip) => positions.lookup(ip)
  })
  const last = listenerLog.latest()
  return { rows, byStream: liveByStream(rows, secondaryIcecast.host ? (last?.b ?? null) : null) }
}

/** Risposta di /api/ascoltatori: come prima (compatibile con le regie vecchie) più "dettagli" e "adesso". */
async function listenerReport(url: URL): Promise<Record<string, unknown>> {
  const x = listenerData(url)
  return { now: x.now, secondary: x.secondary, periodo: x.periodo, ...x.report, dettagli: x.details, posizioni: x.posizioni, adesso: await listenersNow() }
}

/** File Excel o PDF delle statistiche del periodo. */
async function sendListenerExport(res: ServerResponse, url: URL): Promise<void> {
  const x = listenerData(url)
  const pdf = url.searchParams.get('formato') === 'pdf'
  const body = pdf ? await buildPdf(x) : buildExcel(x)
  res.writeHead(200, {
    'Content-Type': pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${fileName(x.periodo, x.from, pdf ? 'pdf' : 'xlsx')}"`,
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

/** Playlist con l'indirizzo dell'ascolto (API e vecchi indirizzi /public/ di AzuraCast). */
function sendPlaylist(res: ServerResponse, formato: 'm3u' | 'pls', st: string, name: string): void {
  res.writeHead(200, {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
    'Content-Type': formato === 'm3u' ? 'audio/x-mpegurl' : 'audio/x-scpls',
    'Content-Disposition': `attachment; filename="${st}.${formato}"`
  })
  res.end(playlistText(formato, name, LISTEN_URL))
}

/** Vecchi indirizzi delle pagine pubbliche di AzuraCast (vedi paginePubblicheAzuracast.ts). */
async function handleAzuracastPublic(res: ServerResponse, path: string): Promise<boolean> {
  const st = programs.settings().station
  const a = azuracastPublic(path, st)
  if (!a) return false
  if (a.tipo === 'playlist') return sendPlaylist(res, a.formato, st, env('NOME_RADIO', 'Radio')), true
  if (a.tipo === 'vai') {
    res.writeHead(302, { Location: a.dove, 'Cache-Control': 'no-cache' })
    return res.end(), true
  }
  // riquadro da mettere negli altri siti: il player pubblico, che qui (solo qui) si può incorniciare
  const data = await readFile(join(PANEL_DIR, 'player.html')).catch(() => null)
  if (!data) return false
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob: https: http:; frame-ancestors *"
  })
  res.end(data)
  return true
}

/** Titolo in onda nel formato di AzuraCast, con gli indirizzi visti da chi chiede. */
async function nowPlayingData(req: IncomingMessage): Promise<Record<string, unknown>> {
  const st = programs.settings().station
  const base = `${tls || viaHttps(req) ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`
  const ice = await icecastStatus()
  const now = Date.now()
  const prog = programs.list().find((x) => activeSlot(x.slots, new Date(now)))
  const progArt = prog?.art ? `${base}/api/station/${st}/public/podcast/${prog.id}/art-${prog.artUpdatedAt}.jpg` : ''
  const data = apiNowPlaying(nowPlaying, {
    base,
    station: st,
    name: env('NOME_RADIO', 'Radio'),
    description: env('DESCRIZIONE_RADIO'),
    listenUrl: LISTEN_URL,
    mount: MOUNT,
    bitrate: num('ICECAST_BITRATE', 128),
    listeners: ice.listeners,
    hls: HLS_ATTIVO ? { url: `${base}/hls/${st}/live.m3u8`, listeners: hlsListeners.count() } : null,
    online: ice.online,
    live: { isLive: esternaSince !== null, streamer: esternaSince !== null ? (esternaTitolo ?? esternaDj ?? prog?.title ?? 'Diretta esterna') : '', since: esternaSince },
    art: progArt || (logoFile() ? `${base}/api/logo` : ''),
    songArt: (s) => {
      const key = covers.ready(s.artist, s.title)
      return key ? `${base}/api/copertina/${key}.jpg` : ''
    },
    now
  })
  return data
}

/** Righe "api sconosciuta" nel registro: chiunque può farle scrivere, quindi al massimo 30 al minuto. */
const logSconosciute = new Frequenza(30, 60_000)
/** Titolo in onda in diretta (SSE): collegamenti aperti insieme, in tutto e per indirizzo. */
const MAX_SSE = 2000
let sseAperti = 0
const sseIp = new PerIndirizzo(20)

/**
 * Altri indirizzi pubblici di AzuraCast che un'app può usare (vedi paginePubblicheAzuracast.ts): elenco e dati della
 * stazione, copertina in onda, palinsesto, stato e ora del server, titolo in onda in diretta (Server-Sent Events).
 */
async function handleAzuracastApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  const p = url.pathname
  const st = programs.settings().station
  const isStation = (x: string): boolean => x === st || x === '1'
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' }
  if (p === '/api/status') return json(res, 200, { online: true, timestamp: Math.floor(Date.now() / 1000) }, cors), true
  if (p === '/api/time') {
    const d = new Date()
    return json(res, 200, { timestamp: Math.floor(d.getTime() / 1000), utc_datetime: d.toISOString().replace('T', ' ').slice(0, 19), utc_date: d.toISOString().slice(0, 10), utc_time: d.toISOString().slice(11, 19), utc_json: d.toISOString() }, cors), true
  }
  if (p === '/api/stations') return json(res, 200, [(await nowPlayingData(req)).station], cors), true
  let m = /^\/api\/station\/([^/]+)$/.exec(p)
  if (m) {
    if (!isStation(m[1])) return json(res, 404, { error: 'stazione non trovata' }, cors), true
    return json(res, 200, (await nowPlayingData(req)).station, cors), true
  }
  m = /^\/api\/station\/([^/]+)\/schedule$/.exec(p)
  if (m) {
    if (!isStation(m[1])) return json(res, 404, { error: 'stazione non trovata' }, cors), true
    return json(res, 200, apiSchedule(programs.list(), new Date(), Math.min(30, Math.max(1, Number(url.searchParams.get('days')) || 7))), cors), true
  }
  m = /^\/api\/nowplaying\/([^/]+)\/art(?:\/[^/]*)?$/.exec(p)
  if (m) {
    if (!isStation(m[1])) return json(res, 404, { error: 'stazione non trovata' }, cors), true
    const np = (await nowPlayingData(req)) as { now_playing?: { song?: { art?: string } } | null }
    const art = np.now_playing?.song?.art
    if (!art) return json(res, 404, { error: 'nessuna copertina' }, cors), true
    res.writeHead(302, { ...cors, Location: art })
    return res.end(), true
  }
  if (p === '/api/live/nowplaying/sse') {
    // come AzuraCast: ?cf_connect={"subs":{"station:<nome breve>":{}}}
    let channel = `station:${st}`
    try {
      const subs = Object.keys((JSON.parse(url.searchParams.get('cf_connect') ?? '{}') as { subs?: Record<string, unknown> }).subs ?? {})
      const asked = subs.find((x) => isStation(x.replace(/^station:/, '')))
      if (subs.length && !asked) return json(res, 404, { error: 'stazione non trovata' }, cors), true
      if (asked) channel = asked
    } catch {
      return json(res, 400, { error: 'cf_connect non valido' }, cors), true
    }
    // collegamenti aperti insieme: tutti e per indirizzo (audit del 07/12/2026: ognuno costa un controllo ogni 10 s)
    const ip = indirizzoLimite(clientIp(req))
    if (sseAperti >= MAX_SSE || !sseIp.prendi(ip)) return json(res, 503, { error: 'troppi collegamenti: riprova più tardi' }, { ...cors, 'Retry-After': '60' }), true
    sseAperti++
    let chiuso = false
    req.on('close', () => {
      chiuso = true
      sseAperti--
      sseIp.togli(ip)
    })
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' })
    let last = ''
    let first = true
    let quiet = 0
    const send = async (): Promise<void> => {
      const np = await nowPlayingData(req)
      const key = JSON.stringify([(np.now_playing as { sh_id?: number } | null)?.sh_id, np.listeners, np.live])
      if (first || key !== last) {
        res.write(sseMessage(channel, np, first))
        first = false
        last = key
        quiet = 0
      } else if (++quiet >= 3) {
        // ogni 30 secondi senza novità un messaggio vuoto, così il collegamento resta aperto
        res.write('data: {}\n\n')
        quiet = 0
      }
    }
    await send()
    // chi se ne va durante il primo invio (Icecast lento) ha già chiuso: senza questo controllo il timer
    // resterebbe acceso per sempre (l'evento 'close' è già passato)
    if (chiuso) return true
    const t = setInterval(() => void send().catch(() => res.destroy()), 10_000)
    req.on('close', () => clearInterval(t))
    return true
  }
  return false
}

async function handleNowPlaying(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname
  const st = programs.settings().station
  const isStation = (s: string): boolean => s === st || s === '1'
  const m = /^\/api\/(?:nowplaying(?:\/([^/]+))?|nowplaying_static\/([^/]+)\.json|station\/([^/]+)\/playlist\.(m3u|pls)|logo|copertina\/([0-9a-f]{32})\.jpg)$/.exec(p)
  if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) return false
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' }
  if (m[5]) {
    const img = await readFile(covers.file(m[5])).catch(() => null)
    if (!img || !isImage(img)) return json(res, 404, { error: 'nessuna copertina' }, cors), true
    res.writeHead(200, { ...cors, 'Content-Type': img[0] === 0xff ? 'image/jpeg' : 'image/png', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' })
    res.end(img)
    return true
  }
  if (p === '/api/logo') {
    const f = logoFile()
    if (!f) return json(res, 404, { error: 'nessun logo' }), true
    res.writeHead(200, { ...cors, 'Content-Type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=600' })
    pipeline(createReadStream(f), res).catch(() => res.destroy())
    return true
  }
  if (m[3]) {
    if (!isStation(m[3])) return json(res, 404, { error: 'stazione non trovata' }), true
    const name = env('NOME_RADIO', 'Radio')
    sendPlaylist(res, m[4] === 'm3u' ? 'm3u' : 'pls', st, name)
    return true
  }
  const which = m[1] ?? m[2]
  if (which !== undefined && !isStation(which)) return json(res, 404, { error: 'stazione non trovata' }, cors), true
  const data = await nowPlayingData(req)
  json(res, 200, p === '/api/nowplaying' ? [data] : data, cors)
  return true
}

// ---------- dirette video (YouTube, Facebook) ----------

const LOGO_FILES = { png: join(DATA_DIR, 'logo-video.png'), jpg: join(DATA_DIR, 'logo-video.jpg') }
const MAX_LOGO_BYTES = 5 * 1024 * 1024
const logoFile = (): string | null => (existsSync(LOGO_FILES.png) ? LOGO_FILES.png : existsSync(LOGO_FILES.jpg) ? LOGO_FILES.jpg : null)
// player pubblico installabile come app: icone fatte dal logo della radio (installabile.ts)
const iconeApp = new IconeApp({ logo: logoFile, cartella: join(DATA_DIR, 'icone-app'), pannello: PANEL_DIR, log: (t) => console.log(t) })

/** Manifest e icone dell'app del player (pubblici, come il player). */
async function handleApp(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (path === '/manifest.webmanifest') {
    const m = manifest(env('NOME_RADIO', 'Radio'), env('DESCRIZIONE_RADIO'), await iconeApp.versione())
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(m))
    return true
  }
  const nome = nomeIcona(path)
  if (!nome) return false
  const png = await iconeApp.icona(nome)
  if (!png) return false
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' })
  res.end(req.method === 'HEAD' ? undefined : png)
  return true
}
let video: VideoLive | null = null
if (env('DIRETTE_VIDEO', 'si') !== 'no') {
  video = new VideoLive({
    file: join(DATA_DIR, 'dirette-video.json'),
    logo: logoFile,
    audioUrl: env('VIDEO_AUDIO_URL', 'http://liquidsoap:8093/programma'),
    obsPort: num('VIDEO_OBS_PORTA', 9020),
    obsPassphrase: env('VIDEO_OBS_PASSPHRASE')
  })
  const v = video
  let last = ''
  v.onChange = (st) => {
    const line = `${st.state}${st.error ? `: ${st.error}` : ''}`
    if (line !== last) console.log(`[video] ${line}`)
    last = line
    relay.setVideo(st)
  }
  v.onAlert = (text) => void notifier.send(text)
  v.onLog = (line) => console.log(`[video] ffmpeg: ${line}`)
  relay.video = v
  relay.setVideo(v.status())
}

async function saveLogo(req: IncomingMessage): Promise<void> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length
    if (size > MAX_LOGO_BYTES) throw new Error('immagine troppo grande (massimo 5 MB)')
    chunks.push(c)
  }
  const data = Buffer.concat(chunks)
  const kind = data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    ? 'png'
    : data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
      ? 'jpg'
      : null
  if (!kind) throw new Error("l'immagine deve essere PNG o JPEG")
  const file = LOGO_FILES[kind]
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, file)
  await rm(kind === 'png' ? LOGO_FILES.jpg : LOGO_FILES.png, { force: true })
}

/** Nome di file sicuro per i brani caricati dal pannello. */
function safeName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? ''
  const ext = extname(base).toLowerCase()
  if (!AUDIO_EXT.has(ext)) return null
  const stem = base
    .slice(0, -ext.length)
    .replace(/[^\p{L}\p{N} ._()&'-]/gu, '_')
    .trim()
    .slice(0, 150)
  return stem ? `${stem}${ext}` : null
}

/** Percorso nella libreria per un brano della regia: "regia/<cartella>/<...>/<file>", senza "..". */
function studioPath(id: string): string | null {
  const parts = id.split('/')
  if (parts[0] !== 'regia' || parts.length < 2) return null
  if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || /[\\\0]/.test(p))) return null
  if (!AUDIO_EXT.has(extname(id).toLowerCase())) return null
  return join(MUSIC_DIR, ...parts)
}

/** Errore con il codice HTTP da rispondere (altrimenti 400). */
class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * Riceve il corpo della richiesta in un file provvisorio, al massimo `max` byte; restituisce i byte ricevuti.
 * Oltre il limite si risponde 413 col motivo (la richiesta non si distrugge, se no chi carica vede solo
 * "connessione interrotta"); il file provvisorio si toglie sempre in caso di errore.
 */
async function receiveFile(req: IncomingMessage, tmp: string, max: number, tooBig: string): Promise<number> {
  if (Number(req.headers['content-length']) > max) throw new HttpError(413, tooBig)
  let size = 0
  const limit = new Transform({
    transform(c: Buffer, _enc, cb) {
      size += c.length
      if (size > max) cb(new HttpError(413, tooBig))
      else cb(null, c)
    }
  })
  req.on('error', (e) => limit.destroy(e))
  // 4G caduto a metà: il file provvisorio non resta
  req.on('close', () => {
    if (!req.complete) limit.destroy(new Error('caricamento interrotto'))
  })
  req.pipe(limit)
  try {
    await pipeline(limit, createWriteStream(tmp))
  } catch (e) {
    req.unpipe(limit)
    req.resume()
    await rm(tmp, { force: true })
    throw e
  }
  return size
}

/** `nuovo`: un altro file con lo stesso nome non si sostituisce (vedi nomeLibero.ts). */
async function saveUpload(req: IncomingMessage, file: string, nuovo = false): Promise<string> {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true })
  // nome provvisorio unico: due caricamenti dello stesso file insieme non si mescolano
  const tmp = join(dir, `.${file.slice(dir.length + 1)}.${randomBytes(6).toString('hex')}.part`)
  const byte = await receiveFile(req, tmp, MAX_UPLOAD_BYTES, 'file troppo grande (massimo 300 MB)')
  const dest = nuovo ? await nomeLibero(file, byte) : file
  await rename(tmp, dest)
  return dest
}

/** Mette nella libreria un file appena ricevuto; se non si riesce il file si toglie (niente file orfani). */
async function addUploaded(file: string, meta?: Parameters<Library['addFile']>[1]): Promise<Awaited<ReturnType<Library['addFile']>>> {
  try {
    return await library.addFile(file, meta)
  } catch (e) {
    await rm(file, { force: true })
    throw e
  }
}

// ---------- utilità HTTP ----------

/** Con Caddy davanti (PROXY_FIDATO=si) l'indirizzo vero del browser è l'ultimo di X-Forwarded-For. */
const TRUST_PROXY = env('PROXY_FIDATO', 'no') === 'si'
function clientIp(req: IncomingMessage): string {
  const fwd = TRUST_PROXY ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : ''
  return fwd || req.socket.remoteAddress || ''
}
function viaHttps(req: IncomingMessage): boolean {
  return TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https'
}

function json(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const data = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data), ...extra })
  res.end(data)
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > limit) throw new Error('richiesta troppo grande')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const text = (await readBody(req, limit)).toString('utf8')
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

function authorized(req: IncomingMessage): boolean {
  const h = req.headers.authorization ?? ''
  const m = /^Bearer (.+)$/.exec(h)
  if (!m) return false
  return sameSecret(m[1], TOKEN)
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k !== name) continue
    try {
      return decodeURIComponent(v.join('='))
    } catch {
      return undefined // codifica non valida: come se il cookie non ci fosse
    }
  }
  return undefined
}

function sessionUser(req: IncomingMessage): PublicUser | null {
  return users.session(cookie(req, 'sessione'))
}

/** Le connessioni dal browser devono arrivare dalla pagina del pannello stesso. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

// troppi tentativi di accesso sbagliati dallo stesso indirizzo: pausa di un minuto
// (il tentativo si conta prima di leggere la richiesta, e si toglie se l'accesso riesce:
//  così tante richieste in parallelo non passano tutte il controllo)
const failedLogins = new Map<string, number[]>()
function recentAttempts(ip: string): number[] {
  const now = Date.now()
  const list = (failedLogins.get(ip) ?? []).filter((t) => now - t < 60_000)
  if (list.length) failedLogins.set(ip, list)
  else failedLogins.delete(ip)
  return list
}
/** Riserva un tentativo; restituisce null se ce ne sono già troppi, altrimenti la funzione per annullarlo. */
function reserveAttempt(indirizzo: string): (() => void) | null {
  // IPv6: si conta la rete /64 intera (audit del 07/12/2026), se no basterebbe cambiare indirizzo a ogni tentativo
  const ip = indirizzoLimite(indirizzo)
  const list = recentAttempts(ip)
  if (list.length >= 5) return null
  const t = Date.now()
  list.push(t)
  failedLogins.set(ip, list)
  return () => {
    const l = failedLogins.get(ip)
    const i = l ? l.indexOf(t) : -1
    if (i >= 0) l!.splice(i, 1)
    if (l && !l.length) failedLogins.delete(ip)
  }
}
// pulizia degli indirizzi che non tentano più
setInterval(() => {
  for (const ip of [...failedLogins.keys()]) recentAttempts(ip)
}, 60_000)

// WebSocket dei pannelli aperti con ogni sessione: all'uscita si chiudono
const panelSockets = new Map<string, Set<WebSocket>>()

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json'
}

/**
 * Indirizzi delle pagine (scelta di cristian, 16/11/2026): "/" è il player pubblico per gli ascoltatori,
 * "/dashboard" il pannello di gestione. I vecchi indirizzi portano alla pagina nuova.
 */
const PAGES: Record<string, string> = { '/': 'player.html', '/dashboard': 'index.html', '/dashboard/': 'index.html' }
const MOVED: Record<string, string> = { '/index.html': '/dashboard', '/ascolta.html': '/', '/player.html': '/' }

async function serveStatic(res: ServerResponse, path: string): Promise<boolean> {
  const moved = MOVED[path]
  if (moved) {
    res.writeHead(302, { Location: moved, 'Cache-Control': 'no-cache' })
    res.end()
    return true
  }
  const name = PAGES[path] ?? path.slice(1)
  if (!/^[\w.-]+$/.test(name)) return false
  const file = name === 'hls.light.min.js' ? HLS_JS : join(PANEL_DIR, name)
  const data = await readFile(file).catch(() => null)
  if (!data) return false
  res.writeHead(200, {
    'Content-Type': MIME[extname(name)] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    // media-src https: per l'ascolto della radio nella sala d'attesa degli ospiti
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; media-src 'self' blob: https: http:; frame-ancestors 'none'"
  })
  res.end(data)
  return true
}

/** Pagina Musica del server standalone e le sue richieste al motore (paginaMusica.ts). */
async function musica(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const me = sessionUser(req)
  const pagina = !url.pathname.startsWith('/api/')
  if (!me && pagina && req.method === 'GET') {
    res.writeHead(302, { Location: '/dashboard', 'Cache-Control': 'no-cache' })
    return void res.end()
  }
  if (!me) return json(res, 401, { error: 'accesso richiesto' })
  if (!can(me, 'impostazioni')) return json(res, 403, { error: 'non hai la funzione Impostazioni del server: chiedila a un amministratore' })
  if (pagina) {
    const f = req.method === 'GET' ? await filePagina(join(PANEL_DIR, 'musica'), url.pathname) : null
    if (!f) return json(res, 404, { error: 'non trovato' })
    res.writeHead(200, {
      'Content-Type': f.tipo,
      'Cache-Control': f.fisso ? 'private, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"
    })
    return void res.end(f.dati)
  }
  if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
  const percorso = percorsoMotore(req.method ?? '', url.pathname)
  if (!percorso) return json(res, 404, { error: 'non trovato' })
  await passaAlMotore(req, res, { base: MOTORE_WEB, token: TOKEN, percorso: percorso + url.search })
  if (percorso === '/carica' && res.statusCode === 200) rescanDopoCaricamento()
}

/** Guida d'uso: solo per chi è entrato nel pannello (gli altri tornano alla pagina di accesso). */
async function serveGuide(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (!sessionUser(req)) {
    res.writeHead(302, { Location: '/dashboard' })
    return void res.end()
  }
  if (path === '/guida' || path === '/guida/') {
    const html = await guidePage(GUIDE_DIR)
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self'; frame-ancestors 'none'"
    })
    return void res.end(html)
  }
  const name = guideImageName(path)
  const data = name && GUIDE_DIR ? await readFile(join(GUIDE_DIR, 'immagini', name)).catch(() => null) : null
  if (!data) return json(res, 404, { error: 'non trovato' })
  res.writeHead(200, {
    'Content-Type': name!.endsWith('.png') ? 'image/png' : 'image/jpeg',
    'Cache-Control': 'private, max-age=600',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(data)
}

// ---------- backup ----------

async function listBackups(): Promise<{ name: string; size: number; date: string }[]> {
  await mkdir(BACKUP_DIR, { recursive: true })
  const names = (await readdir(BACKUP_DIR)).filter((n) => /^radio-[\dT-]+\.db$/.test(n)).sort().reverse()
  const out = []
  for (const name of names) {
    const st = await stat(join(BACKUP_DIR, name))
    out.push({ name, size: st.size, date: st.mtime.toISOString() })
  }
  return out
}

async function saveBackup(req: IncomingMessage): Promise<string> {
  await mkdir(BACKUP_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const name = `radio-${stamp}.db`
  // nome provvisorio unico: due invii nello stesso secondo non si mescolano
  const tmp = join(BACKUP_DIR, `.${name}.${randomBytes(6).toString('hex')}.part`)
  const size = await receiveFile(req, tmp, MAX_BACKUP_BYTES, 'backup troppo grande')
  if (size < 100) {
    await rm(tmp, { force: true })
    throw new Error('backup vuoto')
  }
  await rename(tmp, join(BACKUP_DIR, name))
  const all = await listBackups()
  for (const old of all.slice(BACKUP_KEEP)) await rm(join(BACKUP_DIR, old.name), { force: true })
  return name
}

// dati della regia di oggi da portare nel server standalone (scaricarli qui, caricarli là)
const datiRegia = new DatiRegia({
  dataDir: DATA_DIR,
  standalone: STANDALONE,
  backups: listBackups,
  backupDir: BACKUP_DIR,
  comando: (cmd, by, attesaMs) => relay.command(cmd, by, attesaMs)
})

// standalone: aggiungere una regia su PC, o tornare alla musica fatta dal server
const modalita = new CambioModalita({
  dataDir: DATA_DIR,
  cartellaRichieste: env('IMPOSTAZIONI_RICHIESTE', '/richieste'),
  cartellaMusica: MUSIC_DIR,
  altre: ['/jingle', '/spot'],
  applica: () => impostazioni.applica(),
  backupMotore: async () => {
    const r = await fetch(`${MOTORE_WEB}/api/ponteBackupNow`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: '{"args":[]}',
      signal: AbortSignal.timeout(5 * 60_000)
    }).catch(() => null)
    const nome = r?.ok ? String(((await r.json()) as { data?: unknown }).data ?? '') : ''
    if (!/^radio-[\dT-]+\.db$/.test(nome)) throw new Error('Non riesco a mettere al sicuro i dati: il motore della musica non risponde. Riprova tra un minuto. Non è cambiato niente.')
    return join(BACKUP_DIR, nome)
  }
})

// ---------- ascolto dell'app Radio Esterna e ritorno dello studio ----------

// una porta per flusso: in Liquidsoap 2.3.3 un'uscita che si ferma porta via anche le altre sulla stessa porta
const ASCOLTO_INTERNO: Record<'esterna' | 'studio', string> = {
  esterna: env('ASCOLTO_ESTERNA_URL', 'http://liquidsoap:8094/esterna'),
  studio: env('ASCOLTO_STUDIO_URL', 'http://liquidsoap:8095/studio')
}
const MAX_ASCOLTI = 10
let ascolti = 0
/** Passa in HTTPS un flusso MP3 interno di Liquidsoap (mount "esterna" o "studio"). */
async function proxyAscolto(req: IncomingMessage, res: ServerResponse, mount: 'esterna' | 'studio'): Promise<void> {
  if (ascolti >= MAX_ASCOLTI) return json(res, 429, { error: 'troppi ascolti insieme' })
  ascolti++
  const stop = new AbortController()
  const fine = (): void => stop.abort()
  req.on('close', fine)
  res.on('close', fine)
  try {
    const r = await fetch(ASCOLTO_INTERNO[mount], { signal: stop.signal }).catch(() => null)
    if (!r?.ok || !r.body) {
      json(res, 503, { error: mount === 'studio' ? 'la regia non manda audio adesso' : "l'audio dell'app non arriva" })
      return
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    const reader = r.body.getReader()
    while (!stop.signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      await scriviPezzo(res, value)
    }
    res.end()
  } catch {
    if (!res.headersSent) json(res, 503, { error: 'ascolto non disponibile' })
    else res.end()
  } finally {
    ascolti--
    req.off('close', fine)
    res.off('close', fine)
    stop.abort()
  }
}

// ---------- server pubblico ----------

function loadCert(): { cert: Buffer; key: Buffer } | null {
  if (!CERT_FILE || !KEY_FILE || !existsSync(CERT_FILE) || !existsSync(KEY_FILE)) return null
  try {
    return { cert: readFileSync(CERT_FILE), key: readFileSync(KEY_FILE) }
  } catch (e) {
    // per esempio permessi del file: meglio partire in HTTP che non partire
    console.error(`Certificato non leggibile, uso HTTP: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}
const certs = loadCert()
const tls = certs !== null

async function handlePublic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/health') return json(res, 200, { ok: true })
    // collegamento con Claude (sola lettura, vedi mcp.ts e strumentiMcp)
    if (await gestisciMcp(req, res, url.pathname, chiaveMcp, strumentiMcp, () => aggiornamento.stato().attuale ?? '')) return
    if (!attivazione.attivo()) {
      if (req.method === 'POST' && url.pathname === '/api/attivazione') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'origine non permessa' })
        // un tentativo sbagliato alla volta per indirizzo, come per l'accesso
        const cancel = reserveAttempt(clientIp(req))
        if (!cancel) return json(res, 429, { error: 'Troppi tentativi: riprova tra un minuto' })
        const esito = attivazione.attiva(String((await readJson(req)).chiave ?? ''))
        if (!esito.ok) return json(res, 400, { error: esito.errore })
        cancel()
        return json(res, 200, { ok: true, radio: esito.radio })
      }
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        return void res.end(PAGINA_ATTIVAZIONE)
      }
      return json(res, 403, { error: 'server non attivato: apri il pannello e incolla la chiave di attivazione' })
    }
    // impostazioni del player pubblico (fuori dall'API di AzuraCast, che resta identica)
    if (req.method === 'GET' && url.pathname === '/api/player') {
      // ora_server: il player la usa per correggere l'orologio del telefono quando misura il ritardo
      return json(res, 200, { hls_ritardo_titoli: ritardoAdesso(), ora_server: Date.now() }, { 'Cache-Control': 'no-cache' })
    }
    // ritardo misurato da un player in ascolto HLS (una misura al minuto per ascoltatore)
    if (req.method === 'POST' && url.pathname === '/api/player/ritardo') {
      const body = await readJson(req, 1024)
      const ua = String(req.headers['user-agent'] ?? '')
      // audit del 07/12/2026: vale solo chi sta davvero ascoltando in HLS, e un voto per indirizzo (cambiando il
      // nome del lettore non si vota più volte, quindi una persona sola non sposta l'ora degli annunci)
      const chi = createHash('sha1').update(indirizzoLimite(clientIp(req))).digest('hex')
      const ok = HLS_ATTIVO && !isBot(ua) && hlsListeners.ascolta(clientIp(req)) && ritardoHls.misura(chi, Number(body.secondi))
      return json(res, 200, { ok }, { 'Cache-Control': 'no-store' })
    }
    // secondi di puntata sentiti davvero, misurati dalla pagina delle puntate (vedi EpisodeSessions)
    if (req.method === 'POST' && url.pathname === '/api/player/puntata') {
      const body = await readJson(req, 1024)
      return json(res, 200, { ok: episodeSessions.listened(String(body.ascolto ?? ''), Number(body.secondi)) }, { 'Cache-Control': 'no-store' })
    }
    // pagina di Stereo Tool: solo chi ha la funzione Impostazioni del server
    if (eStereoTool(url.pathname)) {
      const me = sessionUser(req)
      if (!me) {
        if (req.method === 'GET') {
          res.writeHead(302, { Location: '/dashboard', 'Cache-Control': 'no-cache' })
          return void res.end()
        }
        return json(res, 401, { error: 'accesso richiesto' })
      }
      if (!can(me, 'impostazioni')) return json(res, 403, { error: 'non hai la funzione Impostazioni del server: chiedila a un amministratore' })
      if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      return passaHttp(STEREOTOOL_WEB, req, res, (req.url ?? '/').split('#')[0])
    }
    // server standalone: pagina Musica (libreria, playlist, jingle, SIAE, backup), stessa funzione del pannello
    if (STANDALONE && (url.pathname.startsWith('/musica/') || url.pathname.startsWith('/api/motore/'))) return await musica(req, res, url)
    // flusso HLS (pubblico, come AzuraCast)
    if (await handleHls(req, res, url)) return
    if (req.method === 'GET' && (url.pathname === '/guida' || url.pathname.startsWith('/guida/'))) return await serveGuide(req, res, url.pathname)
    // anche HEAD (anteprime dei link, controlli di disponibilità): Node non manda il corpo
    if ((req.method === 'GET' || req.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
      if (url.pathname.startsWith('/public/') && (await handleAzuracastPublic(res, url.pathname))) return
      // vecchio indirizzo d'ascolto di AzuraCast con la porta (/radio/8000/radio.mp3)
      if (isOldRadioPath(url.pathname) && LISTEN_URL) {
        res.writeHead(302, { Location: LISTEN_URL, 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' })
        return void res.end()
      }
      if (await handleApp(req, res, url.pathname)) return
      if (await serveStatic(res, url.pathname)) return
      return json(res, 404, { error: 'non trovato' })
    }
    if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'non trovato' })

    // --- statistiche degli ascoltatori (pannello con la funzione Ascoltatori, regia con il token) ---
    const listenerDenied = (r: IncomingMessage): { status: number; error: string } | null => {
      const me = sessionUser(r)
      if (me) return can(me, 'ascoltatori') ? null : { status: 403, error: 'non hai la funzione Vedere gli ascoltatori: chiedila a un amministratore' }
      return authorized(r) ? null : { status: 401, error: 'accesso richiesto' }
    }
    if (req.method === 'GET' && url.pathname === '/api/ascoltatori') {
      const denied = listenerDenied(req)
      if (denied) return json(res, denied.status, { error: denied.error })
      return json(res, 200, await listenerReport(url))
    }
    if (req.method === 'GET' && url.pathname === '/api/ascoltatori/esporta') {
      const denied = listenerDenied(req)
      if (denied) return json(res, denied.status, { error: denied.error })
      return await sendListenerExport(res, url)
    }

    // --- titolo in onda e ascolto (pubblici, come AzuraCast) ---
    if (await handleAzuracastApi(req, res, url)) return
    if (await handleNowPlaying(req, res, url)) return

    // --- app Radio Esterna: ascolto dell'app (regia e pannello) e ritorno dello studio (app), con il token ---
    if (req.method === 'GET' && (url.pathname === '/api/esterna/ascolta' || url.pathname === '/api/esterna/ritorno')) {
      const t = url.searchParams.get('t')
      const ascolto = url.pathname === '/api/esterna/ascolta'
      if (!(ascolto ? appEsterna.validAscolto(t) : appEsterna.validRitorno(t))) return json(res, 403, { error: 'ascolto non permesso' })
      return await proxyAscolto(req, res, ascolto ? 'esterna' : 'studio')
    }

    // --- programmi e puntate (pubbliche, pannello, regia) ---
    if (
      await handleProgramApi(req, res, url, {
        programs,
        // ascolti delle puntate (statistiche): non la regia, che scarica le puntate per le repliche
        onEpisodeListen: (r, episode) => {
          const ua = String(r.headers['user-agent'] ?? '')
          if (!/Electron\//.test(ua)) episodeSessions.hit(clientIp(r), ua, episode, Date.now(), url.searchParams.get('ascolto') ?? '')
        },
        recorder,
        elaborazionePuntate: () => elaboraPuntate.stato(),
        regia: puntateRegia,
        esterna: puntateEsterna,
        // registrazione della regia: fino a 2 GB (6 ore in MP3 320 kbit/s sono circa 860 MB)
        saveUpload: async (r, file) => {
          const tmp = `${file}.${randomBytes(6).toString('hex')}.part`
          await receiveFile(r, tmp, 2 * 1024 * 1024 * 1024, 'registrazione troppo grande (massimo 2 GB)')
          await rename(tmp, file)
        },
        noSpace: () => disk.check(DATA_DIR),
        stationName: env('NOME_RADIO', 'Radio'),
        listenUrl: LISTEN_URL,
        nowPlaying: () => {
          const a = auto.state()
          if (a.active && a.onAir) return { artist: a.onAir.artist, title: a.onAir.title }
          return lastMetadata ? { artist: lastMetadata.artist, title: lastMetadata.title } : null
        },
        user: sessionUser,
        sameOrigin,
        authorized,
        base: (r) => `${tls || viaHttps(r) ? 'https' : 'http'}://${r.headers.host ?? 'localhost'}`
      })
    )
      return

    // --- annunci con la voce sintetica (pannello, amministratori) ---
    if (url.pathname.startsWith('/api/annunci')) {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      if (req.method === 'GET' && url.pathname === '/api/annunci') {
        return json(res, 200, {
          ...publicConfig(announceStore.get()),
          stationName: env('NOME_RADIO', 'Radio'),
          voices: synth.voices(),
          waiting: announcer.waiting(),
          ritardo: HLS_ATTIVO ? fraseRitardo(statoRitardo()) : ''
        })
      }
      if (req.method === 'GET' && url.pathname === '/api/annunci/audio') {
        // solo i file prodotti dalla voce, per ascoltare la prova
        const f = url.searchParams.get('f') ?? ''
        if (!/^annuncio-[0-9a-f]+\.mp3$/.test(f)) return json(res, 400, { error: 'file non valido' })
        const file = join(MUSIC_DIR, '.annunci', f)
        if (!existsSync(file)) return json(res, 404, { error: 'non trovato' })
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String((await stat(file)).size), 'Cache-Control': 'no-store' })
        // pipeline e non pipe: un file tolto nel frattempo (si tengono solo gli ultimi 500) non fa cadere il server
        return void pipeline(createReadStream(file), res).catch(() => res.destroy())
      }
      if (!can(me, 'annunci')) return json(res, 403, { error: 'non hai la funzione Annunci vocali: chiedila a un amministratore' })
      const body = await readJson(req)
      if (req.method === 'POST' && url.pathname === '/api/annunci') {
        const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
        const cfg = await announceStore.save({ ...input, voice: withStoredKey(input.voice, announceStore.get().voice) } as never)
        console.log(`[annunci] ${me.name} ha salvato ${cfg.items.length} annunci`)
        return json(res, 200, { ...publicConfig(cfg), stationName: env('NOME_RADIO', 'Radio'), voices: synth.voices(), waiting: announcer.waiting() })
      }
      if (req.method === 'POST' && url.pathname === '/api/annunci/voce') {
        const id = String(body.id ?? '')
        if (body.remove && speaking > 0) return json(res, 409, { error: 'si sta preparando un annuncio: riprova tra poco a togliere la voce' })
        const action = body.remove ? synth.removeVoice(id) : synth.installVoice(id)
        // lo scaricamento può durare minuti: si risponde subito e il pannello ricontrolla
        if (!body.remove) {
          action.catch((e: unknown) => console.error(`[annunci] voce non scaricata: ${e instanceof Error ? e.message : String(e)}`))
          await new Promise((r) => setTimeout(r, 300))
        } else await action
        return json(res, 200, { voices: synth.voices() })
      }
      if (req.method === 'POST' && url.pathname === '/api/annunci/prova') {
        const text = String(body.text ?? '')
        if (text.length > MAX_TRY_TEXT) return json(res, 400, { error: `testo troppo lungo (massimo ${MAX_TRY_TEXT} caratteri)` })
        const key = me.name.toLowerCase()
        const t = Date.now()
        if (t - (lastTry.get(key) ?? 0) < 5000) return json(res, 429, { error: 'aspetta qualche secondo tra una prova e la successiva' })
        lastTry.set(key, t)
        const f = announcer.fill(text, typeof body.radio === 'string' ? body.radio : undefined)
        if (!f.text.replace(/[\s.,;:!?]/g, '')) return json(res, 400, { error: 'testo vuoto' })
        const stored = announceStore.get().voice
        const r = await speak(f.text, body.voice ? withStoredKey(body.voice, stored) : stored)
        return json(res, 200, { text: f.text, missing: f.missing, seconds: r.seconds, fallback: r.fallback ?? '', url: `/api/annunci/audio?f=${encodeURIComponent(r.file.split(/[\\/]/).at(-1)!)}` })
      }
      return json(res, 404, { error: 'non trovato' })
    }

    // --- invito di un nuovo utente: chi ha il link sceglie la password ---
    if (url.pathname === '/api/invito') {
      if (req.method !== 'GET' && req.method !== 'POST') return json(res, 404, { error: 'non trovato' })
      if (req.method === 'POST' && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      // link sbagliati contati come gli accessi sbagliati: non si possono provare a raffica
      const cancel = reserveAttempt(clientIp(req))
      if (!cancel) return json(res, 429, { error: 'Troppi tentativi: riprova tra un minuto' })
      const body = req.method === 'POST' ? await readJson(req, 4096) : {}
      const token = req.method === 'POST' ? String(body.t ?? '') : (url.searchParams.get('t') ?? '')
      const inv = userInvites.find(token)
      if (!inv) return json(res, 404, { error: 'Link non valido: è scaduto, è già stato usato o è stato annullato. Chiedi un link nuovo.' })
      cancel()
      if (req.method === 'GET') {
        return json(res, 200, { name: inv.name, role: inv.role, station: env('NOME_RADIO', 'Radio'), expiresAt: inv.expiresAt }, { 'Cache-Control': 'no-store' })
      }
      const s = userInvites.accept(token, String(body.password ?? ''))
      if (!s) return json(res, 404, { error: 'Link non valido: è scaduto, è già stato usato o è stato annullato. Chiedi un link nuovo.' })
      console.log(`[utenti] ${s.user.name} ha accettato l'invito di ${inv.by} (${s.user.role})`)
      res.setHeader(
        'Set-Cookie',
        `sessione=${s.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 86400}${tls || viaHttps(req) ? '; Secure' : ''}`
      )
      return json(res, 200, { user: s.user })
    }

    // --- pannello remoto (sessione) ---
    if (req.method === 'POST' && url.pathname === '/api/login') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      const ip = clientIp(req)
      const cancel = reserveAttempt(ip)
      if (!cancel) return json(res, 429, { error: 'Troppi tentativi: riprova tra un minuto' })
      const body = await readJson(req, 4096)
      const s = await users.login(String(body.name ?? '').trim(), String(body.password ?? ''))
      if (!s) return json(res, 401, { error: 'Nome o password errati' })
      cancel()
      res.setHeader(
        'Set-Cookie',
        `sessione=${s.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 86400}${tls || viaHttps(req) ? '; Secure' : ''}`
      )
      return json(res, 200, { user: s.user })
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      const t = cookie(req, 'sessione')
      if (t) {
        users.logout(t)
        for (const ws of panelSockets.get(t) ?? []) ws.close(4003, 'sessione chiusa')
        panelSockets.delete(t)
      }
      res.setHeader('Set-Cookie', 'sessione=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
      return json(res, 200, { ok: true })
    }
    if (req.method === 'PUT' && url.pathname === '/api/autonoma/carica') {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (!can(me, 'autonoma')) return json(res, 403, { error: 'non hai la funzione Diretta autonoma: chiedila a un amministratore' })
      if (!sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      const name = safeName(url.searchParams.get('nome') ?? '')
      if (!name) return json(res, 400, { error: 'formato non supportato (mp3, m4a, aac, flac, ogg, opus, wav)' })
      needSpace(MUSIC_DIR)
      const file = await saveUpload(req, join(UPLOAD_DIR, name), true)
      const t = await addUploaded(file)
      library.save()
      relay.setAuto(auto.state())
      console.log(`[autonoma] ${me.name} ha caricato ${t.id}`)
      return json(res, 200, { track: { id: t.id, title: t.title, artist: t.artist, duration: t.duration } })
    }
    if (url.pathname === '/api/video/logo') {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (req.method === 'GET') {
        const f = logoFile()
        if (!f) return json(res, 404, { error: 'nessun logo' })
        res.writeHead(200, { 'Content-Type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Cache-Control': 'no-store' })
        return await pipeline(createReadStream(f), res)
      }
      if (req.method === 'PUT') {
        if (!can(me, 'video')) return json(res, 403, { error: 'non hai la funzione Dirette video: chiedila a un amministratore' })
        if (!sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
        await saveLogo(req)
        video?.logoChanged()
        console.log(`[video] ${me.name} ha caricato il logo`)
        return json(res, 200, { ok: true })
      }
    }
    if (url.pathname === '/api/sconosciuti' || url.pathname === '/api/sconosciuti/clip') {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (req.method === 'GET' && url.pathname === '/api/sconosciuti') {
        return json(res, 200, { items: unknowns.list(), attivo: esterne.isActive(), ultimo: esterne.last })
      }
      if (req.method === 'GET') {
        const f = unknowns.clipFile(url.searchParams.get('id') ?? '')
        const st = f ? await stat(f).catch(() => null) : null
        if (!f || !st) return json(res, 404, { error: 'audio non trovato' })
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': st.size, 'Cache-Control': 'no-store' })
        return await pipeline(createReadStream(f), res)
      }
      if (req.method === 'POST') {
        if (!can(me, 'sconosciuti')) return json(res, 403, { error: 'non hai la funzione Brani sconosciuti: chiedila a un amministratore' })
        if (!sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
        const body = await readJson(req, 8192)
        const id = String(body.id ?? '')
        if (body.azione === 'scarta') {
          discardUnknown(id, me.name)
          return json(res, 200, { items: unknowns.list() })
        }
        labelUnknown(
          id,
          { title: String(body.title ?? ''), artist: String(body.artist ?? ''), composer: String(body.composer ?? ''), publisher: String(body.publisher ?? '') },
          me.name
        )
        return json(res, 200, { items: unknowns.list() })
      }
      return json(res, 404, { error: 'non trovato' })
    }
    // --- impostazioni del server (pannello, amministratori) ---
    if (url.pathname.startsWith('/api/impostazioni')) {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (!can(me, 'impostazioni')) return json(res, 403, { error: 'non hai la funzione Impostazioni del server: chiedila a un amministratore' })
      if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      // codice da incollare nella regia: indirizzo e porta sono quelli con cui l'amministratore ha aperto il pannello
      if (req.method === 'GET' && url.pathname === '/api/impostazioni/collegamento-regia') {
        const v = (k: string, d = ''): string => (impostazioni.disponibile() ? impostazioni.valore(k) : env(k, d))
        const host = (url.searchParams.get('host') ?? '').trim().toLowerCase()
        const porta = Number(url.searchParams.get('porta') || 443)
        if (!/^[a-z0-9.-]+$/.test(host) || !Number.isInteger(porta) || porta < 1 || porta > 65535) return json(res, 400, { error: 'indirizzo non valido' })
        const dati = {
          host,
          controlPort: porta,
          controlHttps: url.searchParams.get('https') !== '0',
          srtPort: Number(v('SRT_PORT', '9000')) || 9000,
          passphrase: v('SRT_PASSPHRASE'),
          controlToken: TOKEN
        }
        return json(res, 200, { codice: creaCodice(dati), host, porta, locale: indirizzoLocale(host), dominio: env('DOMINIO') })
      }
      // indirizzo del collegamento con Claude (solo letture): mostrarlo o cambiarlo
      if (url.pathname === '/api/impostazioni/claude') {
        if (req.method === 'POST') {
          const body = await readJson(req)
          if (body.cambia !== true) return json(res, 400, { error: 'richiesta non valida' })
          chiaveMcp.cambia()
          console.log(`indirizzo del collegamento con Claude cambiato da ${me.name}`)
        } else if (req.method !== 'GET') return json(res, 405, { error: 'metodo non permesso' })
        return json(res, 200, { percorso: `/mcp/${chiaveMcp.get()}`, dominio: env('DOMINIO') })
      }
      // dati della regia da portare nel server standalone
      if (url.pathname === '/api/impostazioni/dati-regia') {
        if (req.method === 'GET') return json(res, 200, await datiRegia.stato(), { 'Cache-Control': 'no-store' })
        // server di oggi: prepara la copia; standalone: carica il file
        if (req.method !== (STANDALONE ? 'PUT' : 'POST')) return json(res, 405, { error: 'metodo non permesso' })
        needSpace(DATA_DIR)
        try {
          if (!STANDALONE) return json(res, 200, await datiRegia.prepara())
          await datiRegia.porta((file) => receiveFile(req, file, MAX_BACKUP_BYTES, 'file troppo grande'), me.name)
        } catch (e) {
          if (e instanceof HttpError) throw e
          return json(res, 400, { error: (e as Error).message })
        }
        console.log(`[dati regia] dati della regia portati qui da ${me.name}`)
        return json(res, 200, { ok: true })
      }
      if (req.method === 'GET' && url.pathname === '/api/impostazioni/dati-regia/file') {
        const st = await stat(datiRegia.copia).catch(() => null)
        if (!st) return json(res, 404, { error: 'la copia non c\'è più: premi di nuovo il pulsante per prepararla' })
        console.log(`[dati regia] copia scaricata da ${me.name}`)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': st.size,
          'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="dati-regia-${st.mtime.toISOString().slice(0, 10)}.db"`
        })
        return await pipeline(createReadStream(datiRegia.copia), res)
      }
      if (url.pathname === '/api/impostazioni/modalita') {
        const adesso = STANDALONE ? 'standalone' : CON_REGIA ? 'regia' : null
        if (req.method === 'GET') return json(res, 200, { modalita: adesso, daPrendere: modalita.quando() }, { 'Cache-Control': 'no-store' })
        const a = (await readJson(req)).modalita
        if (!adesso || (a !== 'standalone' && a !== 'regia') || a === adesso) return json(res, 400, { error: 'richiesta non valida' })
        try {
          await modalita.passa(a)
        } catch (e) {
          return json(res, 503, { error: (e as Error).message })
        }
        console.log(`[standalone] ${a === 'regia' ? 'si aggiunge una regia su PC' : 'la musica torna a farla il server'} (${me.name})`)
        return json(res, 200, { ok: true })
      }
      if (!impostazioni.disponibile()) {
        return json(res, 503, { error: 'il file delle impostazioni non è collegato: aggiorna il server rilanciando una volta installa-server.sh' })
      }
      if (req.method === 'GET' && url.pathname === '/api/impostazioni') {
        return json(res, 200, { voci: impostazioni.elenco(), parti: NOMI_PARTI, stato: impostazioni.stato() })
      }
      if (req.method === 'POST' && url.pathname === '/api/impostazioni') {
        const body = await readJson(req)
        const valori = body.valori && typeof body.valori === 'object' ? (body.valori as Record<string, unknown>) : {}
        const svuota = Array.isArray(body.svuota) ? body.svuota.map(String) : []
        let esito
        try {
          esito = impostazioni.salva(valori, { avanzate: body.avanzate === true, svuota })
        } catch (e) {
          return json(res, 400, { error: (e as Error).message })
        }
        if (esito.cambiate.length) {
          console.log(`impostazioni cambiate da ${me.name}: ${esito.cambiate.join(', ')}`)
          impostazioni.applica()
        }
        return json(res, 200, { ...esito, voci: impostazioni.elenco(), stato: impostazioni.stato() })
      }
      if (url.pathname === '/api/impostazioni/aggiornamento') {
        if (req.method === 'GET') return json(res, 200, aggiornamento.stato())
        if (req.method === 'POST') {
          const body = await readJson(req)
          if (body.annulla === true) aggiornamento.annulla()
          else if (body.letto === true) aggiornamento.novitaLette()
          else if (body.controlla === true) await aggiornamento.controlla()
          else {
            try {
              aggiornamento.chiedi(String(body.versione ?? ''))
            } catch (e) {
              return json(res, 400, { error: (e as Error).message })
            }
            console.log(`aggiornamento del server alla ${String(body.versione)} chiesto da ${me.name}`)
          }
          return json(res, 200, aggiornamento.stato())
        }
      }
      /** Preset nuovo in uso: con Stereo Tool acceso l'audio riparte per leggerlo. */
      const presetCambiato = (quando: string): void => {
        const riavvio = impostazioni.valore('PROCESSORE_AUDIO') === 'stereotool'
        if (riavvio) {
          impostazioni.segnaInterno('STEREOTOOL_PRESET_CARICATO', quando.replace(/[^0-9TZ]/g, ''))
          impostazioni.applica()
        }
        json(res, 200, { ...stereoTool.stato(), riavvio, stato: impostazioni.stato() })
      }
      if (url.pathname === '/api/impostazioni/stereotool') {
        if (req.method === 'GET') {
          const ls = await fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
            .then((r) => r.json() as Promise<{ stereotool?: string }>)
            .catch(() => null)
          return json(res, 200, { ...stereoTool.stato(), inUso: ls?.stereotool ?? null })
        }
        if (req.method === 'PUT') {
          const dati = await readBody(req, MAX_PRESET_BYTES + 1)
          let quando: string
          try {
            quando = await stereoTool.salvaPreset(url.searchParams.get('nome') ?? '', dati)
          } catch (e) {
            return json(res, 400, { error: (e as Error).message })
          }
          console.log(`[stereotool] ${me.name} ha caricato il preset ${url.searchParams.get('nome') ?? ''}`)
          return presetCambiato(quando)
        }
        if (req.method === 'DELETE') {
          try {
            await stereoTool.eliminaPreset(url.searchParams.get('nome') ?? '')
          } catch (e) {
            return json(res, 400, { error: (e as Error).message })
          }
          console.log(`[stereotool] ${me.name} ha tolto dall'elenco il preset ${url.searchParams.get('nome') ?? ''}`)
          return json(res, 200, stereoTool.stato())
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/impostazioni/stereotool/usa') {
        let quando: string
        try {
          quando = await stereoTool.usaPreset(url.searchParams.get('nome') ?? '')
        } catch (e) {
          return json(res, 400, { error: (e as Error).message })
        }
        console.log(`[stereotool] ${me.name} ha scelto il preset ${url.searchParams.get('nome') ?? ''}`)
        return presetCambiato(quando)
      }
      if (req.method === 'POST' && url.pathname === '/api/impostazioni/applica') {
        impostazioni.annullaRichiesta()
        impostazioni.applica()
        return json(res, 200, { stato: impostazioni.stato() })
      }
      return json(res, 404, { error: 'non trovato' })
    }

    // --- utenti DJ delle dirette esterne (amministratori) ---
    if (url.pathname === '/api/dj') {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (!can(me, 'utenti')) return json(res, 403, { error: 'solo gli amministratori gestiscono i DJ' })
      const stato = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
        djs: djUsers.list(),
        server: env('DOMINIO') || String(req.headers.host ?? '').replace(/:\d+$/, ''),
        porta: num('ESTERNA_PORTA', 9010),
        mount: env('ESTERNA_MOUNT', '/'),
        ...extra
      })
      if (req.method === 'GET') return json(res, 200, stato(), { 'Cache-Control': 'no-store' })
      if (req.method !== 'POST') return json(res, 405, { error: 'metodo non valido' })
      if (!sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      const body = await readJson(req, 4096)
      const nome = String(body.nome ?? '').trim()
      if (body.azione === 'nuovo') {
        const password = await djUsers.add(nome)
        console.log(`[dj] ${me.name} ha creato il DJ ${nome}`)
        return json(res, 200, stato({ nuovo: { nome, password } }), { 'Cache-Control': 'no-store' })
      }
      if (body.azione === 'password') {
        const password = await djUsers.resetPassword(nome)
        console.log(`[dj] ${me.name} ha cambiato la password del DJ ${nome}`)
        return json(res, 200, stato({ nuovo: { nome, password } }), { 'Cache-Control': 'no-store' })
      }
      if (body.azione === 'elimina') {
        djUsers.remove(nome)
        console.log(`[dj] ${me.name} ha eliminato il DJ ${nome}`)
        return json(res, 200, stato())
      }
      return json(res, 400, { error: 'azione sconosciuta' })
    }

    if (url.pathname === '/api/io' || url.pathname === '/api/io/benvenuto' || url.pathname.startsWith('/api/utenti')) {
      const me = sessionUser(req)
      if (!me) return json(res, 401, { error: 'accesso richiesto' })
      if (url.pathname === '/api/io') return json(res, 200, { user: me, benvenuto: users.isNew(me.name), station: env('NOME_RADIO', 'Radio'), standalone: STANDALONE })
      // benvenuto del primo accesso visto o saltato
      if (req.method === 'POST' && url.pathname === '/api/io/benvenuto') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
        users.welcomed(me.name)
        return json(res, 200, { ok: true })
      }
      if (!can(me, 'utenti')) return json(res, 403, { error: 'solo gli amministratori gestiscono gli utenti' })
      if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      if (req.method === 'GET' && url.pathname === '/api/utenti') {
        return json(res, 200, { users: users.list(), roles: ROLES, invites: userInvites.list(), inviteDays: INVITE_DAYS, funzioni: FUNZIONI, funzioniRuolo: FUNZIONI_RUOLO })
      }
      if (req.method === 'POST' && url.pathname === '/api/utenti/inviti') {
        const body = await readJson(req, 4096)
        const inv = userInvites.create(String(body.name ?? ''), String(body.role ?? '') as Role, me.name)
        console.log(`[utenti] ${me.name} ha invitato ${inv.name} (${inv.role})`)
        return json(res, 200, { invite: inv, invites: userInvites.list() })
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/api/utenti/inviti/')) {
        userInvites.revoke(decodeURIComponent(url.pathname.slice('/api/utenti/inviti/'.length)))
        return json(res, 200, { invites: userInvites.list() })
      }
      // funzioni accese o spente per una persona (il ruolo dà quelle di partenza)
      if (req.method === 'POST' && url.pathname === '/api/utenti/funzioni') {
        const body = await readJson(req, 4096)
        const name = String(body.name ?? '').trim()
        if (name.toLowerCase() === me.name.toLowerCase()) {
          return json(res, 400, { error: 'Non puoi cambiare le tue funzioni: chiedilo a un altro amministratore' })
        }
        const before = users.get(name)
        if (!before) return json(res, 404, { error: 'Utente non trovato' })
        const u = users.setFeatures(name, body.funzioni)
        if ((before.funzioni ?? []).join() !== (u.funzioni ?? []).join()) {
          console.log(`[utenti] ${me.name} ha cambiato le funzioni di ${u.name}: ${(u.funzioni ?? []).join(', ') || 'nessuna'}`)
          // il pannello aperto si ricollega con le funzioni nuove
          relay.kick(u.name, 4002, 'funzioni cambiate')
        }
        return json(res, 200, { user: u, users: users.list() })
      }
      if (req.method === 'POST' && url.pathname === '/api/utenti') {
        const body = await readJson(req, 4096)
        const name = String(body.name ?? '').trim()
        const password = body.password ? String(body.password) : undefined
        const before = users.get(name)
        // il proprio ruolo non si cambia da sé: niente amministratori che si chiudono fuori per sbaglio
        if (before && before.name.toLowerCase() === me.name.toLowerCase() && String(body.role ?? '') !== before.role) {
          return json(res, 400, { error: 'Non puoi cambiare il tuo ruolo: chiedilo a un altro amministratore' })
        }
        const u = users.save(name, String(body.role ?? '') as Role, password)
        if (password) relay.kick(u.name)
        // cambio di ruolo: il pannello si ricollega e riceve il ruolo nuovo
        else if (before && before.role !== u.role) relay.kick(u.name, 4002, 'ruolo cambiato')
        // un amministratore declassato non può più invitare: i suoi link si annullano
        if (before?.role === 'amministratore' && u.role !== 'amministratore') userInvites.revokeBy(u.name)
        return json(res, 200, { user: u, users: users.list(), invites: userInvites.list() })
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/api/utenti/')) {
        const name = decodeURIComponent(url.pathname.slice('/api/utenti/'.length))
        if (name.toLowerCase() === me.name.toLowerCase()) return json(res, 400, { error: 'non puoi eliminare te stesso' })
        users.remove(name)
        relay.kick(name)
        // i link d'invito creati da chi è stato eliminato non valgono più
        userInvites.revokeBy(name)
        return json(res, 200, { users: users.list(), invites: userInvites.list() })
      }
      return json(res, 404, { error: 'non trovato' })
    }

    // --- titolo parlato: anteprima e testo libero (pannello da conduttore in su, regia con il token) ---
    if (url.pathname === '/api/titolo-parlato') {
      const me = sessionUser(req)
      const regia = !me && authorized(req)
      if (!me && !regia) return json(res, 401, { error: 'accesso richiesto' })
      const stato = (): Record<string, unknown> => {
        const prog = currentProgram()
        return {
          testo: spokenText.get(prog?.id ?? null),
          programma: prog?.title ?? null,
          ...spokenNow(),
          // in onda adesso (regia senza brani o esterna senza titolo dall'app)
          inOnda: spoken.target(spokenContext()) !== null,
          max: TESTO_MAX
        }
      }
      if (req.method === 'GET') return json(res, 200, stato())
      if (req.method !== 'POST') return json(res, 405, { error: 'metodo non permesso' })
      if (me && !sameOrigin(req)) return json(res, 403, { error: 'origine non valida' })
      if (me && !can(me, 'regia')) return json(res, 403, { error: 'non hai la funzione Comandare la regia: chiedila a un amministratore' })
      const body = await readJson(req)
      spokenText.set(String(body.testo ?? ''), currentProgram()?.id ?? null)
      console.log(`[titolo parlato] ${me ? me.name : 'regia'}: testo "${spokenText.get(currentProgram()?.id ?? null)}"`)
      await spoken.tick(spokenContext())
      return json(res, 200, stato())
    }

    // --- regia (token) ---
    if (!authorized(req)) {
      // richiesta senza accesso a un indirizzo che non c'è: un'app che cerca un indirizzo di AzuraCast non ancora
      // coperto finisce nel registro (docker compose logs controllo | grep "api sconosciuta")
      if (req.method === 'GET' && !sessionUser(req) && !req.headers.authorization && logSconosciute.ok()) console.log(`[api sconosciuta] ${url.pathname} (${String(req.headers['user-agent'] ?? '').slice(0, 80)})`)
      return json(res, 401, { error: 'token non valido' })
    }

    if (req.method === 'POST' && url.pathname === '/api/heartbeat') {
      lastStudio = { ...(await readJson(req)), receivedAt: new Date().toISOString() }
      alarms.onHeartbeat(String(lastStudio?.avvio ?? ''))
      relay.setAlarms(alarms.status().alarms)
      // ritardoAscolto: la regia lo aggiunge all'ora detta dai suoi annunci (chi ascolta in HLS sente dopo)
      return json(res, 200, { ok: true, alarms: alarms.status().alarms, maxTrackMinutes: MAX_TRACK_MINUTES, minTrackSeconds: MIN_TRACK_SECONDS, ritardoAscolto: ritardoAdesso() })
    }
    // la regia si chiude per aggiornarsi: un avviso su Telegram invece dell'allarme "non risponde"
    if (req.method === 'POST' && url.pathname === '/api/regia/aggiornamento') {
      const body = await readJson(req)
      alarms.regiaSiAggiorna(String(body.versione ?? '').slice(0, 30), String(body.avvio ?? '').slice(0, 40))
      return json(res, 200, { ok: true })
    }
    if (req.method === 'POST' && url.pathname === '/api/metadata') {
      const body = await readJson(req)
      const artist = String(body.artist ?? '').slice(0, 300)
      const title = String(body.title ?? '').slice(0, 300)
      // la regia non suona niente da 5 secondi: titolo parlato (programma e conduttore, o nome della radio)
      if (body.parlato === true) {
        spoken.setRegia(true)
        branoDellaRegia = null
        await spoken.tick(spokenContext())
        return json(res, 200, { ok: true, ...spokenNow() })
      }
      spoken.setRegia(false)
      lastMetadata = { artist, title, at: new Date().toISOString() }
      // con la diretta esterna o la autonoma in onda la regia non si sente: il suo brano non è "in onda"
      branoDellaRegia = { artist, title, duration: Number(body.duration) || 0, at: Date.now(), source: 'regia' }
      if (esternaSince === null && !auto.state().active) setNowPlaying(branoDellaRegia)
      const r = await fetch(`${LIQUIDSOAP}/metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artist, title }),
        signal: AbortSignal.timeout(5000)
      }).catch(() => null)
      return json(res, r?.ok ? 200 : 502, { ok: !!r?.ok })
    }
    if (req.method === 'PUT' && url.pathname === '/api/backup') {
      needSpace(DATA_DIR)
      const name = await saveBackup(req)
      return json(res, 200, { ok: true, name })
    }
    if (req.method === 'GET' && url.pathname === '/api/backup') return json(res, 200, await listBackups())
    if (req.method === 'GET' && url.pathname.startsWith('/api/backup/')) {
      const name = decodeURIComponent(url.pathname.slice('/api/backup/'.length))
      if (!/^radio-[\dT-]+\.db$/.test(name)) return json(res, 400, { error: 'nome non valido' })
      const file = join(BACKUP_DIR, name)
      const st = await stat(file).catch(() => null)
      if (!st) return json(res, 404, { error: 'backup non trovato' })
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': st.size,
        'Content-Disposition': `attachment; filename="${name}"`
      })
      // se la lettura si interrompe la risposta viene chiusa (vedi sotto)
      return await pipeline(createReadStream(file), res)
    }
    if (req.method === 'GET' && url.pathname === '/api/importa-regia') {
      const st = await stat(datiRegia.arrivato).catch(() => null)
      if (!st) return json(res, 404, { error: 'nessun dato da portare qui' })
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size })
      return await pipeline(createReadStream(datiRegia.arrivato), res)
    }
    if (url.pathname === '/api/libreria' || url.pathname === '/api/libreria/dati') {
      if (req.method === 'GET') {
        // prima si guarda la cartella: ci possono essere file copiati a mano (disco USB)
        await Promise.race([library.scan().catch(() => 0), new Promise((r) => setTimeout(r, 45_000))])
        if (library.isScanning()) return json(res, 503, { error: 'il server sta ancora leggendo la libreria: riprova più tardi' })
        return json(res, 200, library.all().filter((t) => t.id.startsWith('regia/')).map((t) => ({ id: t.id, size: t.size })))
      }
      if (req.method === 'POST' && url.pathname === '/api/libreria/dati') {
        const body = await readJson(req, 16 * 1024 * 1024)
        const list = Array.isArray(body.tracks) ? (body.tracks as Record<string, unknown>[]) : []
        let n = 0
        for (const m of list) {
          const meta = { title: String(m.title ?? ''), artist: String(m.artist ?? ''), duration: Number(m.duration), gainDb: Number(m.gainDb) }
          // inizio e fine della musica: solo dalle regie che li mandano (le più vecchie no)
          const cues = m.cueOut != null ? { cueIn: Number(m.cueIn ?? 0), cueOut: Number(m.cueOut) } : {}
          if (library.setMeta(String(m.id), { ...meta, ...cues })) n++
        }
        library.save()
        return json(res, 200, { ok: true, updated: n })
      }
      const id = url.searchParams.get('id') ?? ''
      const file = studioPath(id)
      if (!file) return json(res, 400, { error: 'percorso non valido' })
      if (req.method === 'PUT') {
        needSpace(MUSIC_DIR)
        await saveUpload(req, file)
        const q = url.searchParams
        const t = await addUploaded(file, {
          title: q.get('titolo') ?? undefined,
          artist: q.get('artista') ?? undefined,
          duration: Number(q.get('durata')),
          gainDb: Number(q.get('guadagno')),
          ...(q.get('fine') != null ? { cueIn: Number(q.get('inizio') ?? 0), cueOut: Number(q.get('fine')) } : {})
        })
        library.save()
        return json(res, 200, { ok: true, id: t.id, size: t.size })
      }
      if (req.method === 'DELETE') {
        await rm(file, { force: true })
        library.remove(id)
        library.save()
        return json(res, 200, { ok: true })
      }
    }
    if (url.pathname === '/api/impronte') {
      if (req.method === 'GET') return json(res, 200, fpStore.list())
      if (req.method === 'PUT') {
        // più impronte in un corpo solo: [lunghezza u32][file impronta] ...
        const body = await readBody(req, 64 * 1024 * 1024)
        let o = 0
        let n = 0
        while (o + 4 <= body.length) {
          const len = body.readUInt32LE(o)
          o += 4
          if (len > 4 * 1024 * 1024 || o + len > body.length) return json(res, 400, { error: 'impronte non valide' })
          const { meta, fp } = parseFpFile(body.subarray(o, o + len))
          o += len
          if (!/^regia\//.test(meta.id)) return json(res, 400, { error: `percorso non valido: ${meta.id}` })
          fpStore.put(meta, fp)
          n++
        }
        return json(res, 200, { ok: true, saved: n })
      }
      if (req.method === 'DELETE') {
        const body = await readJson(req, 16 * 1024 * 1024)
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
        for (const id of ids) fpStore.remove(id)
        return json(res, 200, { ok: true, removed: ids.length })
      }
    }
    // regia aggiunta a uno standalone: i dati e i file che il server aveva da solo
    if (CON_REGIA && url.pathname.startsWith('/api/standalone')) {
      const file = async (): Promise<{ id: string; size: number }[]> => [...library.all().map((t) => ({ id: `/musica/${t.id}`, size: t.size })), ...(await modalita.altriFile())]
      if (req.method === 'GET' && url.pathname === '/api/standalone') return json(res, 200, { quando: modalita.quando(), file: await file() })
      if (req.method === 'POST' && url.pathname === '/api/standalone/presi') {
        await modalita.presi()
        return json(res, 200, { ok: true })
      }
      const dati = url.pathname === '/api/standalone/dati'
      if (req.method !== 'GET' || (!dati && url.pathname !== '/api/standalone/file')) return json(res, 404, { error: 'non trovato' })
      const id = url.searchParams.get('id') ?? ''
      // solo file dell'elenco: niente percorsi a piacere
      const t = id.startsWith('/musica/') ? library.get(id.slice('/musica/'.length)) : undefined
      const path = dati ? modalita.dati : t ? library.path(t) : (await modalita.altriFile()).find((f) => f.id === id)?.id
      const st = path ? await stat(path).catch(() => null) : null
      if (!path || !st) return json(res, 404, { error: dati ? 'nessun dato da prendere' : 'brano non trovato' })
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' })
      return await pipeline(createReadStream(path), res)
    }
    if (req.method === 'GET' && url.pathname === '/api/caricati') {
      return json(res, 200, library.all().filter((t) => t.id.startsWith('caricati/')).map((t) => ({ id: t.id, size: t.size, title: t.title, artist: t.artist, duration: t.duration })))
    }
    if (req.method === 'GET' && url.pathname === '/api/caricati/file') {
      const t = library.get(url.searchParams.get('id') ?? '')
      if (!t || !t.id.startsWith('caricati/')) return json(res, 404, { error: 'brano non trovato' })
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': t.size })
      return await pipeline(createReadStream(library.path(t)), res)
    }
    if (req.method === 'POST' && url.pathname === '/api/caricati/sposta') {
      // la regia l'ha scaricato e catalogato: il file prende il percorso che avrà dalla regia, così non si ricarica
      const body = await readJson(req)
      const t = library.get(String(body.da ?? ''))
      const dest = studioPath(String(body.a ?? ''))
      // la musica di uno standalone può stare in qualunque cartella
      if (!t || !(CON_REGIA || t.id.startsWith('caricati/'))) return json(res, 404, { error: 'brano non trovato' })
      if (!dest) return json(res, 400, { error: 'percorso non valido' })
      // non si sovrascrive un brano della regia già sul server (diverso da questo)
      const [from, there] = await Promise.all([stat(library.path(t)).catch(() => null), stat(dest).catch(() => null)])
      if (!from) return json(res, 404, { error: 'brano non trovato' })
      if (there && !(there.dev === from.dev && there.ino === from.ino)) {
        if (there.size !== from.size) return json(res, 409, { error: 'esiste già un brano diverso con quel percorso' })
        // stesso brano già arrivato dalla regia: la copia caricata non serve più
        await rm(library.path(t), { force: true })
        library.remove(t.id)
        const existing = library.get(dest.slice(MUSIC_DIR.length + 1).split(sep).join('/')) ?? (await library.addFile(dest))
        library.save()
        relay.setAuto(auto.state())
        return json(res, 200, { ok: true, id: existing.id, size: existing.size })
      }
      await mkdir(dirname(dest), { recursive: true })
      await rename(library.path(t), dest)
      library.remove(t.id)
      if (CON_REGIA) await modalita.segnaSpostato(t.id, dest.slice(MUSIC_DIR.length + 1).split(sep).join('/'))
      const moved = await library.addFile(dest, { title: t.title, artist: t.artist, duration: t.duration, gainDb: t.gainDb, cueIn: t.cueIn, cueOut: t.cueOut })
      library.save()
      relay.setAuto(auto.state())
      console.log(`[libreria] ${t.id} spostato in ${moved.id} (catalogato dalla regia)`)
      return json(res, 200, { ok: true, id: moved.id, size: moved.size })
    }
    if (req.method === 'GET' && url.pathname === '/api/registro') {
      if (!authorized(req)) return json(res, 401, { error: 'token non valido' })
      const from = new Date(url.searchParams.get('da') ?? '')
      const to = new Date(url.searchParams.get('a') ?? '')
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return json(res, 400, { error: 'date non valide' })
      return json(res, 200, playLog.list(from, to))
    }
    if (req.method === 'GET' && url.pathname === '/api/stato') {
      const ls = await fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
        .then((r) => r.json())
        .catch(() => null)
      return json(res, 200, {
        ...alarms.status(),
        liquidsoap: ls,
        studio: lastStudio,
        metadata: lastMetadata,
        notifiche: notifier.channels()
      })
    }
    if (req.method === 'POST' && url.pathname === '/api/test-notifica') {
      const results = await notifier.send('🔔 Notifica di prova dal ponte di Radio Regia.')
      return json(res, 200, { ok: results.every((r) => r.ok), results })
    }
    return json(res, 404, { error: 'non trovato' })
  } catch (e) {
    // risposta già iniziata (per esempio un backup in download): non si può che chiuderla
    if (res.headersSent) return void res.destroy()
    const status = e instanceof HttpError ? e.status : 400
    // corpo troppo grande o disco pieno: il resto non si legge, la connessione si chiude dopo la risposta
    return json(res, status, { error: e instanceof Error ? e.message : String(e) }, status === 413 || status === 507 ? { Connection: 'close' } : {})
  }
}

const onRequest = (req: IncomingMessage, res: ServerResponse): void =>
  void handlePublic(req, res).catch(() => res.destroy())
const publicServer = certs ? createHttpsServer(certs, onRequest) : createServer(onRequest)
// Node chiude ogni richiesta che dura più di 5 minuti: troppo poco per backup e brani caricati via 4G
// (300 MB a 5 Mbit/s ≈ 8 minuti). Le intestazioni hanno comunque il loro limite (headersTimeout).
publicServer.requestTimeout = 3 * 3600_000

if (tls) {
  // il certificato può essere rinnovato da fuori: lo ricarichiamo ogni 12 ore
  setInterval(() => {
    const c = loadCert()
    if (c) (publicServer as ReturnType<typeof createHttpsServer>).setSecureContext(c)
  }, 12 * 3600_000)
}

// ---------- WebSocket: regia e pannelli ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 })
// audio dell'app Radio Esterna: pezzi piccoli (un quarto di secondo), niente compressione (è già Opus)
const wssAudio = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false })
// connessioni degli ospiti aperte per indirizzo (una famiglia dietro lo stesso router ne usa poche)
const MAX_GUEST_SOCKETS_PER_IP = 10
const guestSockets = new Map<string, number>()

/** `valid` (facoltativo) si ricontrolla a ogni segnale di vita: se diventa falso la connessione si chiude. */
function wire(ws: WebSocket, h: { message: (raw: string) => void; close: () => void }, valid?: () => boolean): void {
  // un messaggio malformato non deve mai far cadere il servizio
  ws.on('message', (data) => {
    try {
      h.message(String(data))
    } catch (e) {
      console.error(`[ws] messaggio scartato: ${e instanceof Error ? e.message : String(e)}`)
    }
  })
  ws.on('close', () => {
    try {
      h.close()
    } catch (e) {
      console.error(`[ws] errore in chiusura: ${e instanceof Error ? e.message : String(e)}`)
    }
  })
  ws.on('error', () => ws.terminate())
  // segnale di vita: le connessioni morte (4G caduto) vengono chiuse
  let alive = true
  ws.on('pong', () => (alive = true))
  const ping = setInterval(() => {
    if (!alive) return ws.terminate()
    if (valid && !valid()) return ws.close(4003, 'sessione scaduta')
    alive = false
    ws.ping()
  }, 15_000)
  ws.on('close', () => clearInterval(ping))
}

publicServer.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy())
  try {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/ws/regia') {
      return wss.handleUpgrade(req, socket, head, (ws) => wire(ws, relay.attachStudio(ws)))
    }
    if (url.pathname === '/ws/pannello') {
      const token = cookie(req, 'sessione')
      const me = users.session(token)
      if (!token || !me || !sameOrigin(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        return socket.destroy()
      }
      const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
      return wss.handleUpgrade(req, socket, head, (ws) => {
        const set = panelSockets.get(token) ?? new Set<WebSocket>()
        panelSockets.set(token, set)
        set.add(ws)
        ws.on('close', () => {
          set.delete(ws)
          if (!set.size && panelSockets.get(token) === set) panelSockets.delete(token)
        })
        // a ogni comando si usa il ruolo attuale della sessione (cambiato, scaduta, utente eliminato)
        const current = (): PublicUser | null => users.session(token)
        wire(ws, relay.attachPanel(ws, me, host || undefined, current), () => current() !== null)
      })
    }
    if (eStereoTool(url.pathname)) {
      // websocket della pagina di Stereo Tool: come la pagina, solo con la funzione Impostazioni del server
      const me = sessionUser(req)
      if (!me || !can(me, 'impostazioni') || !sameOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
        return socket.destroy()
      }
      return passaWebsocket(STEREOTOOL_WEB, req, socket, head, req.url ?? '/')
    }
    if (url.pathname === '/ws/esterna') {
      // app Radio Esterna: utente del pannello (cookie della sessione), da conduttore in su
      const token = cookie(req, 'sessione')
      const me = users.session(token)
      if (!token || !me || !sameOrigin(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        return socket.destroy()
      }
      if (!can(me, 'microfono')) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
        return socket.destroy()
      }
      return wssAudio.handleUpgrade(req, socket, head, (ws) => {
        const h = appEsterna.attach(ws, me.name)
        ws.on('message', (data, binary) => {
          try {
            h.message(Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]), binary)
          } catch (e) {
            console.error(`[radio esterna] messaggio scartato: ${e instanceof Error ? e.message : String(e)}`)
          }
        })
        ws.on('close', () => h.close())
        ws.on('error', () => ws.terminate())
        // connessioni morte (4G caduto): chiuse dopo 30 secondi senza risposta; sessione scaduta o ruolo cambiato
        let alive = true
        ws.on('pong', () => (alive = true))
        const ping = setInterval(() => {
          if (!alive) return ws.terminate()
          const now = users.session(token)
          if (!now || !can(now, 'microfono')) return ws.close(4003, 'sessione scaduta')
          alive = false
          ws.ping()
        }, 15_000)
        ws.on('close', () => clearInterval(ping))
      })
    }
    if (url.pathname === '/ws/ospite') {
      const invite = guests?.validInvite(url.searchParams.get('t'))
      if (!guests || !invite || !sameOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
        return socket.destroy()
      }
      // chi ha un link non può aprire connessioni senza fine (memoria del server)
      const ip = indirizzoLimite(clientIp(req))
      if ((guestSockets.get(ip) ?? 0) >= MAX_GUEST_SOCKETS_PER_IP) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n')
        return socket.destroy()
      }
      const g = guests
      const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
      guestSockets.set(ip, (guestSockets.get(ip) ?? 0) + 1)
      const release = (): void => {
        const n = (guestSockets.get(ip) ?? 1) - 1
        if (n > 0) guestSockets.set(ip, n)
        else guestSockets.delete(ip)
      }
      socket.once('close', release)
      return wss.handleUpgrade(req, socket, head, (ws) => wire(ws, g.attach(ws, invite, host || undefined)))
    }
    socket.destroy()
  } catch (e) {
    console.error(`[ws] richiesta di collegamento non valida: ${e instanceof Error ? e.message : String(e)}`)
    socket.destroy()
  }
})

// ---------- server interno (Liquidsoap) ----------

/** true mentre esternaCambia passa a onLqEvent l'inizio o la fine di tutta la diretta esterna. */
let esternaEvento = false

/**
 * Un ingresso delle esterne (BUTT/Larix o l'app Radio Esterna) è entrato o uscito dall'onda.
 * La diretta esterna comincia col primo e finisce quando non c'è più nessuno: se LindoDJ chiude BUTT
 * mentre RickyDJ è in onda con l'app, per il server la diretta continua (allarme, riconoscimento dei brani,
 * registrazione, titoli). Vedi esterneInOnda.ts.
 */
function esternaCambia(chi: IngressoEsterna, on: boolean, dj: string | null): void {
  const c = esterneInOnda.cambia(chi, on, dj)
  if (c.iniziata) storicoEsterne.inizio()
  if (c.finita) storicoEsterne.fine()
  if (c.iniziata || c.finita) {
    esternaEvento = true
    try {
      onLqEvent(c.iniziata ? 'esterna_collegata' : 'esterna_scollegata', c.iniziata ? (dj ?? '') : '')
    } finally {
      esternaEvento = false
    }
    return
  }
  // l'altra esterna resta in onda: si aggiorna solo chi si sente adesso
  esternaDj = c.dj
  const nomi: Record<IngressoEsterna, string> = { butt: 'BUTT/Larix', app: 'app Radio Esterna' }
  console.log(`[esterna] ${nomi[chi]} ${on ? 'in onda' : 'non più in onda'}${dj ? ` (${dj})` : ''}: resta in onda la diretta esterna con ${c.inOnda ? nomi[c.inOnda] : '?'}${c.dj ? ` (${c.dj})` : ''}`)
  if (on && chi === 'app') {
    // l'app copre BUTT: lo si dice come per ogni esterna che va in onda
    alarms.onEvent('esterna_collegata', dj ?? '')
  }
  if (!on && c.inOnda === 'app' && esternaTitolo) {
    // se n'è andato BUTT: torna il titolo dell'app
    setNowPlaying({ artist: '', title: esternaTitolo, duration: 0, at: Date.now(), source: 'esterna' })
  }
  if (!on && c.inOnda === 'butt') {
    // se n'è andata l'app: BUTT forse non manda titoli, si riparte col titolo parlato se serve
    spoken.esternaConnected(Date.now())
  }
  spokenTick()
}

/** Evento da Liquidsoap (o dall'app Radio Esterna, che entra e esce dall'onda come le altre esterne). */
function onLqEvent(kind: string, detail: string): void {
  if (kind === 'autonoma_brano') return auto.onTrackStart(detail)
  if (kind === 'riserva_brano') {
    auto.onReserveStart(detail)
    return logPlay('riserva', detail)
  }
  if (kind === 'esterna_titolo') {
    // titolo mandato dall'app dell'esterna (BUTT, Larix…): da qui in poi vale il suo
    let m: Parameters<typeof appTitle>[0] = {}
    try {
      m = JSON.parse(detail || '{}') as typeof m
    } catch {
      // titolo non leggibile: si ignora
    }
    const t = appTitle(m)
    // con l'app Radio Esterna in onda BUTT non si sente: i suoi titoli non vanno in onda
    if (t && esternaSince !== null && esterneInOnda.inOnda() !== 'app') {
      spoken.esternaAppTitle()
      setNowPlaying({ ...t, duration: 0, at: Date.now(), source: 'esterna' })
    }
    return
  }
  // audio dell'app Radio Esterna collegato o caduto (non vuol dire in onda: lo decide chi è fuori)
  // silenzio dall'app Radio Esterna (10 secondi) e audio tornato: decide appEsterna (scelta 2 di cristian)
  if (kind === 'app_silenzio' || kind === 'app_voce') return appEsterna.setSilenzio(kind === 'app_silenzio')
  if (kind === 'app_collegata' || kind === 'app_scollegata') {
    // le statistiche del collegamento (collegamentoEsterna) le aggiorna appEsterna (onAudio): HTTPS o WebRTC
    appEsterna.setAudio(kind === 'app_collegata')
    return
  }
  // BUTT, Larix… (ingresso "esterna" di Liquidsoap): conta insieme all'app Radio Esterna, vedi esternaCambia
  if ((kind === 'esterna_collegata' || kind === 'esterna_scollegata') && !esternaEvento) {
    return esternaCambia('butt', kind === 'esterna_collegata', detail || null)
  }
  if (riconoscimentoAttivo && kind === 'esterna_collegata') esterne.setActive(true)
  if (kind === 'esterna_scollegata') esterne.setActive(false)
  // ogni esterna in onda si registra da sola, anche fuori dagli orari dei programmi (vedi puntate.ts)
  if (kind === 'esterna_collegata' || kind === 'esterna_scollegata') recorder?.setEsterna(kind === 'esterna_collegata')
  if (kind === 'esterna_collegata') esternaSince = Date.now()
  if (kind === 'esterna_collegata') esternaDj = detail || null
  // la sorgente del server non è più in onda: il brano in corso finisce qui
  if (kind === 'esterna_collegata') playLog.end()
  if (kind === 'studio_connesso') playLog.end(['riserva'])
  if (kind === 'studio_connesso' || kind === 'esterna_collegata') auto.reserveStopped()
  if (kind === 'studio_connesso' || kind === 'studio_scollegato') collegamentoStudio.collegata(kind === 'studio_connesso')
  // riavvio veloce della regia (o del motore standalone): gli avvisi "connesso" e "scollegato" possono arrivare scambiati
  // e l'allarme restava acceso con la regia in onda. Svuotata la riserva audio si chiede al mixer com'è davvero.
  if (kind === 'studio_connesso' || kind === 'studio_scollegato') {
    clearTimeout(ricontrolloStudio)
    if (kind === 'studio_scollegato') ricontrolloStudio = setTimeout(() => void ricontrollaStudio(), RICONTROLLO_STUDIO_MS)
  }
  if (kind === 'esterna_scollegata') esternaSince = null
  if (kind === 'esterna_collegata') spoken.esternaConnected(Date.now())
  if (kind === 'esterna_scollegata') spoken.esternaDisconnected()
  if (kind === 'studio_connesso') spoken.studioConnected()
  alarms.onEvent(kind, detail)
  if (kind === 'esterna_scollegata' || kind === 'studio_connesso') tornaTitoloRegia()
  spokenTick()
}

let ricontrolloStudio: NodeJS.Timeout | undefined
/** Più della riserva audio di Liquidsoap (10 s), meno dell'attesa dell'allarme (30 s). */
const RICONTROLLO_STUDIO_MS = (Number(env('SRT_BUFFER_SECONDS', '10')) || 10) * 1000 + 5000
async function ricontrollaStudio(): Promise<void> {
  const st = (await fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.json())
    .catch(() => null)) as { studio?: boolean } | null
  if (st?.studio) onLqEvent('studio_connesso', '')
}

// ---------- collegamento con Claude: strumenti di sola lettura (vedi mcp.ts) ----------

/** Data da un argomento (ISO o "2026-12-17T00:00"); undefined se manca o non è valida. */
function dataArg(v: unknown): Date | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? undefined : d
}
const iso = (t: number | null | undefined): string | null => (t ? new Date(t).toISOString() : null)

function strumentiMcp(): StrumentoMcp[] {
  return [
    {
      name: 'stato_server',
      description:
        'Stato attuale del server della radio: versione, chi è in onda (regia dello studio, diretta esterna, diretta autonoma), ' +
        'allarmi aperti, registrazioni in corso, spazio su disco, canali di notifica.',
      inputSchema: { type: 'object', properties: {} },
      run: async () => {
        const ls = await fetch(`${LIQUIDSOAP}/stato`, { signal: AbortSignal.timeout(3000) })
          .then((r) => r.json())
          .catch(() => null)
        return {
          ora: new Date().toISOString(),
          versione: aggiornamento.stato().attuale ?? null,
          allarmi: alarms.status(),
          liquidsoap: ls,
          regia: lastStudio,
          // quello che sentono gli ascoltatori (anche con un'esterna in onda); l'ultimo titolo mandato dalla regia è a parte
          titolo_in_onda: (() => {
            const c = nowPlaying.current()
            return c ? { artist: c.artist, title: c.title, fonte: c.source, at: iso(c.at) } : null
          })(),
          titolo_regia: lastMetadata,
          esterna: esternaSince ? { da: iso(esternaSince), dj: esternaDj, ingresso: esterneInOnda.inOnda() } : null,
          registrazioni_in_corso: (recorder?.recording() ?? []).map((r) => ({ ...r, titolo: programs.episode(r.episodeId)?.title, fine_massima: iso(r.to) })),
          registrazione_puntate: recorder ? 'accesa' : 'spenta (REGISTRAZIONE_PUNTATE=no)',
          disco: disk.check() ?? 'spazio sufficiente',
          notifiche: notifier.channels()
        }
      }
    },
    {
      name: 'registro_server',
      description:
        'Righe del registro del servizio di controllo del server (eventi di Liquidsoap, registrazioni, accessi, errori, avvisi), ' +
        'dalla più vecchia alla più recente, ora in UTC. Si conserva circa una settimana. ' +
        'Esempi di "cerca": "puntate" (registrazioni), "evento" (collegamenti di regia ed esterne), "esterna", "errore", "ffmpeg".',
      inputSchema: {
        type: 'object',
        properties: {
          cerca: { type: 'string', description: 'Testo che la riga deve contenere (maiuscole e minuscole uguali).' },
          da: { type: 'string', description: 'Da questa ora (ISO 8601, es. 2026-12-16T23:00:00Z).' },
          a: { type: 'string', description: 'Fino a questa ora (ISO 8601).' },
          ultime: { type: 'number', description: 'Quante righe al massimo, prese dalla fine (predefinito 200, massimo 5000).' }
        }
      },
      run: (a) => {
        const righe = registroServer.leggi({ cerca: typeof a.cerca === 'string' ? a.cerca : undefined, da: dataArg(a.da), a: dataArg(a.a), ultime: Number(a.ultime) || 200 })
        return righe.length ? righe.map((r) => `${r.ora} ${r.testo}`).join('\n') : 'Nessuna riga trovata.'
      }
    },
    {
      name: 'programmi_e_puntate',
      description:
        'Programmi della radio con orari e puntate (registrazioni in corso, bozze da rivedere, pubblicate, ritirate). ' +
        'Le dirette esterne fuori dagli orari finiscono nel programma nascosto "dirette-esterne".',
      inputSchema: {
        type: 'object',
        properties: {
          programma: { type: 'string', description: 'Id del programma (facoltativo: senza, tutti).' },
          ultime: { type: 'number', description: 'Puntate più recenti per programma (predefinito 10).' }
        }
      },
      run: (a) => {
        const n = Math.max(1, Math.min(Number(a.ultime) || 10, 200))
        return programs
          .list()
          .filter((p) => !a.programma || p.id === a.programma)
          .map((p) => ({
            id: p.id,
            titolo: p.title,
            pubblicato: p.published,
            registra_in_fascia: p.record,
            dallo_studio: p.studio,
            fasce: p.slots,
            puntate: programs
              .episodes(p.id)
              .sort((x, y) => y.recordedFrom - x.recordedFrom)
              .slice(0, n)
              .map((e) => ({
                id: e.id,
                titolo: e.title,
                stato: e.status,
                registrata_da: iso(e.recordedFrom),
                registrata_a: iso(e.recordedTo),
                secondi: e.length,
                byte: e.size,
                motivo: e.reason
              }))
          }))
      }
    },
    {
      name: 'brani_suonati',
      description: 'Brani mandati in onda dal server (diretta autonoma, musica di riserva, brani riconosciuti nelle esterne) in un intervallo.',
      inputSchema: {
        type: 'object',
        properties: {
          da: { type: 'string', description: 'Inizio (ISO 8601). Predefinito: 24 ore fa.' },
          a: { type: 'string', description: 'Fine (ISO 8601). Predefinito: adesso.' }
        }
      },
      run: (a) => {
        const fine = dataArg(a.a) ?? new Date()
        const inizio = dataArg(a.da) ?? new Date(fine.getTime() - 24 * 3600_000)
        return playLog.list(inizio, fine).slice(-1000)
      }
    }
  ]
}

const internalServer = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/internal/riserva') {
      const uri = await auto.nextReserve()
      res.writeHead(uri ? 200 : 404, { 'Content-Type': 'text/plain; charset=utf-8' })
      return void res.end(uri ?? '')
    }
    // Liquidsoap chiede se un'app delle dirette esterne può collegarsi (utenti DJ)
    if (req.method === 'POST' && req.url === '/internal/esterna-accesso') {
      const body = await readJson(req)
      const nome = await djUsers.check(String(body.user ?? ''), String(body.password ?? ''), String(body.address ?? ''))
      console.log(`[esterna] accesso ${nome === null ? 'rifiutato' : 'accettato'}: ${nome || String(body.user ?? '')} da ${body.address ?? '?'}`)
      return json(res, nome === null ? 403 : 200, { ok: nome !== null, nome: nome ?? '' })
    }
    if (req.method === 'POST' && req.url === '/internal/event') {
      const body = await readJson(req)
      const kind = String(body.kind ?? '')
      // esterna da BUTT, Larix…: Liquidsoap non sa chi è, lo sa il controllo dall'ultimo accesso accettato
      if (kind === 'esterna_collegata' && !body.detail && djUsers.lastLogin) body.detail = djUsers.lastLogin
      console.log(`[evento] ${kind} ${body.detail ?? ''}`)
      onLqEvent(kind, String(body.detail ?? ''))
      return json(res, 200, { ok: true })
    }
    return json(res, 404, { error: 'non trovato' })
  } catch (e) {
    return json(res, 400, { error: e instanceof Error ? e.message : String(e) })
  }
})

// avvio finito quando sono aperte tutte e due le porte: da lì un errore imprevisto non fa più ripartire il controllo
let porteAperte = 0
const portaAperta = (): void => {
  if (++porteAperte === 2) erroriImprevisti.pronto()
}
publicServer.listen(PUBLIC_PORT, () => {
  console.log(`Controllo in ascolto sulla porta ${PUBLIC_PORT}${tls ? ' (HTTPS)' : ''}`)
  portaAperta()
})
internalServer.listen(INTERNAL_PORT, () => {
  console.log(`Eventi interni sulla porta ${INTERNAL_PORT}`)
  portaAperta()
})

const shutdown = async (): Promise<void> => {
  video?.stop()
  labelBot?.stop()
  announcer.stop()
  await recorder?.stop().catch(() => {})
  playLog.end()
  // gli ascolti HLS in corso si registrano fino a qui
  try {
    collectSessions(true)
  } catch {
    // niente: al massimo si perde qualche ascolto
  }
  publicServer.close()
  internalServer.close()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
