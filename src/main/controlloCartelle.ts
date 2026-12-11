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
  /** Brano già in libreria: grandezza e data del file (per ignorare i file solo letti, non cambiati). */
  noto?: (path: string) => { size: number; mtime: number } | null
  /** La libreria ha già brani in questa cartella (per ignorare le cartelle solo lette, non nuove). */
  cartellaNota?: (dir: string) => boolean
  /** Tempi (sostituibili nelle prove). */
  quietMs?: number
  maxWaitMs?: number
  presenceMs?: number
  fullMs?: number
  /** Pausa minima tra due riletture della stessa cartella. */
  minGapMs?: number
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
    // senza nome (il sistema ha perso il conto delle modifiche) si lascia fare al controllo ogni 10 minuti: rileggere
    // tutta la cartella della libreria a ogni segnale rallentava la regia
    if (!name) return
    const target = cartellaDaRileggere(root, name, this.o.noto, this.o.cartellaNota)
    if (!target) return
    // una cartella senza brani della libreria (solo copertine, file non audio) già riletta e non cambiata da allora:
    // Windows la segnala a ogni lettura, ma non c'è niente di nuovo
    if (resolve(join(root, name)) === resolve(target) && this.mtimeCartella(target) === this.viste.get(target)) return
    this.traccia(target, name)
    this.pending.add(target)
    // si aspetta che la copia sia finita: qualche secondo senza modifiche (ma non più di mezzo minuto)
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => this.flush(), this.o.quietMs ?? 5000)
    if (!this.maxTimer) this.maxTimer = setTimeout(() => this.flush(), this.o.maxWaitMs ?? 30_000)
  }

  private tracce: number[] = []

  /** Nel registro perché si rilegge una cartella (al massimo 20 righe all'ora): per capire chi tocca i file. */
  private traccia(target: string, name: string): void {
    const now = Date.now()
    this.tracce = this.tracce.filter((t) => now - t < 3600_000)
    if (this.tracce.length >= 20) return
    this.tracce.push(now)
    this.o.log(`cartella da rileggere: ${target} (cambiato: ${name})`)
  }

  private flush(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    if (this.maxTimer) clearTimeout(this.maxTimer)
    this.quietTimer = this.maxTimer = null
    const dirs = [...this.pending]
    this.pending.clear()
    // una cartella dentro un'altra da rileggere è già compresa
    const sotto = (a: string, b: string): boolean => a !== b && a.toLowerCase().startsWith(b.toLowerCase().replace(/[\\/]+$/, '') + sep)
    const now = Date.now()
    const gap = this.o.minGapMs ?? 60_000
    let rinvio = 0
    for (const d of dirs.filter((d) => !dirs.some((o) => sotto(d, o)))) {
      // la stessa cartella si rilegge al massimo una volta al minuto: un programma che la tocca di continuo
      // (sincronizzazione, antivirus) non deve tenere la regia sempre occupata
      const ultima = this.ultime.get(d) ?? 0
      if (now - ultima < gap) {
        this.pending.add(d)
        rinvio = Math.max(rinvio, gap - (now - ultima))
        continue
      }
      this.ultime.set(d, now)
      const m = this.mtimeCartella(d)
      if (m !== undefined) this.viste.set(d, m)
      else this.viste.delete(d)
      void this.o.scanFolder(d)
    }
    for (const [d, t] of this.ultime) if (now - t > gap) this.ultime.delete(d)
    if (rinvio && !this.stopped) this.maxTimer = setTimeout(() => this.flush(), rinvio)
  }

  private ultime = new Map<string, number>()
  /** Data di modifica delle cartelle rilette (cambia quando dentro si aggiunge, toglie o rinomina qualcosa). */
  private viste = new Map<string, number>()

  private mtimeCartella(d: string): number | undefined {
    try {
      return statSync(d).mtimeMs
    } catch {
      return undefined
    }
  }
}

/** Cartelle di servizio di Synology, Windows e dei programmi di sincronizzazione: mai brani da rileggere. */
const CARTELLE_DI_SISTEMA = new Set(['@eadir', '#recycle', '#snapshot', '$recycle.bin', 'system volume information'])

/**
 * Da un file o una cartella cambiati, la cartella da rileggere (null = da ignorare):
 * la cartella stessa se è una cartella nuova, quella che contiene il file se è un brano nuovo o cambiato o se è sparito,
 * niente per gli altri file (copertine, testi, file ".part" dei download).
 *
 * Windows segnala anche i file e le cartelle solo LETTI (ora dell'ultimo accesso): l'analisi, la messa in onda e la
 * scansione stessa leggono i brani di continuo, e la regia rileggeva la libreria ogni pochi secondi. Un brano già in
 * libreria con la stessa grandezza e data, o una cartella che ha già brani in libreria, non contano.
 */
export function cartellaDaRileggere(
  root: string,
  name: string,
  noto?: (path: string) => { size: number; mtime: number } | null,
  cartellaNota?: (dir: string) => boolean
): string | null {
  const parti = name.split(/[\\/]/).filter(Boolean)
  // cartelle nascoste e quella dei file tolti dalla libreria
  if (!parti.length || parti.some((p) => p.startsWith('.') || p.startsWith('~') || p === CARTELLA_SCARTI || CARTELLE_DI_SISTEMA.has(p.toLowerCase()))) return null
  const full = join(root, ...parti)
  let st
  try {
    st = statSync(full)
  } catch {
    // sparito (cancellato, spostato, rinominato): si rilegge dove stava, ma solo se era un brano della libreria o una
    // cartella con brani. I file di lavoro dei programmi di sincronizzazione (Synology Drive, OneDrive...), che
    // nascono e spariscono di continuo, non contano
    const ext = extname(full).toLowerCase()
    if (ext && !AUDIO_EXTENSIONS.has(ext)) return null
    if (noto && cartellaNota) return noto(full) || cartellaNota(full) ? dirname(full) : null
    return dirname(full)
  }
  if (st.isDirectory()) return cartellaNota?.(full) ? null : full
  if (!AUDIO_EXTENSIONS.has(extname(full).toLowerCase())) return null
  const prima = noto?.(full)
  if (prima && prima.size === st.size && Math.abs(prima.mtime - st.mtimeMs) < 1) return null
  return dirname(full)
}
