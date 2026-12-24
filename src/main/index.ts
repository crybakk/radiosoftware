import type { ManagedProgramInput } from '../core/ponteClient'
import { rimettiInLibreria, spostaNegliScarti } from './pulizia'
import { app, BrowserWindow, dialog, ipcMain, MessageChannelMain, net, protocol, shell, utilityProcess } from 'electron'
import { spawn } from 'node:child_process'
import { expandEvent, newsTrack, voiceTrack } from '../core/eventActions'
import { fillTemplate, programContext, Synth, type AnnounceContext, type VoiceSettings } from '../../ponte/controllo/src/sintesi.ts'
import { NewsFetcher, type NewsSource } from '../core/news'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import { StudioRecorder } from '../core/registratore'
import { cartellaInUso, provaCartella } from '../core/cartellaRegistrazioni'
import { RegistrazioneProgrammi } from '../core/registrazioneProgrammi'
import { logToCsv } from '../core/csv'
import { quarterRange, siaeCsv, siaeRows } from '../core/siae'
import { syncServerPlays } from '../core/serverPlays'
import { MusicBrainzService } from './musicbrainz'
import { MusicBrainz } from '../core/musicbrainz'
import { tagWorkers, type TagService } from './tagServices'
import { fpcalcPath } from './fpcalc'
import { AcoustId } from '../core/acoustid'
import { AiService, previewCounts } from './ai'
import { llamaEngine } from './llm'
import { processEngine, type ChildLike } from './llmProcess'
import { processTtsEngine, type TtsChild } from './ttsProcess'
import { registro, sentinella } from './registro'
import { AiTitoliService } from './aiTitoli'
import { exportTitoliPerClaude, leggiRispostaClaude, TITOLI_PER_FILE } from '../core/aiTitoli'
import { AI_LABEL, cleanPlan, exportForClaude, parseImportedPlan, planEvents, summarize, type AiPlan } from '../core/aiRotation'
import { RadioDb, type TrackEdit, type TrackSearch } from '../core/db'
import { RotationService } from '../core/rotationService'
import type { ScheduledEvent, Settings, Track, TrackKind } from '../core/types'
import { bassaPriorita } from '../core/priorita'
import { UplinkProcesso, type FiglioUplink } from './uplinkProcesso'
import { LibraryService } from './library'
import { VoiceTuning, type NightChild } from './voceAffina'
import { leggiTutto, serveFile } from './media'
import { canaleProcesso } from './djAnalyzer'
import { fileURLToPath } from 'node:url'
import { dentroCartella, paginaRegia } from '../core/finestraSicura'
import { applyPendingRestore, PonteService, type StudioReport } from './ponte'
import { ReplicheCache } from '../core/replicheCache'
import { flussoConRipresa } from '../core/flussoRipresa'
import { ServerLibrarySync } from './serverSync'
import { controllaAttivazione } from './attivazione'
import { Aggiornamenti } from './aggiornamenti'
import { usaLibreriaDelServer } from '../core/serverLibrary'
import { ritrovaBrani } from '../core/scanner'
import { impostazioniDaPagina, impostazioniPerPagina, PORTA_MOTORE, serverMotore, voceDaPagina } from './serverMotore'
import { adattaAlPc, adattaDati, importFallito, mettiDaParte, rispostaImport } from './importaDati'
import { cartelleDaAggiungere, guardiano, impostazioniMotore, motivoFermo, motoreDaAmbiente } from './motore'
import type { RemoteCommand, RemoteState } from '../core/remote'

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])

// Cartella dati alternativa (prove, installazione portatile)
if (process.env.RADIO_DATA_DIR) app.setPath('userData', process.env.RADIO_DATA_DIR)

/** Motore musicale del server standalone (null = regia normale con la sua finestra), vedi motore.ts. */
const motore = motoreDaAmbiente(process.env)
if (motore) app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

/** Con quante canzoni caricate dal pannello si rifà la coda automatica (libreria che sta nascendo). */
const RIFAI_CODA = new Set([2, 4, 8, 16, 32])

/** Errore che ferma l'avvio: una finestra nella regia, una riga nel registro del contenitore nel motore. */
function erroreAvvio(titolo: string, testo: string): void {
  if (motore) console.error(`[motore] ${titolo}: ${testo}`)
  else dialog.showErrorBox(titolo, testo)
}

/** Pausa del lavoro in sottofondo attorno a un cambio di brano (parte un minuto prima del cambio). */
const PAUSA_FONDO_CAMBIO_MS = 90_000

// Un'unica istanza: due regie aperte sullo stesso database sarebbero un disastro in onda.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

function ffmpegPath(): string | null {
  const p = ffmpegStatic as unknown as string | null
  return p ? p.replace('app.asar', 'app.asar.unpacked') : null
}

/** Thread dell'analisi DJ: nell'installazione sta fuori dall'archivio asar, con essentia.js. */
function djWorkerUrl(): URL {
  return new URL(new URL('./djWorker.js', import.meta.url).href.replace('/app.asar/', '/app.asar.unpacked/'))
}

/** Modello della piccola AI dei battiti: nell'installazione in resources/modelli, in sviluppo nella cartella modelli. */
function beatModelPath(): string {
  const file = 'beat-this-small.onnx'
  return app.isPackaged ? join(process.resourcesPath, 'modelli', file) : join(app.getAppPath(), 'modelli', file)
}

let win: BrowserWindow | null = null
/** Registro degli errori della regia, quando è pronto (per gli eventi della finestra). */
let regLog: ((riga: string) => void) | null = null
const RENDERER_FILE = join(import.meta.dirname, '../renderer/index.html')
// l'indirizzo di sviluppo vale solo quando il programma non è installato
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL

