/**
 * Copia dei dati della regia da portare nel server standalone, fatta in un processo a parte (vedi datiRegia.ts):
 * su una libreria grande dura qualche secondo e il servizio di controllo non deve fermarsi mentre si è in onda.
 *
 *   node copiaDatiRegia.ts <backup.db> <copia.db>
 *
 * Dalla copia si tolgono il collegamento con questo server (indirizzo e token: nello standalone sono i suoi) e il
 * registro dei brani suonati, che resta della radio di oggi.
 */
import { copyFileSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

export function copiaDatiRegia(backup: string, copia: string): void {
  const tmp = `${copia}.lavoro`
  const pulisci = (): void => {
    for (const ext of ['', '-wal', '-shm', '-journal']) rmSync(tmp + ext, { force: true })
  }
  pulisci()
  rmSync(copia, { force: true })
  copyFileSync(backup, tmp)
  try {
    const db = new DatabaseSync(tmp)
    try {
      db.exec('PRAGMA trusted_schema = OFF')
      const codice = db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").all() as { type: string; name: string }[]
      for (const r of codice) db.exec(`DROP ${r.type === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS "${r.name.replace(/"/g, '""')}"`)
      db.exec("DELETE FROM settings WHERE key = 'ponte'")
      db.exec('DELETE FROM play_log')
      // riscrive tutto il file: quello che è stato tolto non resta nemmeno nello spazio libero
      db.prepare('VACUUM INTO ?').run(copia)
    } finally {
      db.close()
    }
  } finally {
    pulisci()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) copiaDatiRegia(process.argv[2], process.argv[3])
