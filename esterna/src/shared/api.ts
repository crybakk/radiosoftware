// Tipi condivisi tra la finestra (renderer) e il processo principale dell'app Radio Esterna.
import type { EsternaStatus, LineaStato } from '../../../ponte/controllo/src/protocol.ts'
import type { StatoRegistrazioneProgrammi } from '../../../src/core/registrazioneProgrammi.ts'

export type { EsternaStatus, LineaStato, StatoRegistrazioneProgrammi }

/** Un ingresso del mixer (microfono o canale di una scheda audio). */
export interface Canale {
  id: string
  nome: string
  /** Id del dispositivo ('' = predefinito). */
  deviceId: string
  /** Quale parte del segnale: tutti e due i canali, solo il sinistro (1) o solo il destro (2). */
  parte: 'stereo' | 'sinistro' | 'destro'
  /** Volume in dB (-60 … +12). */
  volumeDb: number
  muto: boolean
}

export type TipoUscita = 'cuffia' | 'altoparlanti'

export interface ImpostazioniMixer {
  /**
   * Come si va in onda (19/12/2026): 'microfoni' = microfoni o scheda audio mixati qui; 'mixer' = un mixer come
   * il RodeCaster fa già tutto (un solo ingresso, niente propria voce in cuffia); null = non ancora deciso (se si
   * trova un RodeCaster si passa da soli a 'mixer').
   */
  modo: 'microfoni' | 'mixer' | null
  canali: Canale[]
  /** Audio del computer (tutto quello che suona sul PC). */
  pc: { attivo: boolean; volumeDb: number; muto: boolean; inCuffia: boolean }
  /** Uscita cuffia ('' = predefinita). */
  cuffiaId: string
  cuffiaVolume: number
  /**
   * Cosa c'è attaccato a ogni uscita, detto da chi usa l'app (per nome dell'uscita). Con gli altoparlanti,
   * mentre un microfono è aperto, lo studio e la propria voce si spengono (niente eco o fischio in onda).
   */
  tipiUscita: Record<string, TipoUscita>
  /**
   * Uscita della musica del player ('' = va in onda dall'app). Con il RodeCaster è la sua uscita USB principale
   * (scelta di cristian, 19/12/2026): la musica entra nel suo canale USB, si regola dal cursore e torna in onda
   * dalla Chat insieme ai microfoni.
   */
  musicaId: string
  /** Ritorno dello studio in cuffia. */
  ritorno: boolean
  ritornoVolume: number
  /** Qualità dell'invio al server (kbit/s). */
  kbps: 96 | 128 | 160 | 256
}

/** Un brano del player (file sul computer). */
export interface BranoPlayer {
  id: string
  /** Nome del file, da mostrare (il percorso resta nel processo principale). */
  file: string
  titolo: string
  artista: string
  /** Secondi (0 = non si sa ancora). */
  durata: number
}

/** Player dei file del computer (19/12/2026). */
export interface ImpostazioniPlayer {
  brani: BranoPlayer[]
  /** Finito un brano parte il successivo (altrimenti si ferma, come un jingle). */
  unoDopoAltro: boolean
  /** Volume della musica (dB). */
  volumeDb: number
}

export interface Impostazioni {
  /** Indirizzo del server, es. https://radio.esempio.it:9443 */
  server: string
  utente: string
  /** C'è una sessione salvata (il token non esce dal processo principale). */
  accesso: boolean
  mixer: ImpostazioniMixer
  programId: string | null
  testo: string
  /** Cartella delle registrazioni solo sul computer. */
  cartellaRegistrazioni: string
  /** Scritte più grandi in tutta l'app. */
  testoGrande: boolean
  /** Mostra le regolazioni tecniche (qualità, canali della scheda, dettagli della linea…). */
  mostraAvanzate: boolean
  player: ImpostazioniPlayer
}

/** Messaggi WebRTC dal processo principale: connessione nuova (si prova il WebRTC), risposta, errore. */
export type MessaggioRtc = { t: 'nuova' } | { t: 'risposta'; sdp: string } | { t: 'errore'; messaggio: string }

export type StatoCollegamento = 'scollegato' | 'collegamento' | 'collegato' | 'errore'

export interface StatoServer {
  collegamento: StatoCollegamento
  messaggio: string
  /** Utente collegato (e ruolo). */
  utente: string | null
  stazione: string
  esterna: EsternaStatus | null
  /** La regia dello studio è collegata al server. */
  regia: boolean
  /** Indirizzo del ritorno dello studio (con il token), null se non collegati. */
  ritornoUrl: string | null
  /** Indirizzo del pannello (scheda Regia). */
  pannelloUrl: string | null
  /** Byte d'audio mandati negli ultimi secondi (kbit/s). */
  kbps: number
  /** Cosa suona la radio e quando finisce (ms, ora di questo computer); null = si può entrare solo subito. */
  brano: { titolo: string; alle: number } | null
  /** Si va in onda da soli alla fine di questo brano (`alle` null = momento non ancora noto); null = nessuna attesa. */
  attesa: { titolo: string; alle: number | null } | null
  /** Collegamento caduto mentre si era in onda: l'app riprova da sola. */
  caduto: boolean
}