/** Da chiamare quando la finestra della regia ha finito di caricarsi (la imposta l'avvio). */
let finestraCaricata: (() => void) | null = null

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'Radio Regia',
    // motore del server: la finestra c'è (dentro gira la messa in onda) ma non si disegna
    show: !motore,
    backgroundColor: '#111418',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      // la messa in onda non deve rallentare quando la finestra è ridotta a icona
      backgroundThrottling: false
    }
  })
  if (!motore) win.maximize()
  win.webContents.setWindowOpenHandler(({ url }) => {
    // solo pagine web: un link file:// o di un altro programma non deve aprirsi da qui
    if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // la finestra mostra solo la regia: un file o un link trascinati sopra non la sostituiscono
  win.webContents.on('will-navigate', (e, url) => {
    if (!paginaRegia(url, RENDERER_FILE, DEV_URL)) e.preventDefault()
  })
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  if (DEV_URL) void win.loadURL(DEV_URL)
  else void win.loadFile(RENDERER_FILE)
  win.on('closed', () => (win = null))
  // finestra (ri)caricata: le serve una porta nuova per mandare l'audio al processo di invio al server
  win.webContents.on('did-finish-load', () => finestraCaricata?.())
  // finestra bloccata: resta traccia nel registro, per capire cosa la tiene ferma
  win.on('unresponsive', () => regLog?.('la finestra della regia non risponde'))
  win.on('responsive', () => regLog?.('la finestra della regia risponde di nuovo'))
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

/** Data locale (ora italiana del computer) in formato AAAA-MM-GG, per i nomi dei file. */
function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// solo la prima istanza apre database, ponte e finestra
if (primary) app.whenReady().then(async () => {
  if (motore) {
    const motivo = motivoFermo(motore)
    if (motivo) {
      // si resta accesi senza fare niente: salvando la chiave dal pannello il contenitore riparte con quella nuova
      console.error(`[motore] fermo: ${motivo}`)
      setInterval(() => {}, 3600_000)
      return
    }
  }
  // senza chiave di attivazione valida la regia installata non parte
  if (!(await controllaAttivazione(app.getPath('userData')))) {
    app.quit()
    return
  }
  let restoredFrom: string | null = null
  try {
    restoredFrom = applyPendingRestore(app.getPath('userData'))
  } catch (e) {
    erroreAvvio('Ripristino non riuscito', e instanceof Error ? e.message : String(e))
    if (motore) importFallito(app.getPath('userData'))
  }
  const db = new RadioDb(join(app.getPath('userData'), 'radio.db'))
  // server standalone: sono arrivati i dati della regia di oggi, da adattare ai percorsi di qui
  // (o, in una regia aggiunta a uno standalone, i dati di quel server)
  const importa = db.importDaFare()
  // un backup arriva dal server: gli eventi con un comando esterno ripartono spenti
  let commandEventsOff: string[] = []
  try {
    if (restoredFrom || importa) commandEventsOff = db.disableCommandEvents()
  } catch (e) {
    // meglio non partire che lasciare accesi comandi arrivati con un backup
    erroreAvvio('Ripristino non sicuro', e instanceof Error ? e.message : String(e))
    app.exit(1)
    return
  }
  if (motore && importa && !adattaDati(db, app.getPath('userData'), motore.cartelle)) {
    app.exit(1)
    return
  }
  if (!motore && importa) {
    if (!adattaAlPc(db, app.getPath('userData'), join(app.getPath('music'), 'Radio'))) {
      app.relaunch()
      app.exit(1)
      return
    }
    restoredFrom = null
    // musica già su questo PC (stessa libreria, o copiata con un disco USB): si riconosce subito
    await ritrovaBrani(db)
  }
  db.closeDanglingLog(new Date())
  if (motore) {
    db.saveSettings(impostazioniMotore(motore, db.getSettings()))
    for (const f of cartelleDaAggiungere(motore, db.listFolders())) db.addFolder(f.path, f.kind)
    usaLibreriaDelServer(motore.cartelle[0].path)
    // i brani già sul server si ritrovano prima che parta la musica
    if (importa) console.log(`[motore] dati della regia portati qui: ${await ritrovaBrani(db)} brani ritrovati`)
  }
  const voiceTuningDir = join(app.getPath('userData'), 'voce-affina')
  // analisi per il Mix DJ in un processo a parte: la piccola AI dei battiti riparte pulita a ogni riavvio
  const djAvvio = canaleProcesso((data) => {
    const child = utilityProcess.fork(fileURLToPath(djWorkerUrl()), [], {
      serviceName: 'Radio Regia analisi Mix DJ',
      env: { ...process.env, RADIO_DJ_DATI: JSON.stringify(data) }
    })
    // analisi in sottofondo: priorità bassa, la messa in onda passa prima
    child.once('spawn', () => bassaPriorita(child.pid))
    return child
  })
  const library = new LibraryService(db, ffmpegPath(), djWorkerUrl(), (riga) => log(riga), beatModelPath(), join(voiceTuningDir, 'voce-testa.json'), djAvvio)
  // affinamento dell'AI della voce sui brani della radio: di notte (2-6), in un processo a parte a priorità bassa
  const voiceTuning = new VoiceTuning({
    db,
    dir: voiceTuningDir,
    modelsDir: dirname(beatModelPath()),
    ffmpeg: ffmpegPath(),
    spawn: () => utilityProcess.fork(join(import.meta.dirname, 'voceNotte.js'), [], { serviceName: 'Radio Regia affinamento voce' }) as unknown as NightChild,
    onHead: () => library.voiceHeadChanged(),
    onChange: (text) => library.setVoiceTuning(text),
    log: (riga) => log(riga)
  })
  if (!motore) library.setVoiceTuning(voiceTuning.text())
  // nel motore del server niente affinamento notturno: è un lavoro pesante per un'AI locale
  if (!motore) voiceTuning.start()
  app.on('will-quit', () => voiceTuning.stop())
  const rotation = new RotationService(db)
  // invio dell'audio al server in un processo a parte: la finestra gli parla direttamente, così un fermo del
  // processo principale (controllo della libreria, database, disco) non fa più cadere il collegamento
  const collegaPortaUplink = (figlio: FiglioUplink): void => {
    if (!win || win.isDestroyed()) return
    try {
      const { port1, port2 } = new MessageChannelMain()
      figlio.postMessage({ type: 'porta' }, [port2])
      win.webContents.postMessage('uplink:porta', null, [port1])
    } catch (e) {
      log(`porta per l'invio al server non creata: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const uplinkProcesso = new UplinkProcesso({
    avvia: () => {
      const figlio = utilityProcess.fork(join(import.meta.dirname, 'uplinkWorker.js'), [], { serviceName: 'Radio Regia invio al server' })
      return figlio as unknown as FiglioUplink
    },
    ffmpeg: ffmpegPath() ?? 'ffmpeg',
    log: (riga) => log(riga),
    nuovoFiglio: (f) => collegaPortaUplink(f)
  })
  finestraCaricata = () => collegaPortaUplink(uplinkProcesso.figlioAttuale())
  const ponte = new PonteService(db, app.getPath('userData'), ffmpegPath(), (riga) => log(riga), uplinkProcesso, motore?.mixerHost)
  // registrazione in regia dei programmi fatti dallo studio (stesso audio che va al ponte)
  // la cartella si può cambiare dalle Impostazioni; se quella scelta non si raggiunge si registra in quella di base
  const cartellaRegistrazioniBase = join(app.getPath('userData'), 'registrazioni')
  const cartellaRegistrazioni = (): ReturnType<typeof cartellaInUso> => cartellaInUso(db.getSettings().cartellaRegistrazioni, cartellaRegistrazioniBase)
  const studioRecorder = new StudioRecorder({
    dir: () => {
      const c = cartellaRegistrazioni()
      return { dir: c.dir, avviso: c.ripiego ? `Registro nella cartella di base: ${c.motivo}` : null }
    },
    ffmpeg: ffmpegPath() ?? 'ffmpeg',
    // nel registro della regia (logs/regia.log): prima finiva solo nella console e non si vedeva cosa era successo
    log: (riga) => regLog?.(riga)
  })
  const esternaChiesta = { at: 0, on: false }
  const registrazioni = new RegistrazioneProgrammi({
    log: (riga) => regLog?.(riga),
    recorder: studioRecorder,
    server: () => {
      const c = ponte.client()
      return c ? { fine: (f) => c.fineRegistrazione(f), upload: (f, body) => c.inviaRegistrazione(f, body) } : null
    },
    programs: () => ponte.listPrograms(),
    stateFile: join(app.getPath('userData'), 'registrazioni.json'),
    // invio subito ma senza togliere tutta la banda del 4G alla diretta
    maxKbps: 3000,
    // con un'esterna già in onda all'orario la regia non registra (il programma si fa da fuori)
    esternaInOnda: async () => {
      if (ponte.getStatus().esterna?.inOndaDavvero) return true
      // BUTT/Larix li sa solo il server: si chiede al massimo ogni 30 secondi (il 4G costa)
      if (Date.now() - esternaChiesta.at < 30_000) return esternaChiesta.on
      try {
        esternaChiesta.on = !!(await ponte.remoteState()).externalConnected
      } catch {
        esternaChiesta.on = false
      }
      esternaChiesta.at = Date.now()
      return esternaChiesta.on
    }
  })
  // notiziari: scaricati al momento, uno per fonte (l'ultimo)
  const newsDir = join(app.getPath('userData'), 'notiziari')
  const news = new NewsFetcher(newsDir)
  // voce sintetica: voci scaricate la prima volta, annunci prodotti al momento (gli ultimi restano pronti)
  const voicesDir = join(app.getPath('userData'), 'voci')
  const announceDir = join(app.getPath('userData'), 'annunci')
  // il motore della voce gira in un processo a parte (vedi ttsProcess.ts): nello stesso processo dell'analisi
  // del Mix DJ le due copie di ONNX Runtime si scontrano e la regia si chiudeva al primo annuncio
  const ttsEngine = processTtsEngine({
    spawn: () => {
      const child = utilityProcess.fork(join(import.meta.dirname, 'ttsWorker.js'), [], { serviceName: 'Radio Regia voce', stdio: 'pipe' })
      let tail = ''
      const keep = (d: Buffer): void => {
        tail = (tail + d.toString('utf8')).slice(-8000)
      }
      child.stdout?.on('data', keep)
      child.stderr?.on('data', keep)
      return Object.assign(child, { lastOutput: () => tail }) as unknown as TtsChild
    },
    log: (riga) => log(riga)
  })
  app.on('will-quit', () => ttsEngine.stop())
  const synth = new Synth({ voicesDir, outDir: announceDir, ffmpeg: ffmpegPath() ?? 'ffmpeg', engine: ttsEngine, log: (riga) => log(riga) })
  type Ctx = Pick<AnnounceContext, 'track' | 'nextTrack'> & { radio?: string; startAt?: string }
  /**
   * Annuncio pronto da mandare in onda: riempie le parti tra graffe e produce l'audio.
   * at = quando andrà in onda (es. dopo il brano in corso): {ora} dice quell'ora, non quella di adesso.
   * In onda si aggiunge il ritardo di chi ascolta in HLS (misurato dal server, scelta di cristian 07/12/2026):
   * {ora} è l'ora in cui lo sentono gli ascoltatori. Le prove dalle impostazioni dicono l'ora di adesso.
   */
  const speakTrack = async (text: string, ctx: Ctx, voice?: VoiceSettings, at?: Date, inOnda = true): Promise<{ track: Track | null; note: string }> => {
    const s = db.getSettings()
    const base = at && at.getTime() > Date.now() ? at : new Date()
    const now = inOnda ? new Date(base.getTime() + ponte.listenerDelaySeconds() * 1000) : base
    // programma in onda e prossimo: dal palinsesto del server, se raggiungibile (al massimo 3 secondi)
    let progs = { program: null as string | null, nextProgram: null as { title: string; at: Date } | null }
    if (/\{(prossimo_|ora_prossimo_)?programma\}/.test(text)) {
      try {
        progs = programContext(await Promise.race([ponte.listPrograms(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('lento')), 3000))]), now)
      } catch {
        // senza server le parti del programma restano vuote
      }
    }
    const filled = fillTemplate(text, { now, ...ctx, radio: ctx.radio ?? s.radioName, ...progs })
    if (!filled.text.replace(/[\s.,;:!?]/g, '')) return { track: null, note: 'testo vuoto' }
    const r = await synth.speak(filled.text, voice ?? s.voice)
    return {
      track: voiceTrack(filled.text, r.file, r.seconds),
      note: [filled.missing.length ? `non so ancora ${filled.missing.map((m) => `{${m}}`).join(', ')}: detto senza` : '', r.fallback ? `⚠ ${r.fallback}` : '']
        .filter(Boolean)
        .join(' · ')
    }
  }
  const newsForAir = async (src: NewsSource, ctx: Ctx = {}, at?: Date): Promise<{ track: Track | null; note: string }> => {
    const r = await news.forAir(src)
    if (!r.item && r.speak) {
      const v = await speakTrack(r.speak, ctx, undefined, at)
      return { track: v.track, note: r.note }
    }
    return { track: r.item ? newsTrack(src.name, r.item) : null, note: r.note }
  }
  ponte.applySettings(db.getSettings().ponte)
  const serverSync = new ServerLibrarySync(db, app.getPath('userData'), () => ponte.client(), (st) =>
    win?.webContents.send('serverSyncStatus', st)
  )
  const mb = new MusicBrainzService(db, (st) => win?.webContents.send('mbStatus', st), new MusicBrainz({ contact: () => db.getSettings().mbContact }), {
    client: new AcoustId(() => db.getSettings().acoustidKey.trim()),
    enabled: () => !!db.getSettings().acoustidKey.trim(),
    fpcalc: fpcalcPath
  })
  const tags = tagWorkers(db, (st) => win?.webContents.send('tagStatus', st))
  const tagWorker = (s: TagService) => tags.find((w) => w.service === s)!
  const scrivi = registro(join(app.getPath('userData'), 'logs'))
  // nel motore anche nel registro del contenitore (docker compose logs motore)
  const log = motore
    ? (riga: string): void => {
        console.log(`[motore] ${riga}`)
        scrivi(riga)
      }
    : scrivi
  regLog = log
  // processo principale fermo per più di 2 secondi (l'invio al server passa di qui: è un buco in onda): resta scritto
  // quanto e se c'era una registrazione in corso
  /** Passaggi del server in importazione (per il registro, quando la regia si ferma). */
  let importandoPassaggi = false
  sentinella(
    log,
    () => {
      const cosa = [studioRecorder.status().active ? 'registrazione' : '', library.attivita(), serverSync.attivita(), importandoPassaggi ? 'passaggi dal server' : ''].filter(Boolean)
      return cosa.length ? `in corso: ${cosa.join(', ')}` : ''
    },
    2000
  )
  // errori gravi nel registro, senza cambiare cosa fa la regia quando capitano
  process.on('uncaughtExceptionMonitor', (e) => log(`errore non gestito: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`))
  // la messa in onda gira nella finestra: se la finestra cade (memoria finita, errore grave) si ricarica da sola e
  // riparte com'era (AUTOMATICO resta AUTOMATICO). Prima restava bianca e in onda c'era silenzio fino a un riavvio a mano.
  // Al massimo 3 volte in 10 minuti, per non girare in tondo se cade sempre.
  const ricariche: number[] = []
  app.on('render-process-gone', (_e, wc, d) => {
    log(`finestra della regia chiusa: ${d.reason} (codice ${d.exitCode})`)
    if (d.reason === 'clean-exit' || !win || win.isDestroyed() || wc !== win.webContents) return
    const ora = Date.now()
    while (ricariche.length && ora - ricariche[0] > 10 * 60_000) ricariche.shift()
    if (ricariche.length >= 3) {
      log('la finestra della regia continua a cadere: non la ricarico più da sola, riavvia la regia')
      // nel motore del server non c'è nessuno a riavviarla: ci pensa Docker
      if (motore) app.exit(1)
      return
    }
    ricariche.push(ora)
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      log('ricarico la finestra della regia')
      if (DEV_URL) void win.loadURL(DEV_URL)
      else void win.loadFile(RENDERER_FILE)
    }, 1000)
  })
  app.on('child-process-gone', (_e, d) => log(`processo ${d.name ?? d.type} chiuso: ${d.reason} (codice ${d.exitCode})`))
  // l'AI gira in un processo a parte: se il motore nativo cade, la regia resta in onda
  const llm = processEngine({
    spawn: () => {
      const child = utilityProcess.fork(join(import.meta.dirname, 'llmWorker.js'), [], { serviceName: 'Radio Regia AI', stdio: 'pipe' })
      // gli ultimi messaggi del motore finiscono nel registro se il processo cade
      let tail = ''
      const keep = (d: Buffer): void => {
        tail = (tail + d.toString('utf8')).slice(-8000)
      }
      child.stdout?.on('data', keep)
      child.stderr?.on('data', keep)
      return Object.assign(child, { lastOutput: () => tail }) as unknown as ChildLike
    },
    fallback: llamaEngine(),
    log
  })
  const ai = new AiService({
    dir: join(app.getPath('userData'), 'ai'),
    engine: llm,
    onStatus: (st) => win?.webContents.send('aiStatus', st)
  })
  const aiTitoli = new AiTitoliService({
    db,
    engine: llm,
    modelPath: () => ai.modelPath,
    busy: () => ai.status().busy,
    onStatus: (st) => win?.webContents.send('aiTitoliStatus', st)
  })
  // cartella copiata all'ultimo momento: i suoi brani cercati anche su MusicBrainz, da soli
  library.onNewTracks = (ids) => void mb.lookup(ids)
  // brani caricati dal pannello e scaricati in regia: analisi, impronta e MusicBrainz da soli
  serverSync.onCatalogued = (ids) => {
    void library.analyzeAll()
    void mb.lookup(ids)
  }

  // brani suonati dal server (diretta autonoma, riserva) → registro di trasmissione
  let serverPlaysError: string | null = null
  const importServerPlays = async (): Promise<number> => {
    if (importandoPassaggi) return 0
    importandoPassaggi = true
    try {
      return await importaPassaggi()
    } finally {
      importandoPassaggi = false
    }
  }
  const importaPassaggi = async (): Promise<number> => {
    const c = ponte.client()
    if (!c) {
      serverPlaysError = 'ponte non configurato'
      return 0
    }
    try {
      const n = await syncServerPlays(db, c)
      serverPlaysError = null
      return n
    } catch (e) {
      serverPlaysError = e instanceof Error ? e.message : String(e)
      return 0
    }
  }
  const siaeReport = async (year: number, q: number) => {
    await importServerPlays()
    const [from, to] = quarterRange(year, q)
    const entries = db.listLog(from, to)
    const ids = [...new Set(entries.map((e) => e.trackId).filter((id): id is number => id != null))]
    const tracks = new Map(db.getTracks(ids).map((t) => [t.id, t]))
    return { rows: siaeRows(entries, tracks), serverError: serverPlaysError }
  }

  // ogni 10 minuti: nelle ore scelte invia al server i brani nuovi della selezione,
  // e scarica i brani suonati dal server
  const syncTimer = setInterval(() => {
    void serverSync.tick()
    void importServerPlays()
  }, 10 * 60_000)
  void importServerPlays()
  // regia aggiunta a uno standalone: jingle e spot subito
  if (!motore) setTimeout(() => void serverSync.prendiPiccoli().catch((e: unknown) => log(`jingle e spot dal server: ${e instanceof Error ? e.message : String(e)}`)), 30_000)
  // motore del server: la copia della libreria è spenta (la musica è già lì), ma le impronte per riconoscere i brani
  // nelle dirette esterne vanno date lo stesso al server
  const impronteTimer = motore
    ? setInterval(() => {
        const c = ponte.client()
        if (c) void serverSync.syncFingerprints(c, false).catch((e) => log(`impronte non mandate: ${e instanceof Error ? e.message : String(e)}`))
      }, 30 * 60_000)
    : null

  // repliche: nelle 3 ore prima la puntata si scarica sul PC e va in onda da lì (vedi replicheCache.ts)
  const replicheDir = join(app.getPath('userData'), 'repliche')
  ponte.repliche = new ReplicheCache(replicheDir, (u, init) => net.fetch(u, init), (riga) => log(riga))
  const preparaRepliche = (): void => {
    void ponte.preparaRepliche(db.listEvents()).catch((err) => log(`replica: puntate non preparate (${err instanceof Error ? err.message : err})`))
  }
  const replicheTimer = setInterval(preparaRepliche, 5 * 60_000)
  setTimeout(preparaRepliche, 30_000)

  /** Il file su disco di un indirizzo media:// (brano della libreria, notiziario, annuncio). */
  const percorsoMedia = (url: URL): string | null | 'vietato' => {
    if (url.host === 'file') {
      // notiziari scaricati e file scelti al loro posto: solo quelli, non file qualsiasi
      const path = decodeURIComponent(url.pathname.replace(/^\//, ''))
      const allowed = dentroCartella(path, newsDir) || dentroCartella(path, announceDir) || dentroCartella(path, replicheDir) || db.getSettings().news.some((n) => n.fallbackFile && n.fallbackFile === path)
      return allowed ? path : 'vietato'
    }
    const id = Number(url.pathname.replace(/^\//, ''))
    const track = Number.isFinite(id) ? db.getTrack(id) : null
    return track ? track.path : null
  }

  protocol.handle('media', async (request) => {
    const url = new URL(request.url)
    if (url.host === 'stream') {
      // flusso esterno: lo inoltriamo noi, così il browser non ha problemi di CORS
      const target = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (!/^https?:\/\//i.test(target)) return new Response('Indirizzo non valido', { status: 400 })
      try {
        // un file del server (es. la replica) si riprende da solo se la linea cade; le dirette passano com'è
        const upstream = await flussoConRipresa((u, init) => net.fetch(u, init), target, {
          headers: { 'Icy-MetaData': '0' },
          log: (riga) => log(`flusso ${target.slice(0, 120)}: ${riga}`)
        })
        return new Response(upstream.body, {
          status: upstream.status,
          headers: { ...upstream.headers, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
        })
      } catch {
        return new Response('Flusso non raggiungibile', { status: 502 })
      }
    }
    const path = percorsoMedia(url)
    if (path === 'vietato') return new Response('File non permesso', { status: 403 })
    if (!path) return new Response('Brano non trovato', { status: 404 })
    const res = serveFile(path, request)
    res.headers.set('Access-Control-Allow-Origin', '*')
    return res
  })

  const fromRegia = (e: Electron.IpcMainEvent): boolean => paginaRegia(e.senderFrame?.url ?? '', RENDERER_FILE, DEV_URL)
  /** Le stesse funzioni, per la pagina Musica del server standalone (quali può usare: serverMotore.ts). */
  const funzioni = new Map<string, (...args: never[]) => unknown>()
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>): void => {
    funzioni.set(channel, fn as (...args: never[]) => unknown)
    ipcMain.handle(channel, (e, ...args) => {
      // solo la pagina della regia può chiamare le funzioni del programma
      if (!paginaRegia(e.senderFrame?.url ?? '', RENDERER_FILE, DEV_URL)) throw new Error('richiesta non permessa')
      return fn(...(args as A))
    })
  }

  // libreria
  handle('listFolders', () => db.listFolders())
  handle('chooseAndAddFolder', async (kind: TrackKind) => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Scegli una cartella della libreria',
      properties: ['openDirectory', 'multiSelections']
    })
    if (!res.canceled)
      for (const p of res.filePaths) {
        db.addFolder(p, kind)
        // i brani della cartella nuova si leggono subito, senza aspettare "Aggiorna libreria"
        library.folderAdded(p)
      }
    return db.listFolders()
  })
  handle('removeFolder', (id: number) => {
    db.removeFolder(id)
    library.foldersChanged()
    return db.listFolders()
  })
  handle('scan', () => {
    void library.scan()
  })
  handle('libraryStatus', () => library.status())
  handle('search', (q: TrackSearch) => db.searchTracks(q))
  handle('getTrack', (id: number) => db.getTrack(id))
  handle('getTracks', (ids: number[]) => db.getTracks(ids))
  handle('categories', () => db.categories())
  handle('artists', () => db.artists())
  handle('cartelle', (parent?: string | null) => db.cartelle(typeof parent === 'string' ? parent : null))
  // playlist tue
  handle('listPlaylists', () => db.listPlaylists())
  handle('createPlaylist', (name: string) => db.createPlaylist(String(name ?? '')))
  handle('renamePlaylist', (id: number, name: string) => db.renamePlaylist(Number(id), String(name ?? '')))
  handle('deletePlaylist', (id: number) => db.deletePlaylist(Number(id)))
  handle('playlistTracks', (id: number) => db.playlistTracks(Number(id)))
  handle('addToPlaylist', (id: number, trackIds: number[]) =>
    db.addToPlaylist(Number(id), Array.isArray(trackIds) ? trackIds.map(Number).filter(Number.isFinite) : [])
  )
  handle('removeFromPlaylist', (itemId: number) => db.removeFromPlaylist(Number(itemId)))
  handle('movePlaylistItem', (itemId: number, delta: number) => db.movePlaylistItem(Number(itemId), delta < 0 ? -1 : 1))
  handle('setUserTag', (ids: number[], tag: string, on: boolean) => db.setUserTag(Array.isArray(ids) ? ids.map(Number) : [], String(tag ?? ''), !!on))
  handle('updateTrack', (id: number, edit: TrackEdit) => db.updateTrack(id, edit))
  // pulizia della libreria
  const ids = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [])
  handle('daControllare', () => db.daControllare())
  handle('doppioni', () => db.doppioni())
  handle('segnaRadiofonico', (v: number[], on: boolean) => db.segnaRadiofonico(ids(v), on !== false))
  handle('togliDallaLibreria', (v: number[]) => ({ fatti: db.togliDallaLibreria(ids(v)), errori: [] }))
  handle('spostaNegliScarti', (v: number[]) => spostaNegliScarti(db, ids(v)))
  handle('rimettiInLibreria', (v: number[]) => rimettiInLibreria(db, ids(v)))
  handle('toltiPerFintiApplausi', () => db.toltiPerFintiApplausi().length)
  handle('rimettiFintiApplausi', async () => {
    const r = await rimettiInLibreria(db, db.toltiPerFintiApplausi())
    // si riascoltano subito con il controllo nuovo (dopo analisi e impronte, se mancano)
    void library.analyzeAll()
    return r
  })
  handle('aiTitoliStatus', () => aiTitoli.status())
  handle('aiTitoliStart', (rifai?: boolean) => {
    if (rifai) db.resetAiTitoli()
    aiTitoli.start()
    return aiTitoli.status()
  })
  handle('aiTitoliStop', () => aiTitoli.stop())
  /** File con i titoli ancora da giudicare, per Claude in chat (una parte alla volta). */
  const titoliPerClaude = (): { nome: string; testo: string; brani: number; restanti: number } => {
    if (aiTitoli.status().running) throw new Error("l'AI della regia sta già analizzando i titoli: fermala prima di esportare")
    const tracks = db.pendingAiTitoli(TITOLI_PER_FILE)
    if (!tracks.length) throw new Error('tutti i titoli sono già stati controllati')
    const st = db.aiTitoliStats()
    const restanti = Math.max(0, st.total - st.done - tracks.length)
    return { nome: `titoli-per-claude_${localDay(new Date())}_da-${tracks[0].id}.md`, testo: exportTitoliPerClaude(tracks, restanti), brani: tracks.length, restanti }
  }
  const titoliDaClaude = (testo: string): { segnalati: number; parteCompleta: boolean; restanti: number } => {
    const r = leggiRispostaClaude(testo.slice(0, 5_000_000))
    const segnalati = db.salvaRispostaClaude(r.parte, r.segnalati)
    const st = db.aiTitoliStats()
    return { segnalati, parteCompleta: !!r.parte, restanti: Math.max(0, st.total - st.done) }
  }
  handle('titoliExportText', () => titoliPerClaude())
  handle('titoliImportText', (testo: string) => titoliDaClaude(String(testo ?? '')))
  handle('titoliExport', async () => {
    const t = titoliPerClaude()
    const res = await dialog.showSaveDialog(win!, {
      title: 'Esporta i titoli per Claude',
      defaultPath: t.nome,
      filters: [{ name: 'Testo Markdown', extensions: ['md'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, t.testo, 'utf8')
    return { file: res.filePath, brani: t.brani, restanti: t.restanti }
  })
  /** La risposta di Claude: i brani segnalati vanno in "Da controllare", gli altri della parte sono a posto. */
  handle('titoliImport', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Importa la risposta di Claude sui titoli',
      properties: ['openFile'],
      filters: [{ name: 'Risposta', extensions: ['json', 'md', 'txt'] }]
    })
    const file = res.canceled ? null : res.filePaths[0]
    if (!file) return null
    return titoliDaClaude(readFileSync(file, 'utf8'))
  })
  handle('toltiDallaLibreria', (text: string) => db.toltiDallaLibreria(String(text ?? '')))

  // impostazioni
  handle('getSettings', () => db.getSettings())
  handle('saveSettings', (patch: Partial<Settings>) => {
    const s = db.saveSettings(patch)
    if (patch.ponte) ponte.applySettings(s.ponte)
    return s
  })

  // eventi
  handle('listEvents', () => db.listEvents())
  handle('saveEvent', (e: Omit<ScheduledEvent, 'id'> & { id?: number }) => {
    db.saveEvent(e)
    // una replica appena programmata per le prossime ore: la puntata comincia subito a scaricarsi
    if (e.actions.some((a) => a.type === 'replay')) preparaRepliche()
    return db.listEvents()
  })
  handle('deleteEvent', (id: number) => {
    db.deleteEvent(id)
    return db.listEvents()
  })

  // rotazione e registro
  handle('fillQueue', (upcoming: { trackId: number; at: string }[], count: number, endBy?: string | null, from?: string | null) => {
    const tracks = new Map(db.getTracks(upcoming.map((u) => u.trackId)).map((t) => [t.id, t]))
    const planned = upcoming
      .filter((u) => tracks.has(u.trackId))
      .map((u) => ({ track: tracks.get(u.trackId)!, at: new Date(u.at) }))
    // i candidati della rotazione non hanno gli "uno" delle battute (servono al Mix DJ): si rileggono i brani scelti
    const end = endBy ? new Date(endBy) : null
    // da quando parte il primo brano scelto: lo sa la regia (conta anche annunci e notiziari in coda, che non sono in libreria)
    const start = from ? new Date(from) : null
    const picked = rotation.fill(
      planned,
      count,
      end && Number.isFinite(end.getTime()) ? end : null,
      start && Number.isFinite(start.getTime()) ? start : null
    )
    const full = new Map(db.getTracks(picked.filter((t) => t.id > 0).map((t) => t.id)).map((t) => [t.id, t]))
    return picked.map((t) => full.get(t.id) ?? t)
  })
  handle('logStart', (track: Track, at: string) => {
    // per i brani della libreria usiamo i dati aggiornati del database (autori, codici SIAE)
    const t = track.id > 0 ? (db.getTrack(track.id) ?? track) : track
    ponte.onTrackStart(t)
    const source = track.id > 0 ? 'regia' : track.kind === 'news' ? 'notiziario' : track.path.startsWith(announceDir) ? 'annuncio' : 'flusso esterno'
    return db.logStart(t, new Date(at), source)
  })
  handle('expandEvent', (event: ScheduledEvent, ctx: Ctx = {}) =>
    expandEvent(db, event, {
      voice: (text, at) => speakTrack(text, ctx, undefined, at),
      now: () => new Date(),
      startAt: ctx.startAt ? new Date(ctx.startAt) : undefined,
      replay: (programId, episodeId) => ponte.replayTrack(programId, episodeId),
      news: async (sourceId, at) => {
        const src = db.getSettings().news.find((n) => n.id === sourceId)
        if (!src) return { track: null, note: 'fonte non trovata (tolta dalle impostazioni?)' }
        return newsForAir(src, ctx, at)
      },
      runCommand: (command) => {
        const child = spawn(command, { shell: true, detached: true, windowsHide: true, stdio: 'ignore' })
        child.on('error', () => {})
        child.unref()
      }
    })
  )
  handle('listGenres', () => db.listGenres())
  handle('newsTest', (src: NewsSource) => newsForAir(src))
  handle('voiceList', () => synth.voices())
  handle('voiceInstall', (id: string) => synth.installVoice(id).then(() => synth.voices()))
  handle('voiceRemove', (id: string) => synth.removeVoice(id).then(() => synth.voices()))
  // prova dalle impostazioni o dall'evento: brano e artista di esempio se non c'è niente in onda
  handle('voiceTest', (text: string, voice?: VoiceSettings, ctx?: Ctx) =>
    speakTrack(text, ctx?.track ? ctx : { track: { title: 'Caruso', artist: 'Lucio Dalla' }, nextTrack: { title: 'Azzurro', artist: 'Adriano Celentano' }, radio: ctx?.radio }, voice, undefined, false)
  )
  handle('choosePath', async (kind: 'playlist' | 'folder' | 'audio') => {
    const res = await dialog.showOpenDialog(win!, {
      title: kind === 'folder' ? 'Scegli una cartella' : kind === 'audio' ? 'Scegli un file audio' : 'Scegli una playlist',
      properties: kind === 'folder' ? ['openDirectory'] : ['openFile'],
      filters:
        kind === 'folder'
          ? undefined
          : kind === 'audio'
            ? [{ name: 'Audio', extensions: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus'] }]
            : [{ name: 'Playlist', extensions: ['m3u', 'm3u8', 'pls'] }]
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  handle('logEnd', (logId: number, at: string, seconds: number) => {
    if (logId > 0) db.logEnd(logId, new Date(at), seconds)
  })
  handle('listLog', (from: string, to: string) => db.listLog(new Date(from), new Date(to)))
  // Mix DJ: tutto il file in una volta, letto dal processo principale. Scaricarlo con fetch() dall'indirizzo media://
  // ogni tanto non finiva mai (il Mix DJ aspettava 20 secondi e saltava il brano, con un buco in onda)
  handle('leggiMedia', async (indirizzo: string) => {
    const url = new URL(String(indirizzo))
    if (url.protocol !== 'media:' || url.host === 'stream') throw new Error('indirizzo non valido')
    const path = percorsoMedia(url)
    if (!path || path === 'vietato') throw new Error('file non permesso')
    if ((await stat(path)).size > 300 * 1024 * 1024) throw new Error('file troppo grande')
    const t0 = Date.now()
    const dati = new Uint8Array(await readFile(path))
    const ms = Date.now() - t0
    if (ms > 3000) log(`brano lento da leggere (${(ms / 1000).toFixed(1)} s, cartella sincronizzata o disco lento?): ${path}`)
    return dati
  })
  handle('registroRegia', (riga: string) => log(`messa in onda: ${String(riga).slice(0, 2000)}`))
  // il prossimo brano letto dal disco un minuto prima: se è lento a uscire (cartella sincronizzata, disco di rete)
  // resta scritto nel registro. I brani fino a 20 minuti li legge già in memoria la messa in onda (leggiMedia):
  // qui si leggono solo quelli lunghi (puntate), che restano sul disco.
  // Intanto il lavoro in sottofondo (analisi dei brani) si mette in pausa fino a poco dopo il cambio: disco e
  // processori liberi per la messa in onda.
  let preparazione: Promise<void> = Promise.resolve()
  handle('preparaBrano', (trackId: number) => {
    library.pausaFondo(PAUSA_FONDO_CAMBIO_MS)
    const t = db.getTrack(Number(trackId))
    if (!t || (t.duration > 0 && t.duration <= 20 * 60)) return
    preparazione = preparazione.then(async () => {
      try {
        const ms = await leggiTutto(t.path)
        if (ms > 3000) log(`brano lento da leggere (${(ms / 1000).toFixed(1)} s, cartella sincronizzata o disco lento?): ${t.path}`)
      } catch (e) {
        log(`brano non leggibile dal disco: ${t.path} (${e instanceof Error ? e.message : String(e)})`)
      }
    })
  })
  // «to» è la mezzanotte (esclusa) del giorno dopo l'ultimo scelto
  const logCsv = (from: string, to: string): { nome: string; testo: string } => ({
    nome: `registro_${localDay(new Date(from))}_${localDay(new Date(new Date(to).getTime() - 1))}.csv`,
    testo: logToCsv(db.listLog(new Date(from), new Date(to)))
  })
  handle('logCsvText', (from: string, to: string) => logCsv(from, to))
  handle('exportLogCsv', async (from: string, to: string) => {
    const csv = logCsv(from, to)
    const res = await dialog.showSaveDialog(win!, {
      title: 'Esporta registro di trasmissione',
      defaultPath: csv.nome,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, csv.testo, 'utf8')
    return res.filePath
  })

  // report SIAE e completamento dati
  handle('siaeReport', (year: number, q: number) => siaeReport(year, q))
  handle('siaeCsvText', async (year: number, q: number) => ({ nome: `SIAE_${year}_T${q}.csv`, testo: siaeCsv((await siaeReport(year, q)).rows) }))
  handle('exportSiaeCsv', async (year: number, q: number) => {
    const { rows } = await siaeReport(year, q)
    const res = await dialog.showSaveDialog(win!, {
      title: 'Salva il report SIAE',
      defaultPath: `SIAE_${year}_T${q}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, siaeCsv(rows), 'utf8')
    return res.filePath
  })
  handle('incompleteMusic', () => db.incompleteMusic())
  handle('mbStatus', () => mb.status())
  handle('mbStart', () => {
    void mb.start()
  })
  handle('mbStop', () => mb.stop())
  handle('tagStatus', () => tags.map((w) => w.status()))
  handle('tagStart', (s: TagService) => {
    void tagWorker(s).start()
  })
  handle('tagStop', (s: TagService) => tagWorker(s).stop())
  handle('tagRetry', (s: TagService) => tagWorker(s).retry())

  // rotazioni generate dall'AI
  // motore del server: niente AI locale (scelta di cristian, 23/12/2026). Senza nome del modello il pannello propone
  // solo il file per Claude
  handle('aiStatus', () => (motore ? { ...ai.status(), modelName: '', installed: false } : ai.status()))
  handle('aiDownload', () => {
    void ai.download()
  })
  handle('aiCancelDownload', () => ai.cancelDownload())
  handle('aiRemoveModel', () => ai.removeModel())
  handle('aiCancelGenerate', () => ai.cancelGeneration())
  handle('aiGenerate', async (description: string) => {
    if (aiTitoli.status().running) throw new Error("l'AI sta analizzando i titoli della libreria: fermala (Libreria → Pulizia) o aspetta che finisca")
    db.saveSettings({ aiDescription: description })
    return ai.generate(description, db.rotationCandidates('music'))
  })
  /** Ricontrolla un piano modificato a mano e ricalcola i brani di ogni fascia. */
  handle('aiPreview', (plan: AiPlan) => {
    const music = db.rotationCandidates('music')
    const r = cleanPlan(plan, summarize(music))
    return { ...r, ...previewCounts(r.plan, music), seconds: 0 }
  })
  /** File per far preparare il piano a Claude in chat (quando l'AI della regia non può girare). */
  handle('aiExport', async (description: string) => {
    db.saveSettings({ aiDescription: description })
    const res = await dialog.showSaveDialog(win!, {
      title: 'Esporta i dati per Claude',
      defaultPath: `rotazioni-per-claude_${localDay(new Date())}.md`,
      filters: [{ name: 'Testo Markdown', extensions: ['md'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, exportForClaude(description, summarize(db.rotationCandidates('music'))), 'utf8')
    return res.filePath
  })
  /** Lo stesso file per Claude, come testo: lo chiede il pannello del server, che lo fa scaricare. */
  handle('aiExportText', (description: string) => {
    const d = String(description ?? '').slice(0, 4000)
    db.saveSettings({ aiDescription: d })
    return exportForClaude(d, summarize(db.rotationCandidates('music')))
  })
  /** Il piano preparato da Claude (file .json, .md o .txt con il blocco JSON) → stessa anteprima dell'AI. */
  handle('aiImport', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Importa il piano di Claude',
      properties: ['openFile'],
      filters: [{ name: 'Piano', extensions: ['json', 'md', 'txt'] }]
    })
    const file = res.canceled ? null : res.filePaths[0]
    if (!file) return null
    const music = db.rotationCandidates('music')
    const r = cleanPlan(parseImportedPlan(readFileSync(file, 'utf8').slice(0, 2_000_000)), summarize(music))
    return { ...r, ...previewCounts(r.plan, music), seconds: 0 }
  })
  /** Crea gli eventi del piano; replace = toglie prima quelli creati dall'AI le volte precedenti. */
  handle('aiApply', (plan: AiPlan, replace: boolean) => {
    const { plan: clean } = cleanPlan(plan, summarize(db.rotationCandidates('music')))
    if (!clean.slots.length && !clean.announcements?.length) throw new Error('nessuna fascia da creare')
    if (replace) for (const e of db.listEvents()) if (e.label.startsWith(AI_LABEL)) db.deleteEvent(e.id)
    for (const e of planEvents(clean)) db.saveEvent(e)
    return db.listEvents()
  })
  handle('mbRetry', () => mb.retry())

  // aggiornamento della regia (solo quando si preme "Aggiorna")
  const aggiornamenti = new Aggiornamenti(
    (st) => win?.webContents.send('aggiornamento', st),
    (versione) => ponte.annunciaAggiornamento(versione)
  )
  // il motore si aggiorna insieme al server, dal pannello
  if (!motore) aggiornamenti.avvia()
  handle('aggiornamentoStato', () => aggiornamenti.get())
  handle('aggiornamentoScarica', () => aggiornamenti.prepara())
  handle('aggiornamentoInstalla', () => aggiornamenti.installa())
  handle('aggiornamentoControlla', () => aggiornamenti.controlla())
  handle('novitaInstallate', () => aggiornamenti.novitaInstallate())
  handle('novitaLette', () => aggiornamenti.novitaLette())

  // ponte
  handle('ponteStatus', () => ponte.getStatus())
  handle('ponteCapture', (active: boolean, sampleRate: number) => {
    studioRecorder.setSampleRate(active ? sampleRate : 0)
    return ponte.setCapture(active, sampleRate)
  })
  handle('ponteReport', (r: StudioReport) => ponte.setReport(r))
  handle('ponteBackupNow', () => ponte.backupNow())
  handle('ponteListBackups', () => ponte.listBackups())
  handle('ponteState', () => ponte.remoteState())
  handle('ponteSpokenTitle', () => ponte.spokenTitle())
  handle('ponteSetSpokenText', (testo: string) => ponte.setSpokenText(String(testo ?? '')))
  handle('ponteListPrograms', () => ponte.listPrograms())
  handle('programsManage', () => ponte.managePrograms())
  handle('programSave', (p: ManagedProgramInput) => ponte.saveProgram(p))
  handle('programDelete', (id: string) => ponte.deleteProgram(String(id)))
  handle('programArt', (id: string) => ponte.programArt(String(id)))
  /** Copertina scelta dal PC (PNG o JPG, massimo 5 MB). */
  handle('programChooseArt', async (id: string) => {
    const res = await dialog.showOpenDialog(win!, { title: 'Scegli la copertina', properties: ['openFile'], filters: [{ name: 'Immagini', extensions: ['jpg', 'jpeg', 'png'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    const data = readFileSync(res.filePaths[0])
    if (data.length > 5 * 1024 * 1024) throw new Error('immagine troppo grande (massimo 5 MB)')
    return ponte.setProgramArt(String(id), new Uint8Array(data))
  })
  handle('ponteListeners', (periodo: 'giorno' | 'settimana' | 'mese', data: string) => ponte.listenerStats(periodo, data))
  handle('ponteListenersExport', async (formato: 'excel' | 'pdf', periodo: 'giorno' | 'settimana' | 'mese', data: string) => {
    const file = await ponte.listenerExport(formato, periodo, data)
    const res = await dialog.showSaveDialog(win!, {
      title: formato === 'pdf' ? 'Salva il resoconto degli ascoltatori' : 'Salva le statistiche degli ascoltatori',
      defaultPath: join(app.getPath('documents'), file.name),
      filters: formato === 'pdf' ? [{ name: 'PDF', extensions: ['pdf'] }] : [{ name: 'Excel', extensions: ['xlsx'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, file.data)
    // si apre subito, così si vede cosa si è salvato
    void shell.openPath(res.filePath)
    return res.filePath
  })
  handle('ponteReplay', (programId: string, episodeId?: string) => ponte.replayTrack(programId, episodeId))
  handle('ponteTestNotification', () => ponte.testNotification())
  handle('ponteRestore', async (name: string) => {
    await ponte.prepareRestore(name)
    // nel server ci pensa Docker a riaprirlo (il tempo di rispondere al pannello)
    if (motore) return void setTimeout(() => app.quit(), 1500)
    app.relaunch()
    app.quit()
  })
  // regia aggiunta a un server standalone: si offre di prendere i suoi dati, poi si dice quanti brani mancano
  handle('standaloneStato', async () => {
    const c = motore ? null : ponte.client()
    const r = c ? await c.standalone().catch(() => null) : null
    if (!c || !r) return { offerta: null, mancano: 0 }
    const brani = db.braniImportati()
    if (!brani.length) return { offerta: r.quando ? { quando: r.quando, brani: r.file.length } : null, mancano: 0 }
    // presi: il server può buttare la sua copia
    if (r.quando) await c.standalonePresi().catch(() => undefined)
    const sul = new Set(r.file.map((f) => f.id))
    return { offerta: null, mancano: brani.filter((b) => b.path === null && sul.has(b.vecchio)).length }
  })
  handle('standalonePrendi', async () => {
    const c = motore ? null : ponte.client()
    if (!c) throw new Error('prima collega la regia al server')
    mettiDaParte(app.getPath('userData'), await c.standaloneDati())
    log('arrivati i dati del server standalone: riavvio la regia per usarli')
    app.relaunch()
    app.quit()
  })
  handle('restoredFrom', () => restoredFrom)
  handle('restoredEventsOff', () => commandEventsOff)

  // libreria del server (diretta autonoma)
  handle('serverSyncStatus', () => serverSync.status())
  handle('serverSyncList', (filter: 'esclusi' | 'tutti', q: string) => serverSync.list(filter, q))
  handle('serverSyncChoice', (id: number, choice: boolean | null) => serverSync.setChoice(id, choice))
  handle('serverSyncNow', () => serverSync.syncNow(true))
  handle('serverSyncConfirmRemove', () => serverSync.confirmRemovals())
  handle('serverSyncStop', () => serverSync.stop())
  handle('serverSyncExport', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Scegli il disco o la cartella dove copiare la selezione',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    return serverSync.exportTo(res.filePaths[0])
  })
  // audio della regia: al server va già per la sua porta (processo di invio); qui serve alla registrazione, e al
  // server solo se la finestra non ha ancora la porta
  ipcMain.on('uplink:pcm', (e, pcm: Uint8Array, giaInviato?: boolean) => {
    if (!fromRegia(e)) return
    if (giaInviato !== true) ponte.writePcm(pcm)
    studioRecorder.write(pcm)
  })

  // registrazione dei programmi dallo studio
  handle('registrazioniCartella', () => {
    const c = cartellaRegistrazioni()
    return { inUso: c.dir, base: cartellaRegistrazioniBase, scelta: db.getSettings().cartellaRegistrazioni, ripiego: c.ripiego, motivo: c.motivo }
  })
  handle('registrazioniScegliCartella', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Scegli la cartella dove salvare le registrazioni',
      defaultPath: cartellaRegistrazioni().dir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const dir = res.filePaths[0]
    const motivo = provaCartella(dir)
    return motivo ? { errore: `Non va bene: ${motivo}. Scegline un'altra.` } : { cartella: dir }
  })
  handle('registrazioniApriCartella', async (quale: 'in-uso' | 'base') => {
    const dir = quale === 'base' ? cartellaRegistrazioniBase : cartellaRegistrazioni().dir
    mkdirSync(dir, { recursive: true })
    const err = await shell.openPath(dir)
    if (err) throw new Error(err)
  })
  handle('registrazioneStato', () => registrazioni.status())
  handle('registrazioneRegistra', (programId?: string) => registrazioni.registra(programId))
  handle('registrazioneNonFermare', () => registrazioni.nonFermare())
  handle('registrazioneFine', () => registrazioni.fine())
  registrazioni.onStatus((s) => win?.webContents.send('registrazioneStato', s))
  registrazioni.start()
  const guardia = motore
    ? guardiano((motivo) => {
        log(motivo)
        app.exit(1)
      })
    : null
  ipcMain.on('remote:state', (e, state: RemoteState) => {
    if (!fromRegia(e)) return
    guardia?.vivo()
    ponte.sendRemoteState(state)
  })
  // comandi dal pannello remoto: li esegue l'interfaccia, che ha il motore di messa in onda
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let remoteSeq = 0
  ipcMain.on('remote:reply', (e, id: number, ok: boolean, data: unknown, error: string) => {
    if (!fromRegia(e)) return
    const w = waiting.get(id)
    if (!w) return
    waiting.delete(id)
    if (ok) w.resolve(data)
    else w.reject(new Error(error))
  })
  ponte.runInUi = (cmd: RemoteCommand, by: string) =>
    new Promise((resolve, reject) => {
      if (!win) return reject(new Error('regia non pronta'))
      const id = ++remoteSeq
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('la regia non ha risposto'))
      }, 8000)
      waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      win.webContents.send('remote:command', id, cmd, by)
    })
  if (motore) {
    ponte.importa = {
      avvia: async () => {
        mettiDaParte(app.getPath('userData'), await ponte.scaricaDatiRegia())
        log('arrivati i dati della regia: riavvio il motore per usarli')
        // il tempo di rispondere al pannello, poi Docker riavvia il motore
        setTimeout(() => app.quit(), 1500)
        setTimeout(() => app.exit(1), 10_000)
        return { ok: true }
      },
      stato: () => rispostaImport(db, app.getPath('userData'))
    }
    // pagina Musica del pannello: qui la regia non c'è, si fa tutto da lì
    const cartelle = motore.cartelle.map((c) => c.path)
    const chiama = async (nome: string, args: unknown[]): Promise<unknown> => (funzioni.get(nome) as (...a: unknown[]) => unknown)(...args)
    serverMotore({
      token: motore.token,
      cartelle: motore.cartelle,
      percorsoMedia,
      servi: serveFile,
      arrivato: async (dir) => {
        await library.scanFolder(dir)
        // radio appena nata: la coda si è riempita ripetendo le prime canzoni, si rifà ora che ce ne sono di più
        if (dir.startsWith(motore.cartelle[0].path) && RIFAI_CODA.has(library.status().byKind.music ?? 0)) await ponte.runInUi({ type: 'rifaiCoda' }, 'pannello').catch(() => undefined)
      },
      log,
      esegui: async (nome, args) => {
        switch (nome) {
          case 'getSettings':
            return impostazioniPerPagina(db.getSettings())
          case 'saveSettings':
            // passa dalla messa in onda, che usa subito i valori nuovi
            await ponte.runInUi({ type: 'salvaImpostazioni', patch: impostazioniDaPagina(args[0], db.getSettings(), cartelle) }, 'pannello')
            return impostazioniPerPagina(db.getSettings())
          case 'voiceTest':
            return chiama(nome, [args[0], args[1] ? voceDaPagina(args[1] as VoiceSettings, db.getSettings().voice) : undefined, args[2]])
          case 'ponteStatus':
            return { ...ponte.getStatus(), esterna: null }
          case 'accoda':
            return ponte.runInUi({ type: 'enqueue', trackId: Number(args[0]), where: args[1] === 'next' ? 'next' : 'end' }, 'pannello')
          default:
            return chiama(nome, args)
        }
      }
    })
      .on('error', (e) => log(`pagina Musica del pannello non disponibile: ${e.message}`))
      .listen(PORTA_MOTORE)
  }
  ponte.onStatus((s) => win?.webContents.send('ponteStatus', s))

  library.onStatus((s) => win?.webContents.send('libraryStatus', s))

  createWindow()
  // riprende l'analisi lasciata a metà
  void library.analyzeAll()
  // cartelle copiate, chiavette USB tolte o rimesse: la libreria si aggiorna da sola
  library.avviaControlli()

  let recordingClosed = false
  app.on('before-quit', (ev) => {
    // registrazione in corso: prima si chiude il file (poche decine di millisecondi), poi si esce
    if (!recordingClosed && studioRecorder.status().active) {
      ev.preventDefault()
      recordingClosed = true
      void registrazioni.chiudi().finally(() => app.quit())
      return
    }
    registrazioni.stop()
    clearInterval(syncTimer)
    if (impronteTimer) clearInterval(impronteTimer)
    guardia?.ferma()
    clearInterval(replicheTimer)
    mb.stop()
    for (const w of tags) w.stop()
    ai.stop()
    aiTitoli.stop()
    serverSync.stop()
    library.stop()
    ponte.stop()
    uplinkProcesso.chiudi()
    db.closeDanglingLog(new Date())
  })
})

app.on('window-all-closed', () => app.quit())
