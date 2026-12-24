import { readdir, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { isUnder, type RadioDb, type ScannedFile } from './db'
import type { FileServer } from './importaRegia'
import type { LibraryFolder, TrackKind } from './types'
import { CARTELLA_SCARTI } from './pulizia'

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus'])

export interface ScanProgress {
  folder: string
  seen: number
  added: number
  updated: number
  errors: number
  disabled: number
  done: boolean
  /** File che si stanno ancora copiando, letti al prossimo giro. */
  recent?: number
  /** Cartelle della libreria che adesso non si raggiungono (chiavetta tolta, disco spento): brani nascosti. */
  offline?: number
}

/** Errore per i file con estensione audio che non contengono audio (vuoti, rovinati, rinominati). */
export class NotAudioError extends Error {
  constructor(path: string) {
    super(`Il file non contiene audio leggibile: ${path}`)
  }
}

/** Elenca i file audio sotto `dir`. Le cartelle che non si possono leggere finiscono in `unreadable`. */
async function* walk(dir: string, unreadable: string[]): AsyncGenerator<string> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    unreadable.push(dir)
    return
  }
  for (const e of entries) {
    // cartelle nascoste e quella dei file tolti dalla libreria (da cancellare a mano)
    if (e.name.startsWith('.') || (e.isDirectory() && e.name === CARTELLA_SCARTI)) continue
    const full = join(dir, e.name)
    if (e.isDirectory()) yield* walk(full, unreadable)
    else if (e.isFile() && AUDIO_EXTENSIONS.has(extname(e.name).toLowerCase())) yield full
  }
}

/** "Artista - Titolo.mp3" → { artist, title } quando i tag mancano. */
export function guessFromFilename(file: string): { artist: string; title: string } {
  const base = file.split(/[\\/]/).pop() ?? file
  const name = basename(base, extname(base)).replace(/_/g, ' ').trim()
  const cleaned = name.replace(/^\d{1,3}[\s.\-_]+/, '')
  const m = cleaned.match(/^(.+?)\s+-\s+(.+)$/)
  if (m) return { artist: m[1].trim(), title: m[2].trim() }
  return { artist: '', title: cleaned }
}

function firstText(v: unknown): string {
  if (Array.isArray(v)) return v.map(firstText).filter(Boolean).join(', ')
  if (v == null) return ''
  if (typeof v === 'object' && 'text' in (v as Record<string, unknown>)) return String((v as { text: unknown }).text)
  return String(v)
}

export async function readFileInfo(path: string, kind: TrackKind): Promise<ScannedFile> {
  const st = await stat(path)
  const { parseFile } = await import('music-metadata')
  const meta = await parseFile(path, { duration: false, skipCovers: true })
  // file vuoto o non audio: niente durata e niente frequenza di campionamento
  if (!((meta.format.duration ?? 0) > 0) && !((meta.format.sampleRate ?? 0) > 0)) throw new NotAudioError(path)
  const c = meta.common
  const fallback = guessFromFilename(path)
  const native = meta.native ?? {}
  // ID3v2 TPUB (editore) e TSRC (ISRC) quando non mappati in "common".
  const findNative = (ids: string[]): string => {
    for (const tags of Object.values(native)) {
      for (const t of tags) if (ids.includes(t.id)) return firstText(t.value)
    }
    return ''
  }
  return {
    path,
    kind,
    size: st.size,
    mtime: st.mtimeMs,
    title: (c.title ?? '').trim() || fallback.title,
    artist: (c.artist ?? '').trim() || fallback.artist,
    album: (c.album ?? '').trim(),
    year: c.year ?? null,
    genre: firstText(c.genre),
    composer: firstText(c.composer),
    publisher: firstText(c.label) || findNative(['TPUB', 'PUBLISHER', 'LABEL']),
    isrc: firstText(c.isrc) || findNative(['TSRC', 'ISRC']),
    duration: meta.format.duration ?? 0,
    bitrate: meta.format.bitrate ? Math.round(meta.format.bitrate / 1000) : 0,
    sampleRate: meta.format.sampleRate ?? 0
  }
}

