// Player pubblico (pagina principale del server): diretta, titolo e copertina in onda, come la pagina
// pubblica di AzuraCast. Legge /api/nowplaying, la stessa API che usa l'app della radio; le copertine
// le cerca il server (copertine.ts), altrimenti si vede quella del programma o il logo.
'use strict'
const $ = (id) => document.getElementById(id)
let info = null
let playing = false

function setArt(img, url) {
  if (url && img.getAttribute('src') !== url) img.src = url
  img.hidden = !url
}

// L'HLS arriva in ritardo rispetto alla diretta (scelta di cristian, 17/11/2026): mentre si ascolta in HLS
// titolo e copertina cambiano dopo gli stessi secondi (impostazione del server, di base 30); con l'MP3 subito.
let viaHls = false
let storico = []
let ritardoHls = 30
// ritardo vero misurato da questo player (secondi), null finché non si sa (richiesta di cristian, 07/12/2026)
let mioRitardo = null
// ora del server meno ora di questo telefono/computer (ms): gli orologi dei dispositivi possono sbagliare
let scartoOrologio = 0

async function leggiRitardo() {
  try {
    const t0 = Date.now()
    const r = await fetch('/api/player', { cache: 'no-store' })
    const j = await r.json()
    const t1 = Date.now()
    const n = Number(j.hls_ritardo_titoli)
    if (r.ok && Number.isFinite(n) && n >= 0) ritardoHls = n
    const os = Number(j.ora_server)
    if (r.ok && Number.isFinite(os) && os > 0 && t1 - t0 < 2000) scartoOrologio = os - (t0 + t1) / 2
  } catch {
    // server vecchio: resta il valore di base
  }
}

function ritardoTitoli() {
  return viaHls ? (mioRitardo ?? ritardoHls) * 1000 : 0
}

// ---------- misura del ritardo HLS: il server scrive nelle playlist l'ora di ogni pezzo audio ----------
// Il player sa quale istante sta suonando: la differenza con l'ora del server è il ritardo di chi ascolta.
// Una misura al minuto va al server, che la usa per l'ora detta dagli annunci (vedi ritardoHls.ts).
let inAscoltoDa = 0
let ultimaMisura = 0

/** Ora (del server, ms) del suono che esce adesso dalle casse; null se non si sa (server vecchio). */
function istanteInAscolto() {
  const a = $('audio')
  try {
    if (hls) return hls.playingDate ? hls.playingDate.getTime() : null
    // Safari e telefoni: l'HLS lo legge il browser
    if (typeof a.getStartDate === 'function') {
      const d = a.getStartDate().getTime()
      return Number.isFinite(d) && d > 0 ? d + a.currentTime * 1000 : null
    }
  } catch {
    // browser che non lo sa fare
  }
  return null
}

/**
 * forza = la pagina sta per andare in sottofondo (telefono bloccato, altra app): su iPhone da lì in poi la pagina
 * si ferma mentre l'audio continua, quindi si misura subito se si sta ascoltando da almeno 8 secondi.
 */
