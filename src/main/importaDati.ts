/**
 * Server standalone: i dati della regia di oggi (eventi, playlist, categorie) arrivano dal pannello, il motore li
 * mette al posto dei suoi e si riavvia. Come si adattano al server è in core/importaRegia.ts.
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { RadioDb, sanitizeRestoredFile } from '../core/db'
import type { StatoImport } from '../core/importaRegia'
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
export function adattaDati(db: RadioDb, dataDir: string, cartelle: { path: string }[]): boolean {
  const prima = databaseDiPrima(dataDir)
  try {
    db.preparaImport(prima, cartelle)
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

export function rispostaImport(db: RadioDb, dataDir: string): RispostaImport {
  return { stato: db.statoImport(), errore: existsSync(join(dataDir, ERRORE)) ? readFileSync(join(dataDir, ERRORE), 'utf8') : null }
}