interface ScanCtx {
  db: RadioDb
  progress: ScanProgress
  seenPaths: Set<string>
  unreadable: string[]
  /** Brani nuovi o cambiati (da preparare). */
  ids: number[]
  caseInsensitive: boolean
  recentMs: number
  /** Ritrovato almeno un brano arrivato con i dati della regia (server standalone). */
  adottati?: boolean
  onProgress?: (p: ScanProgress) => void
}

/** Legge i file sotto `start` (dentro la cartella della libreria `folder`). */
async function scanTree(folder: LibraryFolder, start: string, c: ScanCtx): Promise<void> {
  const { db, progress } = c
  for await (const file of walk(start, c.unreadable)) {
    c.seenPaths.add(file)
    progress.seen++
    try {
      const st = await stat(file)
      // file che si sta ancora copiando (o una registrazione in corso): si legge al prossimo giro
      if (c.recentMs > 0 && Date.now() - st.mtimeMs < c.recentMs) {
        progress.recent = (progress.recent ?? 0) + 1
        continue
      }
      // file rinominato cambiando solo maiuscole/minuscole: resta lo stesso brano (correzioni, tipo, storico)
      if (c.caseInsensitive && !db.fileState(file)) {
        const old = db.findByPath(file, true)
        if (old && old.path !== file) db.renameTrackPath(old.id, file)
      }
      // server standalone: un brano arrivato con i dati della regia ritrova qui il suo file
      if (!db.fileState(file) && db.adottaImportato({ path: file, size: st.size, mtime: st.mtimeMs, kind: folder.kind })) c.adottati = true
      const prev = db.fileState(file)
      const unchanged = prev && prev.size === st.size && Math.abs(prev.mtime - st.mtimeMs) < 1
      const info = unchanged ? null : await readFileInfo(file, folder.kind)
      // cartella tolta dalla libreria durante la scansione: i suoi brani restano disabilitati
      if (!db.listFolders().some((f) => f.id === folder.id)) break
      if (!info) {
        // non modificato: riabilitato se era sparito, tipo della cartella se non cambiato a mano. Se non c'è niente
        // da cambiare non si scrive nel database: il controllo ogni 10 minuti su 20.000 brani faceva 20.000 scritture
        // (e altrettante attese del disco) che rallentavano tutta la regia
        if (!prev || prev.missing !== false || (prev.kindManual !== true && prev.kind !== folder.kind)) db.refreshUnchanged(file, folder.kind)
      } else {
        c.ids.push(db.upsertScanned(info))
        if (prev) progress.updated++
        else progress.added++
      }
    } catch (e) {
      progress.errors++
      // un file non audio non va in onda: se era in libreria viene disabilitato come se fosse sparito
      if (e instanceof NotAudioError) c.seenPaths.delete(file)
    }
    if (progress.seen % 50 === 0) c.onProgress?.({ ...progress })
  }
}

/**
 * Server standalone, subito dopo aver portato i dati della regia: ritrova i brani tra i file già sul server prima che
 * parta la musica, senza rileggerli uno per uno (quello lo fa poi il controllo della libreria).
 */
export async function ritrovaBrani(db: RadioDb): Promise<number> {
  const files: FileServer[] = []
  for (const folder of db.listFolders()) {
    for await (const file of walk(resolve(folder.path), [])) {
      const st = await stat(file).catch(() => null)
      if (st) files.push({ path: file, size: st.size, mtime: st.mtimeMs, kind: folder.kind })
    }
  }
  return db.adottaImportati(files)
}

/** La cartella c'è e si legge (una chiavetta USB staccata o un disco spento no). */
export async function raggiungibile(dir: string): Promise<boolean> {
  try {
    if (!(await stat(dir)).isDirectory()) return false
    await readdir(dir)
    return true
  } catch {
    return false
  }
}

export interface ScanOptions {
  /** I file modificati da meno di così (ms) si saltano: si stanno ancora copiando. */
  recentMs?: number
  /** Su Windows "canzone.mp3" e "Canzone.mp3" sono lo stesso file. */
  caseInsensitive?: boolean
}

