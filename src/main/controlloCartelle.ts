/**
 * Tiene d'occhio le cartelle della libreria, senza che nessuno debba premere "Aggiorna libreria":
 *
 * - file e cartelle copiati: la cartella cambiata si rilegge da sola pochi secondi dopo la fine della copia;
 * - chiavette USB e dischi: ogni 30 secondi si guarda se le cartelle della libreria ci sono. Una cartella che sparisce
 *   (chiavetta tolta dopo il programma) nasconde i suoi brani, quando torna riappaiono;
 * - un controllo completo ogni 10 minuti, per quello che il sistema non segnala (dischi di rete, chiavette).
 */
import { statSync, watch, type FSWatcher } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import type { LibraryFolder } from '../core/types'
import { AUDIO_EXTENSIONS, raggiungibile } from '../core/scanner'
import { CARTELLA_SCARTI } from '../core/pulizia'

export interface ControlloOpts {
  folders: () => LibraryFolder[]
  scanFolder: (dir: string) => Promise<void>
  scanAll: () => Promise<void>
  /** Una cartella della libreria si è staccata o è tornata. */
  onOffline: () => void
  log: (riga: string) => void
  /** Tempi (sostituibili nelle prove). */
  quietMs?: number
  maxWaitMs?: number
  presenceMs?: number
  fullMs?: number
  /** Primo controllo completo dopo l'avvio. */
  firstFullMs?: number
}

export class ControlloCartelle {
  private watchers = new Map<string, FSWatcher>()
  private stato = new Map<string, boolean>()
  private pending = new Set<string>()
  private quietTimer: ReturnType<typeof setTimeout> | null = null
  private maxTimer: ReturnType<typeof setTimeout> | null = null
  private intervals: ReturnType<typeof setInterval>[] = []
  private firstFull: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private checking = false

  constructor(private o: ControlloOpts) {}

  start(): void {
    void this.sync()
    this.intervals.push(setInterval(() => void this.sync(), this.o.presenceMs ?? 30_000))
    this.intervals.push(setInterval(() => void this.o.scanAll(), this.o.fullMs ?? 10 * 60_000))
    // all'avvio: quello che è cambiato mentre la regia era chiusa
    this.firstFull = setTimeout(() => void this.o.scanAll(), this.o.firstFullMs ?? 20_000)
  }

  stop(): void {
    this.stopped = true
    for (const i of this.intervals) clearInterval(i)
    if (this.firstFull) clearTimeout(this.firstFull)
    if (this.quietTimer) clearTimeout(this.quietTimer)
    if (this.maxTimer) clearTimeout(this.maxTimer)
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
  }

  /** Cartelle della libreria che adesso non si raggiungono. */
  offline(): string[] {
    return [...this.stato.entries()].filter(([, ok]) => !ok).map(([p]) => p)
  }

  /**
   * Allinea gli osservatori alle cartelle della libreria e guarda quali ci sono.
   * Una cartella che si stacca o torna si rilegge subito (brani nascosti o di nuovo disponibili).
   */
  async sync(): Promise<void> {
    if (this.checking || this.stopped) return
    this.checking = true
    try {
      const roots = this.o.folders().map((f) => resolve(f.path))
      for (const r of [...this.stato.keys()]) {
        if (roots.includes(r)) continue
        this.stato.delete(r)
        this.unwatch(r)
      }
      let cambiate = false
      for (const root of roots) {
        const ok = await raggiungibile(root)
        if (this.stopped) return
        const prima = this.stato.get(root)
        this.stato.set(root, ok)
        if (!ok) this.unwatch(root)
        else if (!this.watchers.has(root)) this.watchRoot(root)
        if (prima !== undefined && prima !== ok) {
          cambiate = true
          this.o.log(ok ? `cartella della libreria ricollegata: ${root}` : `cartella della libreria non raggiungibile (chiavetta o disco staccato?): ${root}`)
          void this.o.scanFolder(root)
        } else if (prima === undefined && !ok) {
          // già staccata all'avvio: si nascondono i suoi brani
          cambiate = true
          void this.o.scanFolder(root)
        }
      }
      if (cambiate) this.o.onOffline()
    } finally {
      this.checking = false
    }
  }

  private unwatch(root: string): void {
    this.watchers.get(root)?.close()
    this.watchers.delete(root)
  }

  private watchRoot(root: string): void {
    try {
      const w = watch(root, { recursive: true, persistent: false }, (_ev, name) => this.changed(root, name ? String(name) : null))
      // chiavetta tolta o cartella cancellata: il controllo ogni 30 secondi se ne accorge e riparte quando torna
      w.on('error', () => this.unwatch(root))
      this.watchers.set(root, w)
    } catch (err) {
      // il sistema non segnala le modifiche per questa cartella (per esempio un disco di rete): basta il controllo periodico
      this.o.log(`la regia non riesce a seguire le modifiche in ${root}: le vede al controllo ogni 10 minuti (${err instanceof Error ? err.message : String(err)})`)
    }
  }

  /** Qualcosa è cambiato sotto `root`: quale cartella rileggere. */
  changed(root: string, name: string | null): void {
    if (this.stopped) return
    const target = name ? cartellaDaRileggere(root, name) : root
    if (!target) return
    this.pending.add(target)
    // si aspetta che la copia sia finita: qualche secondo senza modifiche (ma non più di mezzo minuto)
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => this.flush(), this.o.quietMs ?? 5000)
    if (!this.maxTimer) this.maxTimer = setTimeout(() => this.flush(), this.o.maxWaitMs ?? 30_000)
  }

  private flush(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    if (this.maxTimer) clearTimeout(this.maxTimer)
    this.quietTimer = this.maxTimer = null
    const dirs = [...this.pending]
    this.pending.clear()
    // una cartella dentro un'altra da rileggere è già compresa
    const sotto = (a: string, b: string): boolean => a !== b && a.toLowerCase().startsWith(b.toLowerCase().replace(/[\\/]+$/, '') + sep)
    for (const d of dirs.filter((d) => !dirs.some((o) => sotto(d, o)))) void this.o.scanFolder(d)
  }
}

/**
 * Da un file o una cartella cambiati, la cartella da rileggere (null = da ignorare):
 * la cartella stessa se è una cartella, quella che contiene il file se è un brano o se è sparito,
 * niente per gli altri file (copertine, testi, file ".part" dei download).
 */
export function cartellaDaRileggere(root: string, name: string): string | null {
  const parti = name.split(/[\\/]/).filter(Boolean)
  // cartelle nascoste e quella dei file tolti dalla libreria
  if (!parti.length || parti.some((p) => p.startsWith('.') || p === CARTELLA_SCARTI)) return null
  const full = join(root, ...parti)
  let st
  try {
    st = statSync(full)
  } catch {
    // sparito (cancellato, spostato, rinominato): si rilegge dove stava
    return dirname(full)
  }
  if (st.isDirectory()) return full
  return AUDIO_EXTENSIONS.has(extname(full).toLowerCase()) ? dirname(full) : null
}
