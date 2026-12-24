/**
 * Server standalone a cui si aggiunge una regia in un secondo momento (richiesta di cristian, 24/12/2026), e ritorno.
 *
 * Il pacchetto resta quello dello standalone: cambia solo chi fa suonare la musica. Con la regia il motore del server si
 * spegne (lo fa lo script di root, che legge richieste/modalita) e il server lavora come quello di sempre. Prima si mette
 * da parte una copia dei dati del motore: la regia, appena collegata, propone di prenderli (src/main/importaDati.ts) e
 * scarica dal server la musica che non ha. I dati del motore restano nel suo volume: tornando indietro riparte da lì.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { AUDIO_EXT } from './libreria.ts'

export type Modalita = 'standalone' | 'regia'

export interface ModalitaDeps {
  dataDir: string
  cartellaRichieste: string
  /** Fa fare al motore un backup adesso e dà il percorso del file. */
  backupMotore: () => Promise<string>
  /** Chiede allo script di root di riavviare le parti cambiate. */
  applica: () => void
  cartellaMusica: string
  /** Cartelle con jingle e spot, montate solo quando c'è la regia. */
  altre: string[]
}

export class CambioModalita {
  /** Copia dei dati del motore, per la regia. */
  readonly dati: string
  private readonly segno: string
  /** Brani a cui la regia ha cambiato percorso (una riga JSON [da, a] ciascuno). */
  private readonly spostati: string
  private inCorso = false
  private readonly d: ModalitaDeps

  constructor(d: ModalitaDeps) {
    this.d = d
    this.dati = join(d.dataDir, 'dati-standalone.db')
    this.segno = join(d.dataDir, 'dati-standalone.json')
    this.spostati = join(d.dataDir, 'spostati-standalone.jsonl')
  }

  async passa(a: Modalita): Promise<void> {
    if (this.inCorso) throw new Error('Il cambio è già in corso: aspetta che finisca.')
    this.inCorso = true
    try {
      if (a === 'regia') {
        const file = await this.d.backupMotore()
        await copyFile(file, `${this.dati}.part`)
        await rename(`${this.dati}.part`, this.dati)
        writeFileSync(this.segno, JSON.stringify({ quando: new Date().toISOString() }))
      } else {
        await this.presi()
        await this.rimettiAPosto()
      }
      writeFileSync(join(this.d.cartellaRichieste, 'modalita'), `${a}\n`)
      this.d.applica()
    } finally {
      this.inCorso = false
    }
  }

  /** Da quando ci sono dati che la regia non ha ancora preso (null = nessuno). */
  quando(): string | null {
    if (!existsSync(this.dati)) return null
    try {
      return String((JSON.parse(readFileSync(this.segno, 'utf8')) as { quando: string }).quando)
    } catch {
      return null
    }
  }

  /** La regia li ha presi: la copia (dentro ci sono anche le chiavi dei servizi) non serve più. */
  async presi(): Promise<void> {
    await Promise.all([rm(this.dati, { force: true }), rm(this.segno, { force: true })])
  }

  /** La regia ha dato a un brano il percorso che ha sul PC. */
  async segnaSpostato(da: string, a: string): Promise<void> {
    await appendFile(this.spostati, `${JSON.stringify([da, a])}\n`)
  }

  /**
   * Prima di riaccendere il motore i brani tornano dov'erano: così ritrova playlist, correzioni ed eventi sulle cartelle.
   * Quelli tolti nel frattempo, o con il posto già occupato, restano come sono.
   */
  private async rimettiAPosto(): Promise<void> {
    const righe = (await readFile(this.spostati, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    for (const r of righe.reverse()) {
      try {
        const [da, a] = (JSON.parse(r) as [string, string]).map((x) => join(this.d.cartellaMusica, x))
        if (existsSync(da)) continue
        await mkdir(dirname(da), { recursive: true })
        await rename(a, da)
      } catch {
        // il brano non c'è più: niente da rimettere
      }
    }
    await rm(this.spostati, { force: true })
  }

  /** Jingle e spot dello standalone (la musica è nella libreria del server). */
  async altriFile(): Promise<{ id: string; size: number }[]> {
    const out: { id: string; size: number }[] = []
    const giro = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.')) continue
        const p = join(dir, e.name)
        if (e.isDirectory()) await giro(p)
        else if (e.isFile() && AUDIO_EXT.has(extname(e.name).toLowerCase())) out.push({ id: p, size: (await stat(p)).size })
      }
    }
    for (const c of this.d.altre) await giro(c)
    return out
  }
}
