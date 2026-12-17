/**
 * Registro del server (17/12/2026): tutto quello che il controllo scrive con console.log/warn/error finisce anche
 * in un file nella cartella dei dati, così si può leggere da remoto (collegamento con Claude, vedi mcp.ts) senza
 * entrare sul server. Il file si ruota a 5 MB (si tiene la parte precedente in .1): circa una settimana di righe.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from 'node:fs'
import { format } from 'node:util'

export const REGISTRO_MAX_BYTES = 5 * 1024 * 1024

export interface RigaRegistro {
  /** Ora della riga (ISO, UTC). */
  ora: string
  testo: string
}

export class RegistroServer {
  private size = -1
  readonly file: string
  private readonly maxBytes: number
  private readonly now: () => Date

  constructor(file: string, maxBytes = REGISTRO_MAX_BYTES, now: () => Date = () => new Date()) {
    this.file = file
    this.maxBytes = maxBytes
    this.now = now
  }

  /** Scrive una riga. Non lancia mai errori: il registro non deve far cadere il server. */
  scrivi(testo: string): void {
    try {
      const riga = `${this.now().toISOString()} ${testo.replace(/\r?\n/g, '\n    ')}\n`
      if (this.size < 0) this.size = existsSync(this.file) ? statSync(this.file).size : 0
      if (this.size + riga.length > this.maxBytes && this.size > 0) {
        renameSync(this.file, `${this.file}.1`)
        this.size = 0
      }
      appendFileSync(this.file, riga)
      this.size += Buffer.byteLength(riga)
    } catch {
      // disco pieno o cartella sparita: si continua solo con la console
    }
  }

  /** Aggancia console.log/info/warn/error: tutto va ancora sulla console e in più nel file. */
  aggancia(): void {
    for (const k of ['log', 'info', 'warn', 'error'] as const) {
      const orig = console[k].bind(console)
      console[k] = (...args: unknown[]) => {
        orig(...args)
        this.scrivi(`${k === 'warn' || k === 'error' ? `[${k === 'warn' ? 'attenzione' : 'errore'}] ` : ''}${format(...args)}`)
      }
    }
  }

  /**
   * Righe del registro, dalla più vecchia alla più recente. cerca: testo (senza maiuscole/minuscole) che la riga
   * deve contenere; da/a: intervallo di tempo; ultime: quante righe tenere alla fine.
   */
  leggi(o: { cerca?: string; da?: Date; a?: Date; ultime?: number } = {}): RigaRegistro[] {
    const testo = [`${this.file}.1`, this.file]
      .filter((f) => existsSync(f))
      .map((f) => {
        try {
          return readFileSync(f, 'utf8')
        } catch {
          return ''
        }
      })
      .join('')
    const righe: RigaRegistro[] = []
    for (const r of testo.split('\n')) {
      if (!r) continue
      // continuazione di una riga lunga (errori su più righe)
      if (r.startsWith('    ') && righe.length) {
        righe[righe.length - 1].testo += `\n${r.slice(4)}`
        continue
      }
      const sp = r.indexOf(' ')
      righe.push({ ora: r.slice(0, sp), testo: r.slice(sp + 1) })
    }
    const cerca = o.cerca?.trim().toLowerCase()
    const da = o.da?.toISOString()
    const a = o.a?.toISOString()
    const scelte = righe.filter((r) => (!cerca || r.testo.toLowerCase().includes(cerca)) && (!da || r.ora >= da) && (!a || r.ora <= a))
    const ultime = Math.max(1, Math.min(o.ultime ?? 200, 5000))
    return scelte.slice(-ultime)
  }
}
