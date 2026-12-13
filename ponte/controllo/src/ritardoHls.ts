/**
 * Ritardo vero di chi ascolta in HLS (richiesta di cristian, 07/12/2026): "così gli annunci vocali sono giusti sempre".
 *
 * 1. Nelle playlist delle tre qualità il server scrive l'ora esatta in cui è partito ogni pezzo audio
 *    (#EXT-X-PROGRAM-DATE-TIME): è l'ora in cui quel suono è uscito dal server, la stessa dell'MP3.
 * 2. Il player pubblico (anche installato come app) sa quale istante sta suonando: la differenza con l'ora
 *    del server è il ritardo di chi ascolta. Lo manda qui ogni minuto (POST /api/player/ritardo).
 * 3. Qui si tiene il valore di metà (mediana) degli ascoltatori degli ultimi 10 minuti; senza ascoltatori
 *    vale l'ultimo misurato (salvato su disco), e prima della prima misura una stima di 30 secondi.
 *
 * Scelta di cristian (07/12/2026): annunci e titoli si tarano su chi ascolta in HLS. Chi usa l'MP3 è quasi in
 * diretta e sente l'annuncio una ventina di secondi prima.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Prima della prima misura: quanto si stimava finora. */
export const RITARDO_STIMATO = 30
/** Misure più vecchie di così non contano più per il valore "adesso". */
const FINESTRA_MS = 10 * 60_000
/** Un ascoltatore conta una volta: le sue misure più fitte di così si ignorano. */
const PAUSA_MS = 20_000
/** Misure fuori da questi limiti sono sbagliate (orologio, player bloccato…). */
const MIN_S = 1
const MAX_S = 180
/** Ascoltatori ricordati al massimo (memoria): oltre, le misure nuove si ignorano finché i vecchi scadono. */
const MAX_ASCOLTATORI = 5000
/**
 * Difese contro chi manda misure finte (audit del 08/12/2026): con meno di 3 ascoltatori che misurano, il valore
 * resta tra 1 e 60 secondi (il ritardo vero dell'HLS a pezzi da 6 s è sui 20-40); e il valore in uso si sposta al
 * massimo di 10 secondi per volta, così una sola persona non lo fa saltare (e gli annunci non saltano un minuto).
 */
export const MIN_VOTANTI = 3
export const MAX_S_POCHI = 60
export const PASSO_MAX_S = 10

export interface StatoRitardo {
  /** secondi in uso adesso (arrotondati) */
  secondi: number
  /** da dove viene: misurato adesso, ultimo misurato, stimato (mai misurato) o scelto a mano */
  fonte: 'misurato' | 'ultimo' | 'stimato' | 'manuale'
  /** ascoltatori che l'hanno misurato negli ultimi 10 minuti */
  ascoltatori: number
  /** quando è arrivata l'ultima misura (ISO), null se mai */
  ultimaMisura: string | null
}

/**
 * Aggiunge alle playlist di una qualità l'ora di partenza di ogni pezzo (dove manca). L'ora si ricava dal file:
 * Liquidsoap lo finisce di scrivere quando il pezzo è completo, quindi partenza = fine - durata. Le ore già
 * calcolate restano uguali a ogni lettura (il player le confronta tra una lettura e l'altra).
 */
/**
 * Dice ai lettori a quanti secondi dalla diretta stare (09/12/2026: l'app della radio sullo store, che non manda
 * misure, era a 50 secondi contro i 20 del player). EXT-X-START = da dove partire, HOLD-BACK = distanza da tenere:
 * tre pezzi, come fa il player della radio (hls.js). I lettori Android (ExoPlayer) la tengono anche accelerando un
 * poco l'audio; su iPhone dipende da come è fatta l'app.
 */
export function distanzaDallaDiretta(playlist: string): string {
  const m = /^#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)\s*$/m.exec(playlist)
  if (!m || playlist.includes('#EXT-X-START') || playlist.includes('#EXT-X-SERVER-CONTROL')) return playlist
  const s = (Number(m[1]) * 3).toFixed(1)
  return playlist.replace(m[0], `${m[0]}\n#EXT-X-START:TIME-OFFSET=-${s}\n#EXT-X-SERVER-CONTROL:HOLD-BACK=${s}`)
}

/**
 * Un pezzo in playlist ha al massimo un minuto circa: un'ora ricordata più vecchia di così è di un pezzo con lo stesso
 * nome di prima di un riavvio di Liquidsoap (i nomi ripartono da 0), e si rilegge dal file.
 */
const ORA_VECCHIA_MS = 5 * 60_000

export class OreDeiPezzi {
  private ore = new Map<string, number>()
  private readonly dir: string
  private readonly now: () => number

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir
    this.now = now
  }

  aggiungi(playlist: string): string {
    if (playlist.includes('#EXT-X-PROGRAM-DATE-TIME')) return playlist
    const righe = playlist.split('\n')
    const fuori: string[] = []
    let durata: number | null = null
    let posExtinf = -1
    const visti = new Set<string>()
    for (const riga of righe) {
      const r = riga.trim()
      if (r.startsWith('#EXTINF:')) {
        durata = Number.parseFloat(r.slice(8))
        posExtinf = fuori.length
      } else if (r && !r.startsWith('#') && durata !== null && Number.isFinite(durata)) {
        const inizio = this.inizio(r, durata)
        visti.add(r)
        if (inizio !== null && posExtinf >= 0) fuori.splice(posExtinf, 0, `#EXT-X-PROGRAM-DATE-TIME:${new Date(inizio).toISOString()}`)
        durata = null
        posExtinf = -1
      }
      fuori.push(riga)
    }
    // i pezzi usciti dalla playlist non servono più
    if (this.ore.size > 200) for (const k of this.ore.keys()) if (!visti.has(k)) this.ore.delete(k)
    return fuori.join('\n')
  }

  private inizio(nome: string, durata: number): number | null {
    const nota = this.ore.get(nome)
    if (nota !== undefined && this.now() - nota < ORA_VECCHIA_MS) return nota
    // solo nomi semplici di file nella cartella HLS
    if (!/^[A-Za-z0-9_.-]+$/.test(nome)) return nota ?? null
    try {
      const t = statSync(join(this.dir, nome)).mtimeMs - durata * 1000
      // stesso pezzo (il file ha solo cambiato data di poco): l'ora già data resta quella
      if (nota !== undefined && Math.abs(t - nota) < 60_000) return nota
      this.ore.set(nome, t)
      return t
    } catch {
      return nota ?? null
    }
  }
}