export interface Programma {
  id: string
  title: string
}

/** Registrazione solo sul computer (senza puntata). */
export interface StatoRegistrazioneLocale {
  attiva: boolean
  file: string | null
  inizio: number | null
  byte: number
  problema: string | null
  /** Ultimo file finito. */
  ultimo: string | null
  /** Copia di sicurezza partita da sola con IN ONDA (si ferma da sola con FUORI ONDA). */
  automatica: boolean
}

/** Perché adesso non si può aggiornare: si è IN ONDA o si sta registrando. */
export type BloccoAggiornamento = 'onda' | 'registrazione'

export interface AggiornamentoStato {
  stato: 'nessuno' | 'disponibile' | 'scarico' | 'pronto' | 'errore'
  attuale: string
  versione?: string
  percentuale?: number
  errore?: string
  /** Sul Mac l'aggiornamento si scarica dal sito: indirizzo del file. */
  scarica?: string
  novita?: { versione: string; novita: string[] }[]
  controllo?: string
  /** In onda o in registrazione: "Aggiorna" è spento e non si installa niente. */
  bloccato?: BloccoAggiornamento
}

export interface EsternaApi {
  impostazioni(): Promise<Impostazioni>
  salvaMixer(m: ImpostazioniMixer): Promise<void>
  accedi(server: string, utente: string, password: string): Promise<Impostazioni>
  esci(): Promise<Impostazioni>
  /** Testo grande e regolazioni avanzate. */
  aspetto(a: { testoGrande?: boolean; mostraAvanzate?: boolean }): Promise<Impostazioni>
  stato(): Promise<StatoServer>
  onStato(cb: (s: StatoServer) => void): () => void
  programmi(): Promise<Programma[]>
  meta(programId: string | null, testo: string): Promise<void>
  onda(on: boolean): Promise<void>
  /** In onda da soli alla fine del brano che sta suonando (false = annulla l'attesa). */
  ondaFine(on: boolean): Promise<void>
  /** Pezzo d'audio per il server (WebM/Opus). `inizio` = primo pezzo di un flusso nuovo. */
  audio(pezzo: ArrayBuffer, inizio: boolean): void
  /** Il processo principale chiede di ricominciare il flusso (nuova connessione): si riparte con l'intestazione. */
  onRiavviaInvio(cb: () => void): () => void
  /** WebRTC (26/11/2026): offerta al server, rinuncia (si torna all'HTTPS), messaggi dal server. */
  rtcOfferta(sdp: string): void
  rtcChiudi(): void
  onRtc(cb: (m: MessaggioRtc) => void): () => void
  // registrazione della puntata (come la regia dello studio)
  registrazione(): Promise<StatoRegistrazioneProgrammi>
  onRegistrazione(cb: (s: StatoRegistrazioneProgrammi) => void): () => void
  registra(programId: string): Promise<StatoRegistrazioneProgrammi>
  segnaInizio(): Promise<StatoRegistrazioneProgrammi>
  fineProgramma(): Promise<StatoRegistrazioneProgrammi>
  // registrazione solo sul computer
  registraLocale(on: boolean): Promise<StatoRegistrazioneLocale>
  statoLocale(): Promise<StatoRegistrazioneLocale>
  onLocale(cb: (s: StatoRegistrazioneLocale) => void): () => void
  /** Pezzo d'audio da registrare sul computer (WebM/Opus ad alta qualità). */
  pezzoRegistrazione(pezzo: ArrayBuffer): void
  /** Il processo principale chiede di avviare (true) o fermare i pezzi ad alta qualità per la registrazione. */
  onPezzi(cb: (on: boolean) => void): () => void
  apriCartella(): Promise<void>
  scegliCartella(): Promise<Impostazioni>
  // permessi (Mac)
  permessoMicrofono(): Promise<boolean>
  // aggiornamenti
  aggiornamento(): Promise<AggiornamentoStato>
  controllaAggiornamenti(): Promise<AggiornamentoStato>
  installaAggiornamento(): Promise<void>
  onAggiornamento(cb: (s: AggiornamentoStato) => void): () => void
  versione(): Promise<string>
  piattaforma: 'win32' | 'darwin' | 'linux'
  apriGuida(): Promise<void>
  // player dei file del computer
  /** Finestra per scegliere i file; li aggiunge in fondo all'elenco. */
  aggiungiBrani(): Promise<Impostazioni>
  /** File trascinati nella finestra. */
  aggiungiFile(files: File[]): Promise<Impostazioni>
  /** Ordine, brani tolti, "uno dopo l'altro", volume (si possono solo togliere o spostare i brani già aggiunti). */
  salvaPlayer(p: ImpostazioniPlayer): Promise<Impostazioni>
  /** Il file del brano, per suonarlo. */
  leggiBrano(id: string): Promise<ArrayBuffer>
  /** Brano partito (titolo agli ascoltatori e registro SIAE) o fermato (null). */
  branoInOnda(b: { artista: string; titolo: string; durata: number } | null): void
}

declare global {
  interface Window {
    esterna: EsternaApi
  }
}
