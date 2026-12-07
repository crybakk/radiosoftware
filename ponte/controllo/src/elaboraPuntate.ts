/**
 * Puntate arrivate da fuori (importate da AzuraCast o caricate dal pannello): passano in Stereo Tool come le
 * registrazioni della regia, così suonano come il resto della radio.
 *
 * - Lavora da solo, una puntata alla volta e con la priorità più bassa (la stessa coda di stereotoolFile.ts):
 *   la diretta ha sempre la precedenza.
 * - Intanto la puntata resta ascoltabile com'era; alla fine il file nuovo prende il suo posto in un colpo solo.
 * - Il file di prima si tiene in programmi/originali/ (si cancella con la puntata).
 * - Senza Stereo Tool sul server aspetta e riprova più tardi; se una puntata non riesce 3 volte si lascia com'è.
 */
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs'
import type { Programs } from './programmi.ts'
import { mp3Seconds } from './puntate.ts'

export interface ElaboraPuntateDeps {
  programs: Programs
  /** Taglia `input` tra from e to (secondi), lo passa in Stereo Tool e scrive `output` (MP3). */
  elabora: (input: string, output: string, from: number, to: number) => Promise<void>
  /** Perché Stereo Tool ora non si può usare (null se si può). */
  mancante: () => string | null
  avvisa?: (text: string) => void
  /** Spazio su disco esaurito (messaggio) o null. */
  noSpace?: () => string | null
  seconds?: (file: string) => Promise<number>
  log?: (s: string) => void
}

export class ElaboraPuntate {
  private running = false
  private timer: NodeJS.Timeout | null = null
  /** Ultimo motivo per cui si aspetta (per non ripetere lo stesso messaggio a ogni giro). */
  private waiting: string | null = null

  private readonly d: ElaboraPuntateDeps

  constructor(d: ElaboraPuntateDeps) {
    this.d = d
  }

  /** Primo giro dopo `delayMs`, poi ogni `everyMs`. */
  avvio(delayMs = 2 * 60_000, everyMs = 10 * 60_000): void {
    setTimeout(() => void this.giro(), delayMs).unref?.()
    this.timer = setInterval(() => void this.giro(), everyMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Elabora tutte le puntate in coda; si ferma al primo errore (riprova al giro dopo). Torna quante ne ha fatte. */
  async giro(): Promise<number> {
    if (this.running) return 0
    this.running = true
    let done = 0
    try {
      for (const e of this.d.programs.toProcess()) {
        const why = this.d.mancante() ?? this.d.noSpace?.() ?? null
        if (why) {
          if (why !== this.waiting) this.d.log?.(`[puntate] ${this.d.programs.toProcess().length} puntate aspettano Stereo Tool: ${why}`)
          this.waiting = why
          break
        }
        this.waiting = null
        const file = this.d.programs.episodeFile(e.id)
        if (!existsSync(file)) {
          this.d.programs.processed(e.id, { error: 'file mancante' })
          continue
        }
        const tmp = `${file}.st.tmp`
        try {
          await this.d.elabora(file, tmp, 0, e.length > 0 ? e.length + 5 : 24 * 3600)
          if (!this.d.programs.episode(e.id)) throw new Error('puntata eliminata durante l\'elaborazione')
          const length = await (this.d.seconds ?? mp3Seconds)(tmp).catch(() => 0)
          if (e.length > 0 && length > 0 && length < e.length * 0.9) throw new Error(`il file elaborato è più corto (${Math.round(length)} s invece di ${e.length} s)`)
          const orig = this.d.programs.originalFile(e.id)
          if (!existsSync(orig)) copyFileSync(file, orig)
          renameSync(tmp, file)
          this.d.programs.processed(e.id, { length })
          done++
          this.d.log?.(`[puntate] passata in Stereo Tool: ${e.title}`)
        } catch (err) {
          rmSync(tmp, { force: true })
          const msg = err instanceof Error ? err.message : String(err)
          const after = this.d.programs.processed(e.id, { error: msg })
          this.d.log?.(`[puntate] Stereo Tool non riuscito su ${e.title}: ${msg}`)
          if (after && !after.daElaborare) this.d.avvisa?.(`⚠️ La puntata "${e.title}" non è passata in Stereo Tool (${msg}): resta ascoltabile com'era.`)
          break
        }
      }
    } finally {
      this.running = false
    }
    if (done && !this.d.programs.toProcess().length) {
      this.d.avvisa?.(done === 1 ? `✅ Puntata passata in Stereo Tool: ora suona come il resto della radio.` : `✅ ${done} puntate passate in Stereo Tool: ora suonano come il resto della radio.`)
    }
    return done
  }

  /** Stato in parole semplici per il pannello (null se non c'è niente da fare). */
  stato(): string | null {
    const n = this.d.programs.toProcess().length
    if (!n) return null
    if (this.waiting) return `${n} ${n === 1 ? 'puntata aspetta' : 'puntate aspettano'} Stereo Tool: ${this.waiting}`
    return `${n} ${n === 1 ? 'puntata arrivata' : 'puntate arrivate'} da fuori ${n === 1 ? 'passa' : 'passano'} in Stereo Tool, una alla volta (restano ascoltabili intanto)`
  }
}
