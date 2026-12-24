/**
 * Portare i dati della regia di oggi (eventi, playlist, categorie, correzioni dei brani) nel server standalone.
 *   - sul server di oggi: dal backup notturno della regia si prepara una copia da scaricare;
 *   - sullo standalone: il file si carica qui e il motore lo prende, lo mette al posto dei suoi dati e si riavvia.
 */
import { execFile } from 'node:child_process'
import { open, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RemoteCommand } from './protocol.ts'

/** La copia pronta si butta dopo un'ora: dentro ci sono anche le chiavi dei servizi (es. la voce Google). */
const COPIA_VALIDA_MS = 60 * 60_000
/** Il motore scarica il file e lo controlla prima di rispondere. */
const ATTESA_MOTORE_MS = 90_000

export interface DatiRegiaDeps {
  dataDir: string
  standalone: boolean
  backups: () => Promise<{ name: string; date: string }[]>
  backupDir: string
  comando: (cmd: RemoteCommand, by: string, attesaMs?: number) => Promise<unknown>
}

export class DatiRegia {
  /** Copia da scaricare (server di oggi). */
  readonly copia: string
  /** File caricato dal pannello, che il motore viene a prendere (standalone). */
  readonly arrivato: string
  private preparo: Promise<{ dataBackup: string; size: number }> | null = null
  private carico = false
  private scade: ReturnType<typeof setTimeout> | null = null
  private readonly d: DatiRegiaDeps

  constructor(d: DatiRegiaDeps) {
    this.d = d
    this.copia = join(d.dataDir, 'dati-regia.db')
    this.arrivato = join(d.dataDir, 'importa-regia.db')
    // resti di prima di un riavvio
    void rm(this.copia, { force: true }).catch(() => {})
    void rm(this.arrivato, { force: true }).catch(() => {})
  }

  /** Quello che la scheda del pannello deve sapere. */
  async stato(): Promise<{ standalone: boolean; backup: string | null; motore: unknown; motoreErrore: string | null }> {
    if (!this.d.standalone) return { standalone: false, backup: (await this.d.backups())[0]?.date ?? null, motore: null, motoreErrore: null }
    try {
      return { standalone: true, backup: null, motore: await this.d.comando({ type: 'importaStato' }, 'server'), motoreErrore: null }
    } catch {
      return { standalone: true, backup: null, motore: null, motoreErrore: 'Il motore della musica si sta avviando: aspetta un minuto.' }
    }
  }

  /** Prepara la copia dall'ultimo backup. Due richieste insieme aspettano la stessa copia. */
  prepara(): Promise<{ dataBackup: string; size: number }> {
    return (this.preparo ??= this.faiCopia().finally(() => (this.preparo = null)))
  }

  private async faiCopia(): Promise<{ dataBackup: string; size: number }> {
    const ultimo = (await this.d.backups())[0]
    if (!ultimo) throw new Error('Non c\'è ancora nessun backup della regia. Nella regia apri Collegamento e premi il pulsante del backup, poi torna qui.')
    await new Promise<void>((ok, ko) =>
      execFile(
        process.execPath,
        [fileURLToPath(new URL('./copiaDatiRegia.ts', import.meta.url)), join(this.d.backupDir, ultimo.name), this.copia],
        { timeout: 5 * 60_000 },
        (e, _out, err) => {
          if (!e) return ok()
          console.error('[dati regia] copia non riuscita:', String(err || e.message).trim().slice(-500))
          ko(new Error('Il backup della regia non si legge: fanne uno nuovo dalla regia (Collegamento) e riprova.'))
        }
      )
    )
    if (this.scade) clearTimeout(this.scade)
    this.scade = setTimeout(() => void rm(this.copia, { force: true }).catch(() => {}), COPIA_VALIDA_MS)
    this.scade.unref()
    return { dataBackup: ultimo.date, size: (await stat(this.copia)).size }
  }

  /** Riceve il file (`ricevi` lo scrive nel percorso dato) e lo fa usare al motore. */
  async porta(ricevi: (file: string) => Promise<unknown>, chi: string): Promise<void> {
    if (this.carico) throw new Error('I dati si stanno già caricando: aspetta che finisca.')
    this.carico = true
    try {
      await ricevi(this.arrivato)
      const f = await open(this.arrivato)
      const testa = Buffer.alloc(15)
      try {
        await f.read(testa, 0, 15, 0)
      } finally {
        await f.close()
      }
      if (testa.toString('latin1') !== 'SQLite format 3') {
        throw new Error('Non è il file giusto: serve quello scaricato dal pannello del server di oggi (dati-regia-….db).')
      }
      await this.d.comando({ type: 'importaRegia' }, chi, ATTESA_MOTORE_MS)
    } finally {
      this.carico = false
      await rm(this.arrivato, { force: true })
    }
  }
}
