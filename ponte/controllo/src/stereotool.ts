/**
 * Predisposizione per Stereo Tool (Thimeo), scelte di cristian (17/11/2026): quinta scelta "stereotool" del
 * processore audio. La libreria per Linux la scarica riavvia.sh nella cartella ./stereotool del server; il
 * preset (.sts) si regola sul PC con Stereo Tool e si carica dal pannello. La chiave di licenza è facoltativa.
 * Se Stereo Tool non parte, Liquidsoap usa il processore "medio" e arriva un allarme.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const LIBRERIA = 'libStereoTool.so'
export const PRESET = 'preset.sts'
const INFO = 'preset.json'
/** Tutti i preset caricati dal pannello, per sceglierne uno senza ricaricarlo (scelta di cristian 16/12/2026). */
export const SALVATI = 'preset-salvati'
export const MAX_PRESET_BYTES = 2 * 1024 * 1024
/**
 * Preset salvati dalla pagina di Stereo Tool aperta dal pannello ("Save current settings as preset..."): la libreria
 * li scrive qui (Liquidsoap ha questa cartella come ~/.libStereoTool.so.presets). Il controllo li prende da solo.
 */
export const DA_STEREOTOOL = 'da-stereotool'
const IMPORTATI = 'da-stereotool.json'

export interface StatoStereoTool {
  /** la cartella è collegata al controllo (server installato con questa versione) */
  disponibile: boolean
  libreria: boolean
  preset: { nome: string; byte: number; quando: string } | null
  /** Preset caricati in passato, dal più recente; `attivo` è quello in uso adesso. */
  salvati: { nome: string; byte: number; quando: string; attivo: boolean }[]
}