export class RitardoHls {
  /** ultima misura di ogni ascoltatore (chiave anonima): secondi e quando */
  private misure = new Map<string, { s: number; t: number }>()
  private ultimo: { s: number; t: number } | null = null
  private salvatoAlle = 0
  private readonly file: string | null
  private readonly now: () => number

  constructor(file: string | null, now: () => number = Date.now) {
    this.file = file
    this.now = now
    if (!file) return
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as { secondi?: unknown; alle?: unknown }
      const s = Number(j.secondi)
      const t = Date.parse(String(j.alle))
      if (Number.isFinite(s) && s >= MIN_S && s <= MAX_S && Number.isFinite(t)) this.ultimo = { s, t }
    } catch {
      // mai misurato
    }
  }

  /** Misura da un player. false se scartata (valore impossibile o troppo presto). */
  misura(chi: string, secondi: number): boolean {
    if (!Number.isFinite(secondi) || secondi < MIN_S || secondi > MAX_S) return false
    const t = this.now()
    const prima = this.misure.get(chi)
    if (prima && t - prima.t < PAUSA_MS) return false
    if (!prima && this.misure.size >= MAX_ASCOLTATORI) {
      this.pulisci()
      if (this.misure.size >= MAX_ASCOLTATORI) return false
    }
    this.misure.set(chi, { s: secondi, t })
    this.pulisci()
    const m = this.mediana()
    if (m !== null) {
      const prima = this.ultimo?.s ?? RITARDO_STIMATO
      const s = Math.min(prima + PASSO_MAX_S, Math.max(prima - PASSO_MAX_S, m))
      this.ultimo = { s, t }
      this.salva()
    }
    return true
  }

  private pulisci(): void {
    const t = this.now()
    for (const [k, v] of this.misure) if (t - v.t > FINESTRA_MS) this.misure.delete(k)
  }

  private mediana(): number | null {
    const v = [...this.misure.values()].map((x) => x.s).sort((a, b) => a - b)
    if (!v.length) return null
    const h = Math.floor(v.length / 2)
    const m = v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2
    // pochi ascoltatori: non ci si fida di valori fuori dal normale
    return v.length < MIN_VOTANTI ? Math.min(m, MAX_S_POCHI) : m
  }

  private salva(): void {
    if (!this.file || !this.ultimo || this.now() - this.salvatoAlle < 60_000) return
    this.salvatoAlle = this.now()
    try {
      writeFileSync(this.file, JSON.stringify({ secondi: this.ultimo.s, alle: new Date(this.ultimo.t).toISOString() }))
    } catch {
      // disco pieno o in sola lettura: resta in memoria
    }
  }

  /** Stato per pannello, annunci e regia. manuale = secondi scelti a mano nelle impostazioni avanzate. */
  stato(manuale: number | null = null): StatoRitardo {
    this.pulisci()
    const ascoltatori = this.misure.size
    const ultimaMisura = this.ultimo ? new Date(this.ultimo.t).toISOString() : null
    if (manuale !== null) return { secondi: Math.round(manuale), fonte: 'manuale', ascoltatori, ultimaMisura }
    // il valore in uso segue le misure a passi (vedi PASSO_MAX_S), non salta subito alla mediana
    if (ascoltatori && this.ultimo) return { secondi: Math.round(this.ultimo.s), fonte: 'misurato', ascoltatori, ultimaMisura }
    if (this.ultimo) return { secondi: Math.round(this.ultimo.s), fonte: 'ultimo', ascoltatori, ultimaMisura }
    return { secondi: RITARDO_STIMATO, fonte: 'stimato', ascoltatori, ultimaMisura }
  }
}

/** Frase per il pannello, in parole semplici. */
export function fraseRitardo(s: StatoRitardo): string {
  const sec = `${s.secondi} second${s.secondi === 1 ? 'o' : 'i'}`
  switch (s.fonte) {
    case 'misurato':
      return `Chi ascolta in HLS sente la radio ${sec} dopo (misurato adesso su ${s.ascoltatori} ascoltator${s.ascoltatori === 1 ? 'e' : 'i'}). Annunci e titoli ne tengono conto da soli.`
    case 'ultimo':
      return `Chi ascolta in HLS sente la radio circa ${sec} dopo (ultima misura del ${new Date(s.ultimaMisura ?? 0).toLocaleString('it-IT', { timeZone: process.env.TZ || 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}). Annunci e titoli ne tengono conto da soli.`
    case 'stimato':
      return `Ritardo di chi ascolta in HLS non ancora misurato: per ora si contano ${sec}. Si misura da solo appena qualcuno ascolta dal player della radio.`
    case 'manuale':
      return `Ritardo di chi ascolta in HLS scelto a mano: ${sec} (impostazioni avanzate).`
  }
}
