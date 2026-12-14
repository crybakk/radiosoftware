import type { DjAnalysis } from './djAnalysis'
import type { DjLevel, MixStyle } from './djMix'
/** Tipo di elemento audio: decide come viene usato in rotazione e nella cartwall. */
import type { NewsSource } from './news'
import { DEFAULT_VOICE, type VoiceSettings } from '../../ponte/controllo/src/annunci.ts'

export type TrackKind = 'music' | 'jingle' | 'spot' | 'news' | 'program'

export const TRACK_KINDS: { value: TrackKind; label: string }[] = [
  { value: 'music', label: 'Musica' },
  { value: 'jingle', label: 'Jingle' },
  { value: 'news', label: 'Notiziari' },
  { value: 'program', label: 'Programmi registrati' },
  { value: 'spot', label: 'Spot / promo' }
]

export interface Track {
  id: number
  path: string
  kind: TrackKind
  title: string
  artist: string
  album: string
  year: number | null
  genre: string
  /** Generi di MusicBrainz, separati da virgole (vuoto se non ancora letti o non trovati). */
  mbGenres: string
  /** Generi e stili di Discogs, separati da virgole. */
  dcGenres: string
  /** Etichette di Last.fm (carattere, decennio…), separate da virgole. */
  lfmTags: string
  /** Etichette scritte a mano (categorie tue), separate da virgole. */
  userTags: string
  composer: string
  publisher: string
  isrc: string
  iswc: string
  siaeCode: string
  /** Durata in secondi. */
  duration: number
  /** Bitrate in kbps (0 se sconosciuto). */
  bitrate: number
  sampleRate: number
  /** Loudness integrata EBU R128 (LUFS). null se non ancora analizzato. */
  loudness: number | null
  /** Secondi: dove inizia l'audio utile. */
  cueIn: number
  /** Secondi: dove finisce l'audio utile. */
  cueOut: number
  /** Secondi: dove può partire il brano successivo (dissolvenza). */
  mixPoint: number
  enabled: boolean
  analyzedAt: string | null
  addedAt: string
  /** Analisi "da DJ" (BPM, battiti, tonalità, energia, intro/outro). null o assente = non ancora fatta. */
  dj?: DjAnalysis | null
}

export interface LibraryFolder {
  id: number
  path: string
  kind: TrackKind
}

export interface Settings {
  /** Loudness obiettivo per il livellamento (LUFS). */
  targetLoudness: number
  /** Durata della dissolvenza manuale e di sicurezza (secondi). */
  crossfadeSeconds: number
  /** Minuti minimi prima di ripetere lo stesso artista. */
  artistSeparationMinutes: number
  /** Minuti minimi prima di ripetere lo stesso brano. */
  titleSeparationMinutes: number
  /** Un jingle ogni N brani in automatico (0 = mai). */
  jingleEvery: number
  /** Quanti brani tenere in coda in modalità automatica. */
  autoQueueLength: number
  /** Id del dispositivo audio di uscita in onda ('' = predefinito). */
  outputDeviceId: string
  /** Id del dispositivo audio per il preascolto ('' = predefinito). */
  previewDeviceId: string
  /** Tracce assegnate ai 12 tasti della cartwall (null = vuoto). */
  cartwall: (number | null)[]
  /** Profilo di rotazione attivo, impostato dagli eventi (null = rotazione normale). */
  rotationProfile: RotationProfile | null
  /** Mix DJ nei cambi automatici (acceso e spento dagli eventi o dalle impostazioni). */
  djMix: boolean
  /** Variazione massima di velocità del brano che entra nel Mix DJ (0.06 = ±6%). */
  djMaxStretch: number
  /** Passaggi che il Mix DJ può usare (mix lungo, filtro, eco…). */
  djStyles: MixStyle[]
  /** Livello del Mix DJ: conservativo, morbido, dj, remix. */
  djLevel: DjLevel
  /** Collegamento con il server ponte (invio del programma, allarmi, backup). */
  ponte: PonteSettings
  /** Fonti dei notiziari (feed dei podcast o link diretti). */
  news: NewsSource[]
  /** Voce sintetica degli annunci. */
  voice: VoiceSettings
  /** Nome della radio, per {radio} negli annunci. */
  radioName: string
  /** Ultimo palinsesto scritto per le rotazioni generate dall'AI. */
  aiDescription: string
  /** Token personale di Discogs (vuoto = Discogs non si usa). */
  discogsToken: string
  /** Chiave API di Last.fm. */
  lastfmKey: string
  /** Contatto (email o sito) da mandare a MusicBrainz nel nome del programma, come chiede MusicBrainz. */
  mbContact: string
  /** Chiave dell'applicazione AcoustID. */
  acoustidKey: string
  /**
   * Durata massima della musica in minuti (0 = nessun limite): i brani più lunghi (premixati, mix)
   * spariscono dalla libreria, dalle rotazioni e dal server. Si cambia dal pannello del server.
   */
  maxTrackMinutes: number
  /**
   * Durata minima NETTA della musica in secondi (0 = nessun limite): netta = senza le parti non musicali tagliate
   * all'inizio e alla fine. I brani più corti (intro, interludi, scenette degli album) restano in libreria ma la regia
   * non li sceglie mai da sola (rotazioni, brani a caso); il server neanche (diretta autonoma, emergenza).
   * Si cambia dal pannello del server; di base 2 minuti (scelta di cristian del 27/11/2026).
   */
  minTrackSeconds: number
  /**
   * Modalità della regia (AUTOMATICO / MANUALE), salvata a ogni cambio: dopo un riavvio
   * o un blackout la regia riparte com'era (in automatico riprende a suonare da sola).
   */
  playoutMode: 'auto' | 'manual'
  /** Mostra le schede e le impostazioni tecniche (interruttore "Avanzate" in fondo alle Impostazioni). */
  mostraAvanzate: boolean
  /** Testo e pulsanti più grandi, per chi vede poco. */
  testoGrande: boolean
  /** La prima accensione guidata è stata fatta (o saltata). */
  benvenutoFatto: boolean
  /** Cartella scelta per le registrazioni dei programmi ('' = quella del programma, come prima). */
  cartellaRegistrazioni: string
}