function misuraRitardo(forza = false) {
  if (!playing || !viaHls || $('audio').paused || !inAscoltoDa) return
  // all'inizio il player si sistema: si misura dopo 20 secondi di ascolto, poi ogni minuto
  const ora = Date.now()
  if (forza ? ora - inAscoltoDa < 8_000 || ora - ultimaMisura < 25_000 : ora - inAscoltoDa < 20_000 || ora - ultimaMisura < 60_000) return
  const t = istanteInAscolto()
  if (t === null) return
  const s = (ora + scartoOrologio - t) / 1000
  if (!(s >= 1 && s <= 180)) return
  ultimaMisura = ora
  mioRitardo = s
  const body = JSON.stringify({ secondi: Math.round(s * 10) / 10 })
  // in sottofondo sendBeacon parte anche se la pagina viene fermata subito dopo
  if (forza && navigator.sendBeacon?.('/api/player/ritardo', new Blob([body], { type: 'application/json' }))) return
  fetch('/api/player/ritardo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {})
}

document.addEventListener('visibilitychange', () => misuraRitardo(document.visibilityState === 'hidden'))

async function refresh() {
  try {
    const r = await fetch('/api/nowplaying', { cache: 'no-store' })
    if (!r.ok) throw new Error(String(r.status))
    info = (await r.json())[0]
    const ora = Date.now()
    storico.push({ t: ora, data: info })
    // si tengono le letture degli ultimi minuti: bastano per qualsiasi ritardo
    storico = storico.filter((x) => ora - x.t < 180_000)
  } catch {
    // riprova al prossimo giro; senza Internet lo si dice (app aperta senza rete)
    if (!navigator.onLine && !playing && !inRipresa) $('msg').textContent = 'Nessuna connessione a Internet. Quando torna la rete, premi ▶.'
  }
  draw()
}

/** Mostra la lettura di "ritardo" secondi fa (la più vecchia disponibile, se ascolta da meno). */
function draw() {
  if (!info) return
  const limite = Date.now() - ritardoTitoli()
  const vista = [...storico].reverse().find((x) => x.t <= limite)?.data ?? storico[0]?.data ?? info
  const st = info.station
  $('name').textContent = st.name
  document.title = `${st.name} - in diretta`
  $('desc').textContent = st.description || ''
  $('desc').hidden = !st.description
  const song = vista.now_playing?.song
  $('title').textContent = song?.title || st.name
  $('artist').textContent = song?.artist || ''
  $('onair').textContent = vista.live?.is_live ? `IN DIRETTA · ${vista.live.streamer_name}` : 'IN DIRETTA'
  setArt($('art'), song?.art || '')
  $('noart').hidden = !!song?.art
  // il motivo per cui l'audio non è partito resta finché non si preme di nuovo (prima spariva dopo un secondo)
  if (!$('play').classList.contains('loading') && navigator.onLine && !avvisoFermo) {
    $('msg').textContent = st.listen_url || st.hls_url ? (info.is_online === false ? 'La radio in questo momento non trasmette.' : '') : 'Indirizzo d\'ascolto non configurato sul server.'
  }
  mediaSession(song, st.name)
}

/** Titolo e copertina anche nella schermata di blocco del telefono. */
let ultimoMedia = ''
function mediaSession(song, name) {
  if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return
  // solo quando cambia: la schermata di blocco non deve ridisegnarsi ogni secondo
  const chiave = `${song?.title}|${song?.artist}|${song?.art}|${name}`
  if (chiave === ultimoMedia) return
  ultimoMedia = chiave
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song?.title || name,
    artist: song?.artist || '',
    album: name,
    // senza copertina né logo: l'icona dell'app della radio
    artwork: song?.art ? [{ src: song.art, sizes: '512x512' }] : [{ src: '/icona-512.png', sizes: '512x512', type: 'image/png' }]
  })
}

// ---------- ascolto: HLS (scelta di cristian, 17/11/2026) con l'MP3 di Icecast come riserva ----------
// Safari e i telefoni leggono l'HLS da soli; gli altri browser con hls.js (caricato solo al primo play).
// Mentre l'audio carica, o si ferma per la rete, il pulsante mostra che sta caricando.
let hls = null
let tentativo = 0
let avvisoFermo = false
let attesa = null

function setButton(state) {
  const b = $('play')
  b.classList.toggle('loading', state === 'loading')
  b.textContent = state === 'stopped' ? '▶' : state === 'playing' ? '■' : ''
  b.setAttribute('aria-label', state === 'stopped' ? 'Ascolta' : state === 'playing' ? 'Ferma' : 'Sto caricando, premi per fermare')
  b.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false')
  // schermata di blocco e cuffie: pulsante play/pausa giusto anche con l'app chiusa o in sottofondo
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = state === 'stopped' ? 'paused' : 'playing'
  if (state === 'loading') $('msg').textContent = 'Sto caricando…'
  else if ($('msg').textContent === 'Sto caricando…') $('msg').textContent = ''
}

function cleanup() {
  clearTimeout(attesa)
  clearTimeout(timerRipresa)
  timerRipresa = null
  clearTimeout(timerBlocco)
  inAscoltoDa = 0
  ultimaMisura = 0
  mioRitardo = null
  if (hls) {
    hls.destroy()
    hls = null
  }
  const a = $('audio')
  a.pause()
  a.removeAttribute('src')
  a.load()
}