/**
 * Scansiona tutte le cartelle della libreria. I file non modificati vengono saltati,
 * quelli spariti vengono disabilitati (non cancellati, per non perdere lo storico).
 * Una cartella della libreria che non si raggiunge (chiavetta USB tolta, disco o NAS spento) è "staccata":
 * i suoi brani si nascondono finché non torna, e quando torna riappaiono con le analisi che avevano.
 * Le sottocartelle che non si riescono a leggere invece non toccano i loro brani: ognuna conta come un errore.
 */
export async function scanLibrary(
  db: RadioDb,
  onProgress?: (p: ScanProgress) => void,
  caseInsensitive = process.platform === 'win32',
  opts: ScanOptions = {}
): Promise<ScanProgress & { ids: number[] }> {
  const folders = db.listFolders()
  const c: ScanCtx = {
    db,
    progress: { folder: '', seen: 0, added: 0, updated: 0, errors: 0, disabled: 0, done: false, offline: 0 },
    seenPaths: new Set<string>(),
    unreadable: [],
    ids: [],
    caseInsensitive,
    recentMs: opts.recentMs ?? 0,
    onProgress
  }
  const { progress } = c
  // i brani aggiunti da altri durante la scansione (download dal server, playlist) non vanno disabilitati
  const lastId = db.lastTrackId()
  for (const folder of folders) {
    progress.folder = folder.path
    if (!(await raggiungibile(resolve(folder.path)))) {
      progress.offline = (progress.offline ?? 0) + 1
      continue
    }
    const before = c.unreadable.length
    await scanTree(folder, resolve(folder.path), c)
    progress.errors += c.unreadable.length - before
  }
  progress.disabled = db.disableMissing(
    c.seenPaths,
    folders.map((f) => resolve(f.path)),
    c.unreadable,
    lastId
  )
  if (c.adottati) db.sistemaCartelleImport()
  progress.done = true
  onProgress?.({ ...progress })
  return { ...progress, ids: c.ids }
}

/**
 * Scansiona solo una cartella (e le sue sottocartelle) dentro la libreria: per i brani appena copiati,
 * in pochi secondi invece di rileggere tutta la libreria. Se la cartella non c'è più (cancellata, rinominata,
 * chiavetta tolta) i suoi brani si nascondono. null = la cartella non è dentro la libreria.
 */
export async function scanFolder(
  db: RadioDb,
  dir: string,
  onProgress?: (p: ScanProgress) => void,
  opts: ScanOptions = {}
): Promise<(ScanProgress & { ids: number[] }) | null> {
  const target = resolve(dir)
  const caseInsensitive = opts.caseInsensitive ?? process.platform === 'win32'
  const sotto = (p: string, d: string): boolean => (caseInsensitive ? isUnder(p.toLowerCase(), d.toLowerCase()) : isUnder(p, d))
  // la cartella della libreria più "vicina" decide il tipo dei brani
  const folder = db
    .listFolders()
    .filter((f) => sotto(target, resolve(f.path)))
    .sort((a, b) => resolve(b.path).length - resolve(a.path).length)[0]
  if (!folder) return null
  // stesso modo di scrivere il percorso dei brani già in libreria (maiuscole della cartella della libreria)
  const root = resolve(folder.path)
  const start = root + target.slice(root.length)
  const c: ScanCtx = {
    db,
    progress: { folder: start, seen: 0, added: 0, updated: 0, errors: 0, disabled: 0, done: false, offline: 0 },
    seenPaths: new Set<string>(),
    unreadable: [],
    ids: [],
    caseInsensitive,
    recentMs: opts.recentMs ?? 0,
    onProgress
  }
  const lastId = db.lastTrackId()
  if (await raggiungibile(start)) await scanTree(folder, start, c)
  else if (start === root) c.progress.offline = 1
  c.progress.errors += c.unreadable.length
  c.progress.disabled = db.disableMissing(c.seenPaths, [start], c.unreadable, lastId)
  if (c.adottati) db.sistemaCartelleImport()
  c.progress.done = true
  onProgress?.({ ...c.progress })
  return { ...c.progress, ids: c.ids }
}
