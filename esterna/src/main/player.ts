/**
 * Player dei file del computer (scelta di cristian, 19/12/2026): l'elenco dei brani con il loro percorso resta
 * qui nel processo principale; la finestra vede solo nome, titolo e durata e chiede il file per id.
 */
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { BranoPlayer, ImpostazioniPlayer } from '../shared/api'

export interface BranoSalvato extends BranoPlayer {
  percorso: string
}

export interface PlayerSalvato {
  brani: BranoSalvato[]
  unoDopoAltro: boolean
  volumeDb: number
}

export const ESTENSIONI = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aif', 'aiff']
export const MAX_BRANI = 500
/** Oltre questa dimensione il file non si carica (un WAV di un'ora è circa 600 MB). */
export const MAX_BYTE = 400 * 1024 * 1024

export function playerPredefinito(): PlayerSalvato {
  return { brani: [], unoDopoAltro: false, volumeDb: -3 }
}

const testo = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')

/** Impostazioni del player lette dal file (rovinate o di una versione vecchia: si sistemano). */
export function pulisciPlayer(v: unknown): PlayerSalvato {
  const d = playerPredefinito()
  if (!v || typeof v !== 'object') return d
  const x = v as Partial<PlayerSalvato>
  const visti = new Set<string>()
  const brani = (Array.isArray(x.brani) ? x.brani : [])
    .filter((b): b is BranoSalvato => !!b && typeof b === 'object' && typeof b.percorso === 'string' && !!b.percorso && typeof b.id === 'string' && !!b.id)
    .filter((b) => !visti.has(b.id) && !!visti.add(b.id))
    .slice(0, MAX_BRANI)
    .map((b) => ({
      id: b.id.slice(0, 60),
      percorso: b.percorso,
      file: testo(b.file, 300) || basename(b.percorso),
      titolo: testo(b.titolo, 200),
      artista: testo(b.artista, 200),
      durata: Number.isFinite(Number(b.durata)) ? Math.max(0, Number(b.durata)) : 0
    }))
  const vol = Number(x.volumeDb)
  return { brani, unoDopoAltro: x.unoDopoAltro === true, volumeDb: Number.isFinite(vol) ? Math.min(12, Math.max(-60, vol)) : -3 }
}

/** Quello che vede la finestra (senza i percorsi). */
export function pubblico(p: PlayerSalvato): ImpostazioniPlayer {
  return { brani: p.brani.map(({ percorso: _p, ...b }) => b), unoDopoAltro: p.unoDopoAltro, volumeDb: p.volumeDb }
}

/**
 * Modifica chiesta dalla finestra: si possono spostare o togliere i brani già in elenco, non aggiungerne
 * (si aggiungono solo dalla finestra di scelta o trascinandoli) né cambiarne il percorso.
 */
export function applicaModifica(vecchio: PlayerSalvato, nuovo: unknown): PlayerSalvato {
  if (!nuovo || typeof nuovo !== 'object') return vecchio
  const n = nuovo as Partial<ImpostazioniPlayer>
  const perId = new Map(vecchio.brani.map((b) => [b.id, b]))
  const brani: BranoSalvato[] = []
  for (const b of Array.isArray(n.brani) ? n.brani : []) {
    const s = b && typeof b === 'object' ? perId.get((b as BranoPlayer).id) : undefined
    if (!s) continue
    perId.delete(s.id)
    // la durata la misura il player quando suona il brano la prima volta
    const durata = Number((b as BranoPlayer).durata)
    brani.push(!s.durata && Number.isFinite(durata) && durata > 0 ? { ...s, durata } : s)
  }
  const vol = Number(n.volumeDb)
  return {
    brani,
    unoDopoAltro: typeof n.unoDopoAltro === 'boolean' ? n.unoDopoAltro : vecchio.unoDopoAltro,
    volumeDb: Number.isFinite(vol) ? Math.min(12, Math.max(-60, vol)) : vecchio.volumeDb
  }
}

export function eAudio(percorso: string): boolean {
  return ESTENSIONI.includes(extname(percorso).slice(1).toLowerCase())
}

/** "Artista - Titolo" dal nome del file, quando il file non ha i dati dentro. */
export function daNomeFile(percorso: string): { artista: string; titolo: string } {
  const nome = basename(percorso, extname(percorso))
    .replace(/_/g, ' ')
    .replace(/^\s*\d{1,3}\s*[-.)]\s*/, '')
    .trim()
  const m = /^(.+?)\s+[-–]\s+(.+)$/.exec(nome)
  return m ? { artista: m[1].trim(), titolo: m[2].trim() } : { artista: '', titolo: nome }
}

type LeggiTag = (percorso: string) => Promise<{ artista?: string; titolo?: string; durata?: number }>

/** Legge titolo, artista e durata dal file (music-metadata); se manca qualcosa, dal nome del file. */
export const leggiTag: LeggiTag = async (percorso) => {
  try {
    const { parseFile } = await import('music-metadata')
    const m = await parseFile(percorso, { duration: false, skipCovers: true })
    return { artista: m.common.artist, titolo: m.common.title, durata: m.format.duration }
  } catch {
    return {}
  }
}

/** File nuovi da aggiungere: solo audio, esistenti, non troppo grandi, non già in elenco. */
export async function nuoviBrani(p: PlayerSalvato, percorsi: unknown[], tag: LeggiTag = leggiTag): Promise<PlayerSalvato> {
  const gia = new Set(p.brani.map((b) => b.percorso))
  const aggiunti: BranoSalvato[] = []
  for (const x of percorsi) {
    if (typeof x !== 'string' || !x || gia.has(x) || !eAudio(x)) continue
    if (p.brani.length + aggiunti.length >= MAX_BRANI) break
    try {
      const st = statSync(x)
      if (!st.isFile() || st.size > MAX_BYTE) continue
    } catch {
      continue
    }
    gia.add(x)
    const t = await tag(x)
    const n = daNomeFile(x)
    aggiunti.push({
      id: randomUUID(),
      percorso: x,
      file: basename(x),
      titolo: (t.titolo ?? '').trim().slice(0, 200) || n.titolo,
      artista: (t.artista ?? '').trim().slice(0, 200) || n.artista,
      durata: t.durata && Number.isFinite(t.durata) ? t.durata : 0
    })
  }
  return { ...p, brani: [...p.brani, ...aggiunti] }
}

/** Il file di un brano in elenco (errori in parole semplici). */
export async function leggiFile(p: PlayerSalvato, id: unknown): Promise<ArrayBuffer> {
  const b = p.brani.find((x) => x.id === id)
  if (!b) throw new Error('Questo brano non è più nell\'elenco.')
  let buf: Buffer
  try {
    if (statSync(b.percorso).size > MAX_BYTE) throw new Error('grande')
    buf = await readFile(b.percorso)
  } catch {
    throw new Error(`Non trovo più il file "${b.file}": forse è stato spostato o la chiavetta è staccata.`)
  }
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}
