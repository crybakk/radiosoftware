/**
 * Server standalone: i dati della regia di oggi (eventi, playlist, categorie) arrivano dal pannello, il motore li
 * mette al posto dei suoi e si riavvia. Come si adattano al server è in core/importaRegia.ts.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { RadioDb, sanitizeRestoredFile } from '../core/db'
import type { StatoImport } from '../core/importaRegia'
import type { Settings, TrackKind } from '../core/types'
import { RESTORE_FILE } from './ponte'

/** Perché l'ultima volta non è andata (lo mostra il pannello). */
const ERRORE = 'importa-regia-errore.txt'

export type RispostaImport = { stato: StatoImport | null; errore: string | null }

/** Il file è davvero il database di una regia, intero? Lancia un errore da mostrare così com'è. */
export function controllaDatabase(file: string): void {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA trusted_schema = OFF')
    const tabelle = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name))
    if (!['tracks', 'schedule', 'settings', 'folders'].every((t) => tabelle.has(t))) throw new Error('altro')
    const esito = db.prepare('PRAGMA quick_check(1)').get() as { quick_check: string }
    if (esito.quick_check !== 'ok') throw new Error('rovinato')
  } catch {
    throw new Error('Il file non contiene i dati di una regia, oppure è rovinato: scaricalo di nuovo dal pannello del server di oggi')
  } finally {
    db?.close()
  }
}

/** Mette da parte i dati arrivati: prendono il posto di quelli di adesso al prossimo avvio. */
export function mettiDaParte(dataDir: string, dati: Uint8Array): void {
  const tmp = join(dataDir, `${RESTORE_FILE}.arrivo`)
  const pulisci = (): void => {
    for (const ext of ['', '-wal', '-shm']) rmSync(tmp + ext, { force: true })
  }
  pulisci()
  writeFileSync(tmp, dati)
  try {
    controllaDatabase(tmp)
    sanitizeRestoredFile(tmp)
    // si apre già qui come farà il motore: se qualcosa non va, la musica continua con i dati di prima.
    // Il segno "da adattare" sta dentro il database: con i percorsi del PC non parte mai, nemmeno dopo un riavvio a metà
    const db = new RadioDb(tmp)
    try {
      db.listEvents()
      db.getSettings()
      db.segnaImport()
    } finally {
      db.close()
    }
    renameSync(tmp, join(dataDir, RESTORE_FILE))
    rmSync(join(dataDir, ERRORE), { force: true })
  } finally {
    pulisci()
  }
}

/** I dati nuovi non sono andati: resta tutto com'era e il pannello dice perché. */
export function importFallito(dataDir: string): void {
  writeFileSync(join(dataDir, ERRORE), "I dati della regia non si sono potuti usare: qui è rimasto tutto com'era. Scaricali di nuovo dal server di oggi e riprova.")
}

/** Il database di prima dell'ultimo ripristino (dentro c'è il registro dei brani suonati di questo server). */
function databaseDiPrima(dataDir: string): string | null {
  const nomi = readdirSync(dataDir).filter((n) => /^radio-prima-del-ripristino-.*\.db$/.test(n)).sort()
  const ultimo = nomi.at(-1)
  return ultimo ? join(dataDir, ultimo) : null
}

/**
 * All'avvio, col database della regia già al suo posto: percorsi, registro e cartelle di questo server.
 * Se non riesce rimette il database di prima e restituisce false: il motore deve ripartire.
 */
export function adattaDati(db: RadioDb, dataDir: string, cartelle: { path: string }[], unisciRegistri = false): boolean {
  const prima = databaseDiPrima(dataDir)
  try {
    db.preparaImport(prima, cartelle, new Date(), unisciRegistri)
    return true
  } catch (e) {
    console.error('[motore] dati della regia non adattati:', e)
    db.close()
    const attuale = join(dataDir, 'radio.db')
    for (const ext of ['', '-wal', '-shm']) rmSync(attuale + ext, { force: true })
    if (prima) renameSync(prima, attuale)
    importFallito(dataDir)
    return false
  }
}

/** Impostazioni che appartengono a questo PC: i dati dello standalone non le cambiano. */
const DEL_PC = ['ponte', 'outputDeviceId', 'previewDeviceId', 'cartellaRegistrazioni', 'testoGrande', 'mostraAvanzate', 'playoutMode'] as const

/**
 * Regia aggiunta a un server standalone, primo avvio con i dati del server: cartelle, collegamento e schede audio restano
 * quelli di questo PC. Senza cartelle della musica se ne crea una (`base`), dove arriveranno i brani dal server.
 * false = non riuscito, è tornato tutto com'era.
 */
export function adattaAlPc(db: RadioDb, dataDir: string, base: string): boolean {
  const prima = databaseDiPrima(dataDir)
  let cartelle: { path: string; kind: TrackKind }[] = []
  let mie: Partial<Settings> = {}
  if (prima) {
    const vecchio = new RadioDb(prima)
    try {
      cartelle = vecchio.listFolders()
      const s = vecchio.getSettings()
      mie = Object.fromEntries(DEL_PC.map((k) => [k, s[k]]))
    } finally {
      vecchio.close()
    }
  }
  for (const [kind, nome] of [['music', 'Musica'], ['jingle', 'Jingle'], ['spot', 'Spot']] as const) {
    if (cartelle.some((c) => c.kind === kind)) continue
    const path = join(base, nome)
    mkdirSync(path, { recursive: true })
    cartelle.push({ path, kind })
  }
  if (!adattaDati(db, dataDir, cartelle, true)) return false
  for (const c of cartelle) db.addFolder(c.path, c.kind)
  const s = { ...db.getSettings(), ...mie }
  // i brani scendono dal server con l'invio della libreria
  db.saveSettings({ ...mie, benvenutoFatto: true, ponte: { ...s.ponte, librarySync: true } })
  return true
}

export function rispostaImport(db: RadioDb, dataDir: string): RispostaImport {
  return { stato: db.statoImport(), errore: existsSync(join(dataDir, ERRORE)) ? readFileSync(join(dataDir, ERRORE), 'utf8') : null }
}