export class StereoTool {
  private readonly dir: string
  private readonly now: () => number

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir
    this.now = now
  }

  stato(): StatoStereoTool {
    const disponibile = existsSync(this.dir)
    let preset: StatoStereoTool['preset'] = null
    const f = join(this.dir, PRESET)
    if (existsSync(f)) {
      let info: { nome?: string; quando?: string } = {}
      try {
        info = JSON.parse(readFileSync(join(this.dir, INFO), 'utf8'))
      } catch {
        // preset messo a mano sul server
      }
      const st = statSync(f)
      preset = { nome: info.nome || PRESET, byte: st.size, quando: info.quando || st.mtime.toISOString() }
    }
    return { disponibile, libreria: existsSync(join(this.dir, LIBRERIA)), preset, salvati: this.salvati(preset?.nome ?? null) }
  }

  private salvati(attivo: string | null): StatoStereoTool['salvati'] {
    const dir = join(this.dir, SALVATI)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => /\.sts$/i.test(f))
      .map((nome) => {
        const st = statSync(join(dir, nome))
        return { nome, byte: st.size, quando: st.mtime.toISOString(), attivo: nome === attivo }
      })
      .sort((a, b) => b.quando.localeCompare(a.quando) || a.nome.localeCompare(b.nome))
  }

  /**
   * Il preset in uso prima che esistesse l'elenco (o messo a mano) entra nell'elenco, così non si perde quando se ne
   * sceglie un altro. Si chiama all'avvio e prima di ogni cambio.
   */
  async conservaAttivo(): Promise<void> {
    const f = join(this.dir, PRESET)
    if (!existsSync(f)) return
    const nome = nomePulito(this.stato().preset?.nome ?? PRESET)
    const dest = join(this.dir, SALVATI, nome)
    if (existsSync(dest)) return
    await mkdir(join(this.dir, SALVATI), { recursive: true })
    await copyFile(f, dest)
  }

  /** Salva il preset caricato dal pannello; restituisce l'ora del caricamento. */
  async salvaPreset(nome: string, dati: Buffer): Promise<string> {
    if (!existsSync(this.dir)) throw new Error('cartella di Stereo Tool non collegata: aggiorna il server')
    controllaPreset(nome, dati)
    await this.conservaAttivo()
    // nell'elenco con il suo nome: uno con lo stesso nome viene sostituito
    await mkdir(join(this.dir, SALVATI), { recursive: true })
    await writeFile(join(this.dir, SALVATI, nomePulito(nome)), dati, { mode: 0o644 })
    return this.attiva(nomePulito(nome), dati)
  }

  /** Mette in uso un preset dell'elenco; restituisce l'ora del cambio. */
  async usaPreset(nome: string): Promise<string> {
    const f = this.fileSalvato(nome)
    await this.conservaAttivo()
    return this.attiva(nome, await readFile(f))
  }

  /** Toglie un preset dall'elenco (non quello in uso). */
  async eliminaPreset(nome: string): Promise<void> {
    const f = this.fileSalvato(nome)
    if (this.stato().preset?.nome === nome) throw new Error('è il preset in uso: prima scegline un altro')
    await unlink(f)
  }

  /**
   * Preset salvati nella pagina di Stereo Tool: entrano nell'elenco e il più recente diventa quello in uso, così le
   * regolazioni fatte nella pagina restano anche dopo un riavvio dell'audio. L'audio NON riparte: quelle regolazioni
   * sono già in onda. Restituisce il nome del preset messo in uso (null se non c'era niente di nuovo).
   */
  async importaDaStereoTool(): Promise<string | null> {
    const src = join(this.dir, DA_STEREOTOOL)
    if (!existsSync(src)) return null
    let visti: string[] = []
    try {
      visti = JSON.parse(readFileSync(join(this.dir, IMPORTATI), 'utf8'))
    } catch {
      // primo giro
    }
    const nuovi = readdirSync(src)
      .filter((f) => /\.sts$/i.test(f) && !visti.includes(f))
      .map((f) => ({ f, t: statSync(join(src, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t)
    if (!nuovi.length) return null
    let ultimo: { nome: string; dati: Buffer } | null = null
    for (const { f } of nuovi) {
      visti.push(f)
      let dati: Buffer
      try {
        dati = await readFile(join(src, f))
        controllaPreset(f, dati)
      } catch (e) {
        console.log(`[stereotool] preset salvato nella pagina di Stereo Tool non usabile (${f}): ${(e as Error).message}`)
        continue
      }
      const nome = nomeDaStereoTool(f)
      await mkdir(join(this.dir, SALVATI), { recursive: true })
      await writeFile(join(this.dir, SALVATI, nome), dati, { mode: 0o644 })
      ultimo = { nome, dati }
    }
    await writeFile(join(this.dir, IMPORTATI), JSON.stringify(visti), { mode: 0o644 })
    if (!ultimo) return null
    await this.conservaAttivo()
    await this.attiva(ultimo.nome, ultimo.dati)
    return ultimo.nome
  }

  private fileSalvato(nome: string): string {
    if (!existsSync(this.dir)) throw new Error('cartella di Stereo Tool non collegata: aggiorna il server')
    // solo nomi dell'elenco: niente percorsi
    if (!nome || nome !== nomePulito(nome) || !/\.sts$/i.test(nome)) throw new Error('preset non trovato')
    const f = join(this.dir, SALVATI, nome)
    if (!existsSync(f)) throw new Error('preset non trovato')
    return f
  }

  private async attiva(nome: string, dati: Buffer): Promise<string> {
    const quando = new Date(this.now()).toISOString()
    // prima un file temporaneo, poi lo scambio: Liquidsoap non legge mai un preset a metà
    const tmp = join(this.dir, `${PRESET}.nuovo`)
    await writeFile(tmp, dati, { mode: 0o644 })
    await rename(tmp, join(this.dir, PRESET))
    await writeFile(join(this.dir, INFO), JSON.stringify({ nome, quando }), { mode: 0o644 })
    return quando
  }
}

/** "Autore_-_Nome_-_2026-12-18_17-38-40.sts" (nome dato da Stereo Tool) → "Autore - Nome - 2026-12-18 17-38-40.sts" */
export function nomeDaStereoTool(file: string): string {
  return nomePulito(file.replace(/\.sts$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim() + '.sts')
}

/** Nome del file nell'elenco: al massimo 100 caratteri, ma sempre con ".sts" in fondo (se no non comparirebbe più). */
const nomePulito = (nome: string): string => {
  const pulito = nome.replace(/[^\p{L}\p{N} ._()-]/gu, '')
  const est = /\.sts$/i.exec(pulito)?.[0] ?? ''
  return pulito.slice(0, pulito.length - est.length).slice(0, 100 - est.length) + est || PRESET
}

export function controllaPreset(nome: string, dati: Buffer): void {
  if (!/\.sts$/i.test(nome)) throw new Error('il preset di Stereo Tool è un file .sts')
  if (!dati.length) throw new Error('il file è vuoto')
  if (dati.length > MAX_PRESET_BYTES) throw new Error('file troppo grande per un preset (massimo 2 MB)')
  // un preset è testo: un file binario (programma, immagine, zip) è stato scelto per sbaglio
  if (dati.subarray(0, 4096).includes(0)) throw new Error('questo file non sembra un preset di Stereo Tool')
}
