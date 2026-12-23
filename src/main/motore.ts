/**
 * Motore musicale del server standalone (richiesta di cristian, 23/12/2026): la stessa regia, senza finestra e senza
 * PC, che manda avanti la musica 24 ore su 24 dentro il server della radio.
 *
 * Si accende con RADIO_MOTORE=si (lo fa standalone/docker-compose.motore.yml). Non c'è nessuno davanti allo schermo,
 * quindi tutto quello che nella regia si sceglie a mano arriva dalle variabili d'ambiente:
 *   - parte da sola in AUTOMATICO, anche dopo un riavvio;
 *   - le cartelle della musica, dei jingle e degli spot sono fisse;
 *   - l'audio va al mixer del server (Liquidsoap) sulla rete interna e i comandi arrivano dal pannello;
 *   - niente AI locale: le rotazioni si preparano con il file per Claude.
 */
import { existsSync } from 'node:fs'
import { verificaChiave } from '../../ponte/controllo/src/licenza.ts'
import type { Settings, TrackKind } from '../core/types'

export interface ConfigMotore {
  chiave: string
  nomeRadio: string
  /** Servizio di controllo del server (rete interna). */
  controlloHost: string
  controlloPorta: number
  token: string
  /** Mixer del server (Liquidsoap), ingresso SRT. */
  mixerHost: string
  srtPorta: number
  srtFrase: string
  cartelle: { path: string; kind: TrackKind }[]
}

const numero = (v: string | undefined, base: number): number => {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : base
}

/** La configurazione del motore, o null se questa è una regia normale. */
export function motoreDaAmbiente(env: Record<string, string | undefined>): ConfigMotore | null {
  if (env.RADIO_MOTORE !== 'si') return null
  return {
    chiave: env.CHIAVE_ATTIVAZIONE ?? '',
    nomeRadio: env.NOME_RADIO?.trim() || 'Radio',
    controlloHost: env.MOTORE_CONTROLLO_HOST || 'controllo',
    controlloPorta: numero(env.MOTORE_CONTROLLO_PORTA, 9080),
    token: env.CONTROLLO_TOKEN ?? '',
    mixerHost: env.MOTORE_MIXER_HOST || 'liquidsoap',
    srtPorta: numero(env.SRT_PORT, 9000),
    srtFrase: env.SRT_PASSPHRASE ?? '',
    cartelle: [
      { path: env.MOTORE_MUSICA || '/musica', kind: 'music' },
      { path: env.MOTORE_JINGLE || '/jingle', kind: 'jingle' },
      { path: env.MOTORE_SPOT || '/spot', kind: 'spot' }
    ]
  }
}

/** Perché il motore non può partire (null = può). */
export function motivoFermo(c: ConfigMotore): string | null {
  const k = verificaChiave(c.chiave)
  if (!k.ok) return `chiave di attivazione: ${k.errore}. Incollala nel pannello`
  if (!c.token) return 'manca CONTROLLO_TOKEN'
  return null
}

/** Impostazioni che nel motore non si scelgono a mano: si rimettono a ogni avvio. */
export function impostazioniMotore(c: ConfigMotore, s: Settings): Partial<Settings> {
  return {
    radioName: c.nomeRadio,
    // musica 24 ore su 24: dopo un riavvio si riparte sempre da soli
    playoutMode: 'auto',
    benvenutoFatto: true,
    outputDeviceId: '',
    previewDeviceId: '',
    ponte: {
      ...s.ponte,
      enabled: true,
      host: c.controlloHost,
      controlPort: c.controlloPorta,
      controlHttps: false,
      controlToken: c.token,
      srtPort: c.srtPorta,
      passphrase: c.srtFrase,
      // rete interna del server: niente 4G da assorbire e qualità alta
      latencyMs: 200,
      bitrateKbps: 256,
      source: 'programma',
      inputDeviceId: '',
      remoteControl: true,
      sendMetadata: true,
      // la musica è già sul server: niente copia
      librarySync: false
    }
  }
}

/** Cartelle da aggiungere alla libreria (quelle che esistono e non ci sono ancora). */
export function cartelleDaAggiungere(c: ConfigMotore, presenti: { path: string }[], esiste: (p: string) => boolean = existsSync): ConfigMotore['cartelle'] {
  const gia = new Set(presenti.map((f) => f.path))
  return c.cartelle.filter((f) => !gia.has(f.path) && esiste(f.path))
}

/** All'avvio con una libreria grande la messa in onda ci mette di più a dare il primo segno di vita. */
export const MOTORE_AVVIO_MS = 180_000

/** Dopo quanto tempo senza segni di vita della messa in onda il motore si chiude (Docker lo riavvia). */
export const MOTORE_FERMO_MS = 60_000

/**
 * Guardiano: la messa in onda manda il suo stato ogni secondo. Se tace per un minuto (finestra caduta o bloccata)
 * si chiude tutto e Docker riavvia il motore da capo: nessuno è lì davanti per farlo a mano.
 */
export function guardiano(chiudi: (motivo: string) => void, limiteMs = MOTORE_FERMO_MS, now: () => number = Date.now): { vivo: () => void; ferma: () => void } {
  let ultimo = now()
  let partita = false
  const t = setInterval(() => {
    const limite = partita ? limiteMs : Math.max(limiteMs, MOTORE_AVVIO_MS)
    if (now() - ultimo < limite) return
    clearInterval(t)
    chiudi(`la messa in onda non dà segni di vita da ${Math.round(limite / 1000)} secondi: riavvio il motore`)
  }, 5000)
  return {
    vivo: () => {
      ultimo = now()
      partita = true
    },
    ferma: () => clearInterval(t)
  }
}