export interface PonteSettings {
  /** Invio del programma al ponte acceso. */
  enabled: boolean
  /** Indirizzo del server ponte (nome o IP): il dominio della radio. */
  host: string
  srtPort: number
  /** Frase segreta SRT, uguale a SRT_PASSPHRASE del ponte. */
  passphrase: string
  /** Margine contro i buchi del 4G, in millisecondi. */
  latencyMs: number
  bitrateKbps: number
  /** Cosa inviare: il solo programma del computer o un ingresso della scheda audio (es. il mix del RodeCaster). */
  source: 'programma' | 'ingresso'
  /** Ingresso audio usato quando source = 'ingresso' ('' = predefinito). */
  inputDeviceId: string
  /** Porta del servizio di controllo del ponte. */
  controlPort: number
  /** Token del servizio di controllo, uguale a CONTROLLO_TOKEN del ponte. */
  controlToken: string
  /** Il servizio di controllo usa HTTPS (Caddy, porta 443). */
  controlHttps: boolean
  /** Permette di comandare la regia dal pannello remoto. */
  remoteControl: boolean
  /** Invia artista e titolo dei brani agli Icecast. */
  sendMetadata: boolean
  /** Ora del backup automatico giornaliero (0-23, -1 = mai). */
  backupHour: number
  /** Invia da solo al server i brani nuovi della selezione (di notte, entro il limite giornaliero). */
  librarySync: boolean
  /** Sotto questa qualità (kbps) un brano non va sul server. */
  libraryMinKbps: number
  /** Massimo di MB caricati sul server in un giorno (traffico 4G). */
  libraryDailyMb: number
  /** Ore in cui si può caricare: dalle ... alle ... (es. 1 e 6). */
  librarySyncFrom: number
  librarySyncTo: number
}

export const DEFAULT_PONTE: PonteSettings = {
  enabled: false,
  host: '',
  srtPort: 9000,
  passphrase: '',
  latencyMs: 2000,
  bitrateKbps: 128,
  source: 'programma',
  inputDeviceId: '',
  controlPort: 443,
  controlToken: '',
  controlHttps: true,
  remoteControl: true,
  sendMetadata: true,
  backupHour: 4,
  librarySync: true,
  libraryMinKbps: 192,
  libraryDailyMb: 1024,
  librarySyncFrom: 1,
  librarySyncTo: 6
}

export const DEFAULT_SETTINGS: Settings = {
  targetLoudness: -16,
  crossfadeSeconds: 3,
  artistSeparationMinutes: 60,
  titleSeparationMinutes: 180,
  jingleEvery: 4,
  autoQueueLength: 5,
  outputDeviceId: '',
  previewDeviceId: '',
  cartwall: Array(12).fill(null),
  rotationProfile: null,
  djMix: false,
  djMaxStretch: 0.06,
  djStyles: ['blend', 'filter', 'echo', 'reverb', 'cut', 'roll', 'brake', 'spinback'],
  djLevel: 'dj',
  ponte: DEFAULT_PONTE,
  news: [],
  voice: DEFAULT_VOICE,
  radioName: '',
  aiDescription: '',
  discogsToken: '',
  lastfmKey: '',
  mbContact: '',
  acoustidKey: '',
  maxTrackMinutes: 10,
  minTrackSeconds: 120,
  playoutMode: 'manual',
  mostraAvanzate: false,
  testoGrande: false,
  benvenutoFatto: false,
  cartellaRegistrazioni: ''
}

