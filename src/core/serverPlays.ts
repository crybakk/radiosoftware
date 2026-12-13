/**
 * Brani suonati dal server quando la regia non è in onda (diretta autonoma, musica di riserva):
 * si scaricano dal ponte e si aggiungono al registro di trasmissione, così finiscono nel report SIAE.
 */
import type { RadioDb } from './db'
import type { PonteClient, ServerPlay } from './ponteClient'
import { serverId } from './serverLibrary'
import type { Track } from './types'

/** Il ponte tiene 400 giorni: al primo collegamento si prende tutto quello che c'è. */
const FIRST_IMPORT_DAYS = 400
/** Si riscarica anche un po' di prima dell'ultimo passaggio importato, per sicurezza (i doppioni si scartano). */
const OVERLAP_MS = 24 * 3600_000

export function extId(p: ServerPlay): string {
  return `server:${p.source}:${p.at}:${p.id}`
}

/** Percorso sul server → brano della libreria della regia. */
export function serverIndex(db: RadioDb): Map<string, Track> {
  const folders = db.listFolders()
  const map = new Map<string, Track>()
  for (const { track } of db.musicForServer()) {
    const id = serverId(track.path, folders)
    if (id && !map.has(id)) map.set(id, track)
  }
  return map
}

/** Aggiunge al registro i passaggi nuovi. Restituisce quanti ne ha aggiunti. */
export function importPlays(db: RadioDb, plays: ServerPlay[], index: Map<string, Track>): number {
  let added = 0
  for (const p of plays) {
    if (!p || typeof p.at !== 'string' || !p.source) continue
    // una data illeggibile farebbe fallire ogni importazione (si riscarica sempre l'ultimo giorno): si salta
    const at = Date.parse(p.at)
    if (Number.isNaN(at)) continue
    const track = (p.id && index.get(p.id)) || null
    const ok = db.importPlay({
      extId: extId(p),
      // stessa forma del registro della regia, così i confronti tra date (testo) sono giusti
      startedAt: new Date(at).toISOString(),
      seconds: Number(p.duration) || 0,
      source: p.source,
      track,
      title: p.title ?? '',
      artist: p.artist ?? '',
      composer: p.composer ?? '',
      publisher: p.publisher ?? ''
    })
    if (ok) added++
  }
  return added
}

/** Scarica dal ponte e importa. */
export async function syncServerPlays(db: RadioDb, client: PonteClient, now = new Date()): Promise<number> {
  const last = db.lastServerPlay()
  const from = last
    ? new Date(new Date(last).getTime() - OVERLAP_MS)
    : new Date(now.getTime() - FIRST_IMPORT_DAYS * 86400_000)
  const plays = await client.listPlays(from, new Date(now.getTime() + 60_000))
  if (!Array.isArray(plays) || !plays.length) return 0
  // ogni 10 minuti si riscarica l'ultimo giorno: quasi sempre passaggi già importati. L'indice di tutta la libreria
  // (20.000 brani) si costruisce solo se c'è davvero qualcosa di nuovo
  const nuovi = plays.filter((p) => !(p && typeof p.at === 'string' && p.source && db.hasImportedPlay(extId(p))))
  if (!nuovi.length) return 0
  return importPlays(db, nuovi, serverIndex(db))
}
