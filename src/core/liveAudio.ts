/**
 * Riconoscimento dei live dal suono: applausi e pubblico all'inizio o alla fine del brano.
 *
 * Gli applausi sono un rumore "piatto" (tutte le frequenze insieme, come un fruscio), la musica no. Si leggono i
 * primi e gli ultimi secondi del brano e, come riferimento, un pezzo dal mezzo; ogni secondo si misura come fa il
 * taglio delle parti non musicali (musicBounds.ts): è "pubblico" solo se è rumore piatto e molto più piatto del
 * mezzo del brano, così una canzone rock con chitarre distorte o piatti non viene presa per un live.
 * È un indizio, non una certezza: il brano finisce nella lista "Da controllare" e decidi tu (scelta di cristian
 * del 20/11/2026).
 *
 * Versione 2 (6/12/2026): la prima versione usava aspectralstats di ffmpeg, che misura la piattezza ogni 23 ms
 * (non ogni mezzo secondo) e sullo spettro "in ampiezza", dove anche la musica supera 0,3: quasi tutta la libreria
 * risultava live.
 */
import { spawn } from 'node:child_process'
import { bassaPriorita } from './priorita'
import { BOUNDS_SAMPLE_RATE, blockFeatures, bodyOf, classify } from './musicBounds'

/** Versione del calcolo: i brani controllati con una versione precedente si ricontrollano in background. */
export const LIVE_VERSION = 2
/** Secondi analizzati all'inizio e alla fine del brano. */
export const SECONDI_INIZIO = 10
export const SECONDI_FINE = 12
/** Secondi presi dal mezzo del brano come riferimento. */
export const SECONDI_CORPO = 20
/** Volume minimo (dBFS) perché conti: sotto è silenzio o coda di una dissolvenza. */
export const VOLUME_MINIMO = -50
/** Secondi di pubblico (inizio o fine) da cui il brano sembra live. */
export const SECONDI_LIVE = 3

/** Legge un pezzo del file come campioni mono a BOUNDS_SAMPLE_RATE. */
function leggi(ffmpeg: string, path: string, pos: string[], dopo: string[], signal?: AbortSignal): Promise<Float32Array> {
  const args = [
    '-hide_banner',
    '-nostats',
    '-nostdin',
    '-v',
    'error',
    ...pos,
    '-protocol_whitelist',
    'file',
    '-i',
    path,
    ...dopo,
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(BOUNDS_SAMPLE_RATE),
    '-f',
    'f32le',
    'pipe:1'
  ]
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true, signal })
    bassaPriorita(p.pid)
    const chunks: Buffer[] = []
    let size = 0
    let err = ''
    p.stdout.on('data', (d: Buffer) => {
      // al massimo un minuto di audio (difesa da opzioni ignorate da file strani)
      if (size < BOUNDS_SAMPLE_RATE * 4 * 60) {
        chunks.push(d)
        size += d.length
      }
    })
    p.stderr.on('data', (d: Buffer) => {
      if (err.length < 4000) err += d.toString()
    })
    p.on('error', reject)
    p.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(err.trim() || `ffmpeg è uscito con codice ${code}`))
        return
      }
      const all = Buffer.concat(chunks)
      const pcm = new Float32Array(Math.floor(all.length / 4))
      new Uint8Array(pcm.buffer).set(all.subarray(0, pcm.length * 4))
      resolve(pcm)
    })
  })
}

/** Secondi di "pubblico" in un pezzo di audio, rispetto al corpo del brano. */
export function secondiPubblico(pezzo: Float32Array, corpo: Float32Array | null, sr = BOUNDS_SAMPLE_RATE): number {
  const blocks = blockFeatures(pezzo, sr)
  // senza riferimento (brano corto o mezzo illeggibile) vale solo la soglia fissa della piattezza
  const body = bodyOf(corpo && corpo.length >= 5 * sr ? blockFeatures(corpo, sr) : [])
  return blocks.filter((b) => b.db > VOLUME_MINIMO && classify(b, body) === 'noise').length
}

/**
 * Secondi di pubblico (applausi, grida) all'inizio e alla fine del file: il più alto dei due.
 * Da SECONDI_LIVE in su il brano sembra un live. `durata` (secondi) serve per il pezzo di riferimento dal mezzo.
 */
export async function secondiApplausi(ffmpeg: string, path: string, signal?: AbortSignal, durata = 0): Promise<number> {
  const inizio = await leggi(ffmpeg, path, [], ['-t', String(SECONDI_INIZIO)], signal)
  const fine = await leggi(ffmpeg, path, ['-sseof', `-${SECONDI_FINE}`], ['-t', String(SECONDI_FINE)], signal)
  let corpo: Float32Array | null = null
  if (durata >= SECONDI_INIZIO + SECONDI_FINE + SECONDI_CORPO) {
    const da = Math.max(0, durata / 2 - SECONDI_CORPO / 2)
    corpo = await leggi(ffmpeg, path, ['-ss', da.toFixed(1)], ['-t', String(SECONDI_CORPO)], signal).catch(() => null)
  }
  return Math.max(secondiPubblico(inizio, corpo), secondiPubblico(fine, corpo))
}