function stop() {
  avvisoFermo = false
  tentativo++
  inRipresa = false
  cleanup()
  playing = false
  viaHls = false
  setButton('stopped')
}

let hlsJs = null
function loadHlsJs() {
  if (window.Hls) return Promise.resolve(window.Hls)
  hlsJs ??= new Promise((ok, ko) => {
    const s = document.createElement('script')
    s.src = '/hls.light.min.js'
    s.onload = () => (window.Hls ? ok(window.Hls) : ko(new Error('hls.js')))
    s.onerror = () => {
      hlsJs = null
      ko(new Error('hls.js'))
    }
    document.head.append(s)
  })
  return hlsJs
}

/** Ogni volta un indirizzo nuovo: si riparte dalla diretta, non da quello che il browser ha in memoria. */
const fresh = (url) => `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`

function startMp3(mio) {
  const url = info?.station?.listen_url
  if (!url) return fail()
  cleanup()
  playing = false
  viaHls = false
  setButton('loading')
  const a = $('audio')
  a.src = fresh(url)
  play(mio, false)
}

async function startHls(mio, url) {
  viaHls = true
  const a = $('audio')
  const nativo = !!a.canPlayType('application/vnd.apple.mpegurl')
  // Safari (Mac, iPhone, iPad) legge l'HLS da solo, anche a schermo spento, e sa dire l'ora del pezzo che suona
  // (getStartDate): resta così. Chrome e Android ora leggono l'HLS da soli ma quell'ora non la danno: con hls.js
  // il ritardo si misura (07/12/2026, prima su Android/Chrome non arrivava nessuna misura).
  if (nativo && typeof a.getStartDate === 'function') {
    a.src = url
    return play(mio, true)
  }
  let Hls
  try {
    Hls = await loadHlsJs()
  } catch {
    Hls = null
  }
  if (mio !== tentativo) return
  if (!Hls || !Hls.isSupported()) {
    if (!nativo) return startMp3(mio)
    a.src = url
    return play(mio, true)
  }
  // niente worker: la pagina non permette script da blob:
  hls = new Hls({ enableWorker: false, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 4, fragLoadingMaxRetry: 6 })
  hls.on(Hls.Events.ERROR, (_e, d) => {
    if (!d.fatal || mio !== tentativo) return
    // HLS non disponibile (server vecchio, rete che lo blocca…): si passa all'MP3
    if (!playing || d.type !== Hls.ErrorTypes.NETWORK_ERROR) return startMp3(mio)
    hls.startLoad()
  })
  hls.loadSource(url)
  hls.attachMedia(a)
  play(mio, true)
}

// ogni passaggio (HLS, poi MP3) ha il suo numero: le risposte di un passaggio già superato non contano
let passi = 0
function play(mio, isHls) {
  const a = $('audio')
  const passo = ++passi
  clearTimeout(attesa)
  // se dopo 15 secondi non suona ancora: dall'HLS si passa all'MP3, dall'MP3 si avvisa
  attesa = setTimeout(() => {
    if (mio !== tentativo || passo !== passi || playing) return
    if (isHls) startMp3(mio)
    else fail()
  }, 15_000)
  a.play().catch((e) => {
    if (mio !== tentativo || passo !== passi) return
    if (e?.name === 'NotAllowedError') return fail('Il browser non lascia partire l\'audio: premi di nuovo ▶.', false)
    if (isHls) startMp3(mio)
    else fail()
  })
}

function fail(text = 'Il browser non riesce a far partire l\'audio.', ripetibile = true) {
  // dopo una caduta della rete non ci si arrende al primo tentativo: la rete può metterci un po' a tornare
  if (inRipresa && ripetibile) return riprendi()
  inRipresa = false
  tentativo++
  cleanup()
  playing = false
  viaHls = false
  setButton('stopped')
  $('msg').textContent = text
  avvisoFermo = true
}

/** automatico = ripartenza da sola dopo una caduta della rete (non il pulsante, le cuffie o la schermata di blocco). */
function start(automatico) {
  const st = info?.station
  // premuto prima che arrivi la prima risposta del server (linea lenta): almeno si dice cosa fare
  if (!info) $('msg').textContent = 'Mi sto ancora collegando alla radio: riprova tra un attimo.'
  if (!st?.listen_url && !st?.hls_url) return
  if (automatico === true) inRipresa = true
  else {
    inRipresa = false
    ripartenze = 0
  }
  avvisoFermo = false
  const mio = ++tentativo
  cleanup()
  playing = false
  $('msg').textContent = ''
  setButton('loading')
  if (inRipresa) $('msg').textContent = RIPROVO
  if (st.hls_enabled && st.hls_url) startHls(mio, fresh(st.hls_url))
  else startMp3(mio)
}