/** Profilo di rotazione attivato da un evento (per esempio "dalle 22 musica tranquilla"). */
export interface RotationProfile {
  name: string
  /** Generi ammessi (basta che il genere del brano ne contenga uno). Vuoto = tutti. */
  genres: string[]
  yearFrom: number | null
  yearTo: number | null
  /** Se impostati, sostituiscono quelli delle impostazioni generali. */
  artistSeparationMinutes: number | null
  jingleEvery: number | null
  /** Energia voluta da-a (1-10, dall'analisi per il Mix DJ). null o assente = qualsiasi. */
  energyMin?: number | null
  energyMax?: number | null
}

/** Una singola azione di un evento. Le azioni vengono eseguite in ordine. */
export type EventAction =
  | { type: 'play'; trackId: number }
  | { type: 'random'; kind: TrackKind | ''; folder: string; genre: string }
  | { type: 'playlist'; path: string; placement: 'front' | 'append' | 'replace' }
  /** Una delle tue playlist della regia (★); name serve solo a mostrarla se nel frattempo è stata cancellata. */
  | { type: 'myPlaylist'; playlistId: number; name: string; placement: 'front' | 'append' | 'replace' }
  | { type: 'stream'; url: string; minutes: number; title: string }
  | { type: 'mode'; mode: 'auto' | 'manual' }
  | { type: 'clear' }
  | { type: 'stop' }
  | { type: 'rotation'; profile: RotationProfile | null }
  | { type: 'command'; command: string }
  /**
   * Replica di un programma (dal server): l'ultima puntata pubblicata, oppure una puntata scelta
   * (episodeId, con il suo titolo in episodeTitle per mostrarla anche senza server).
   */
  | { type: 'replay'; programId: string; title: string; episodeId?: string; episodeTitle?: string }
  /** Notiziario: l'ultima edizione di una fonte (impostazioni → Notiziari), scaricata al momento. */
  | { type: 'news'; sourceId: string; title: string }
  /** Annuncio con la voce sintetica: testo con le parti che si riempiono da sole ({ora}, {brano}, ...). */
  | { type: 'voice'; text: string }
  /** Mix DJ acceso o spento per i cambi automatici (resta così fino al prossimo evento che lo cambia). */
  | { type: 'djMix'; on: boolean; /** Livello da usare da qui in poi (assente = resta quello di prima). */ level?: DjLevel }

export const ACTION_LABELS: Record<EventAction['type'], string> = {
  play: 'Brano',
  random: 'Brano casuale',
  myPlaylist: '★ Playlist tua',
  playlist: 'Playlist da file',
  stream: 'Flusso esterno',
  mode: 'Automatico / manuale',
  clear: 'Svuota coda',
  stop: 'Ferma tutto',
  rotation: 'Regole di rotazione',
  command: 'Comando esterno',
  replay: 'Replica di un programma',
  news: 'Notiziario',
  voice: 'Annuncio vocale',
  djMix: 'Mix DJ'
}

/** Evento a orario fisso. */
export interface ScheduledEvent {
  id: number
  label: string
  /** Orario "HH:MM" di partenza, oppure "*:MM" per ogni ora al minuto MM. */
  time: string
  /** Giorni attivi, 0 = domenica ... 6 = sabato. */
  days: number[]
  /** Se > 0, l'evento si ripete ogni N minuti a partire da `time` fino a `untilTime`. */
  repeatMinutes: number
  /** "HH:MM" di fine delle ripetizioni (null = fino a mezzanotte). */
  untilTime: string | null
  /** Date di validità "YYYY-MM-DD" (null = sempre). */
  validFrom: string | null
  validTo: string | null
  /**
   * Come parte rispetto al brano in onda:
   * 'soft' = dopo il brano (se toleranceSeconds > 0, aspetta al massimo quei secondi e poi sfuma);
   * 'hard' = subito, sfumando il brano in onda.
   */
  mode: 'soft' | 'hard'
  toleranceSeconds: number
  actions: EventAction[]
  enabled: boolean
}

export interface LogEntry {
  id: number
  trackId: number | null
  startedAt: string
  endedAt: string | null
  playedSeconds: number
  source: string
  title: string
  artist: string
  composer: string
  publisher: string
  isrc: string
  iswc: string
  siaeCode: string
  kind: TrackKind
}

/** Brano in coda (lo stesso brano può comparire più volte, uid lo distingue). */
export interface QueueItem {
  uid: string
  track: Track
  /** Da dove arriva: scelto a mano, rotazione automatica, evento. */
  origin: 'manual' | 'auto' | 'event'
  /** Nome dell'evento che l'ha inserito. */
  eventLabel?: string
}

export function gainForTrack(track: Pick<Track, 'loudness'>, targetLoudness: number): number {
  if (track.loudness == null || !Number.isFinite(track.loudness)) return 0
  const gain = targetLoudness - track.loudness
  // Limiti: non alzare troppo i brani bassi (rumore) né abbassare oltre misura.
  return Math.max(-12, Math.min(6, gain))
}