// ---------- la rete cade mentre si ascolta: si riparte da soli ----------
// L'MP3 e l'HLS letto dal browser (iPhone, Safari, Android) quando la rete cade si fermano ("error", "ended" o
// "waiting" che non finisce più) e non ripartono da soli: il pulsante restava a girare per sempre e bisognava
// premere ■ e poi ▶. Ora si riprova da soli, con attese crescenti (2, 4, 8, 16, poi 30 secondi), finché chi
// ascolta non preme ■; dopo una decina di minuti senza rete ci si ferma e si dice di premere ▶.
const RIPROVO = 'Collegamento perso: riprovo da solo…'
const RIPRESE_MAX = 20
let inRipresa = false
let ripartenze = 0
let timerRipresa = null
let timerBlocco = null

function riprendi() {
  // dopo un ascolto lungo si ricomincia dalle attese brevi
  if (inAscoltoDa && Date.now() - inAscoltoDa > 60_000) ripartenze = 0
  if (ripartenze >= RIPRESE_MAX) {
    inRipresa = false
    return fail('Collegamento perso. Quando torna la rete, premi ▶.')
  }
  const mio = ++tentativo
  cleanup()
  playing = false
  setButton('loading')
  $('msg').textContent = RIPROVO
  const ms = Math.min(30_000, 2_000 * 2 ** ripartenze)
  ripartenze++
  inRipresa = true
  timerRipresa = setTimeout(() => {
    timerRipresa = null
    if (mio === tentativo) start(true)
  }, ms)
}

/** Il suono si è interrotto mentre si ascoltava. */
function caduta() {
  if (playing) riprendi()
}

const audio = $('audio')
// con hls.js gli errori della rete li gestisce lui (vedi startHls)
audio.addEventListener('error', () => !hls && caduta())
audio.addEventListener('ended', caduta)
// la rete torna mentre si aspetta il prossimo tentativo: si riprova subito
window.addEventListener('online', () => {
  if (!timerRipresa) return
  clearTimeout(timerRipresa)
  timerRipresa = null
  start(true)
})
audio.addEventListener('playing', () => {
  if (!audio.src && !hls) return
  clearTimeout(attesa)
  clearTimeout(timerBlocco)
  inRipresa = false
  playing = true
  inAscoltoDa ||= Date.now()
  setButton('playing')
})
// la rete rallenta: si fa vedere che sta caricando, finché riprende da solo
audio.addEventListener('waiting', () => {
  if (tentativo && (playing || $('play').classList.contains('loading'))) setButton('loading')
  // ...ma se dopo 20 secondi è ancora fermo, si ricomincia da capo
  clearTimeout(timerBlocco)
  if (playing) timerBlocco = setTimeout(caduta, 20_000)
})

// copertina che non si carica: si mostra la nota al suo posto
$('art').addEventListener('error', () => {
  $('art').hidden = true
  $('noart').hidden = false
})

$('play').addEventListener('click', () => (playing || $('play').classList.contains('loading') ? stop() : start()))

const vol = $('volume')
const saved = Number(localStorage.getItem('volume'))
if (localStorage.getItem('volume') !== null && saved >= 0 && saved <= 1) vol.value = String(saved)
$('audio').volume = Number(vol.value)
vol.addEventListener('input', () => {
  $('audio').volume = Number(vol.value)
  localStorage.setItem('volume', vol.value)
})

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler?.('play', start)
  navigator.mediaSession.setActionHandler?.('pause', stop)
  navigator.mediaSession.setActionHandler?.('stop', stop)
}

leggiRitardo()
setInterval(leggiRitardo, 300_000)
setInterval(() => misuraRitardo(), 10_000)
refresh()
// ogni 5 secondi: il ritardo dei titoli in HLS resta preciso
setInterval(refresh, 5_000)
setInterval(draw, 1_000)
