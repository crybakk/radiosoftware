/**
 * Affinamento notturno dell'AI della voce sulla libreria della radio (scelta di cristian, 9/12/2026):
 * - solo di notte, dalle 2 alle 6 (ora del PC), anche con la regia in onda;
 * - in un processo a parte a priorità bassa, con 2 processori (voceNotte.ts);
 * - la prima notte scarica una volta sola Demucs (circa 170 MB, controllato con l'impronta SHA-256);
 * - prende 30 secondi da PIECES brani di tutti i generi, poi addestra la piccola testa di correzione;
 * - la testa si tiene solo se sbaglia meno del modello di base; poi la regia rifà la voce dei brani in sottofondo
 *   e si ferma da sola. Niente esce dal PC.
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { constants, setPriority } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { RadioDb } from '../core/db'
import type { NightJob, NightReply, NightRequest } from './voceNotte'
import { CLIP_SECONDS } from '../core/voceTesta'

/** Pezzi da raccogliere prima di addestrare. */
export const PIECES = 2000
/** Ore della notte in cui lavora: dalle START_HOUR alle END_HOUR. */
export const START_HOUR = 2
export const END_HOUR = 6

export interface VoiceTuningState {
  /** Pezzi raccolti. */
  pieces: number
  /** Finito: testa adottata o tenuto il modello di base. */
  finished: boolean
  adopted?: boolean
  base?: { accuracy: number; f1: number }
  tuned?: { accuracy: number; f1: number }
  /** Ultimo problema (in parole semplici). */
  problem?: string
}

export interface NightChild {
  pid?: number
  postMessage(m: NightRequest): void
  on(ev: 'message', fn: (m: NightReply) => void): void
  on(ev: 'exit', fn: (code: number) => void): void
  kill(): boolean
}

export interface VoiceTuningOptions {
  db: RadioDb
  /** Cartella di lavoro (pezzi, stato, testa). */
  dir: string
  /** Cartella dei modelli della regia (voce.onnx, demucs-voce.json). */
  modelsDir: string
  ffmpeg: string | null
  spawn: () => NightChild
  /** La testa è stata adottata: la regia ricarica l'analisi e rifà la voce dei brani. */
  onHead: () => void
  onChange: (text: string) => void
  log: (riga: string) => void
  now?: () => Date
  fetch?: typeof fetch
}

/** Testo per la Libreria (cose avanzate). */
export function describeVoiceTuning(s: VoiceTuningState): string {
  const pct = (n: number): string => `${Math.round(n * 100)}%`
  if (s.finished && s.adopted && s.base && s.tuned)
    return `Affinamento dell'AI della voce sui tuoi brani: fatto (momenti giusti ${pct(s.base.accuracy)} → ${pct(s.tuned.accuracy)})`
  if (s.finished) return "Affinamento dell'AI della voce sui tuoi brani: fatto, il modello di base andava già bene così"
  return `Affinamento dell'AI della voce sui tuoi brani: ${s.pieces} di ${PIECES} pezzi (lavora di notte, dalle ${START_HOUR} alle ${END_HOUR})${s.problem ? ` — ${s.problem}` : ''}`
}

export class VoiceTuning {
  private state: VoiceTuningState
  private child: NightChild | null = null
  private busy = false
  private timer: NodeJS.Timeout | null = null
  private readonly o: VoiceTuningOptions

  constructor(o: VoiceTuningOptions) {
    this.o = o
    mkdirSync(o.dir, { recursive: true })
    this.state = this.load()
    // il problema dell'ultima notte si riprova la notte dopo: dopo un riavvio (per esempio un aggiornamento che lo ha
    // risolto) non resta scritto in Libreria per tutto il giorno
    this.state.problem = undefined
    this.state.pieces = this.countPieces()
  }

  get headPath(): string {
    return join(this.o.dir, 'voce-testa.json')
  }

  status(): VoiceTuningState {
    return { ...this.state }
  }

  text(): string {
    return describeVoiceTuning(this.state)
  }

  start(): void {
    this.timer ??= setInterval(() => void this.tick(), 60_000)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.killChild()
  }

  inWindow(d = (this.o.now ?? (() => new Date()))()): boolean {
    const h = d.getHours()
    return h >= START_HOUR && h < END_HOUR
  }

  /** Controllo di ogni minuto: parte all'inizio della finestra, si ferma alla fine. */
  async tick(): Promise<void> {
    if (this.state.finished) return
    if (!this.inWindow()) {
      this.killChild()
      return
    }
    if (this.busy || !this.o.ffmpeg) return
    this.busy = true
    try {
      const demucs = await this.ensureDemucs()
      if (!demucs || !this.inWindow()) return
      if (this.state.pieces >= PIECES) await this.train()
      else await this.collect(demucs)
    } catch (e) {
      this.problem(e instanceof Error ? e.message : String(e))
    } finally {
      this.busy = false
    }
  }

  // ------------------------------------------------------------ Demucs

  private async ensureDemucs(): Promise<string | null> {
    const info = JSON.parse(readFileSync(join(this.o.modelsDir, 'demucs-voce.json'), 'utf8')) as { url: string; sha256: string; bytes: number }
    const file = join(this.o.dir, 'demucs-voce.onnx')
    if (existsSync(file) && statSync(file).size === info.bytes) return file
    this.o.log("affinamento della voce: scarico Demucs (una volta sola)")
    const r = await (this.o.fetch ?? fetch)(info.url, { signal: AbortSignal.timeout(3 * 3600_000) })
    if (!r.ok || !r.body) throw new Error(`Demucs non scaricato (risposta ${r.status}), riprovo la notte dopo`)
    const part = `${file}.part`
    const hash = createHash('sha256')
    const src = Readable.fromWeb(r.body as import('node:stream/web').ReadableStream)
    src.on('data', (d: Buffer) => hash.update(d))
    await pipeline(src, createWriteStream(part))
    if (hash.digest('hex') !== info.sha256) {
      rmSync(part, { force: true })
      throw new Error('Demucs scaricato male, riprovo la notte dopo')
    }
    renameSync(part, file)
    return file
  }

  // ------------------------------------------------------------ raccolta

  /** Brani scelti: tutti i generi in parti uguali, un pezzo per brano, mai lo stesso brano due volte. */
  pickJobs(max: number): NightJob[] {
    const done = this.doneIds()
    const byGenre = new Map<string, NightJob[]>()
    for (const t of this.o.db.voiceTuningCandidates()) {
      if (done.has(t.id)) continue
      const end = t.cueOut > t.cueIn ? t.cueOut : t.duration
      const from = t.cueIn + 15
      const to = end - 15 - CLIP_SECONDS
      if (to <= from) continue
      // un punto a caso in mezzo al brano (intro e finale contano meno)
      const start = Math.round((from + ((t.id * 2654435761) % 1000) / 1000 * (to - from)) * 10) / 10
      const g = t.genre.trim().toLowerCase() || '?'
      if (!byGenre.has(g)) byGenre.set(g, [])
      byGenre.get(g)!.push({ id: t.id, path: t.path, start, artist: t.artist })
    }
    const lists = [...byGenre.values()]
    const out: NightJob[] = []
    for (let k = 0; out.length < max && lists.some((l) => k < l.length); k++) {
      for (const l of lists) if (k < l.length && out.length < max) out.push(l[k])
    }
    return out
  }

  private collect(demucs: string): Promise<void> {
    const jobs = this.pickJobs(Math.min(1500, PIECES - this.state.pieces + 50))
    if (!jobs.length) {
      // libreria piccola: si addestra con quello che c'è
      this.state.pieces = Math.max(this.state.pieces, PIECES)
      this.save()
      return Promise.resolve()
    }
    return this.run({ type: 'clips', jobs, dir: this.o.dir, ffmpeg: this.o.ffmpeg!, demucsPath: demucs, voicePath: join(this.o.modelsDir, 'voce.onnx') }, (m, done) => {
      if (m.type === 'clip') {
        if (m.ok) {
          this.state.pieces = this.countPieces()
          this.state.problem = undefined
          this.save()
          if (this.state.pieces >= PIECES) done()
        } else this.o.log(`affinamento della voce: brano ${m.id} saltato (${m.error})`)
      } else if (m.type === 'clipsDone') done()
    })
  }

  // ------------------------------------------------------------ addestramento

  private train(): Promise<void> {
    return this.run({ type: 'train', dir: this.o.dir, headPath: this.headPath }, (m, done) => {
      if (m.type !== 'trained') return
      this.state = { pieces: m.clips, finished: true, adopted: m.adopted, base: m.base, tuned: m.tuned }
      this.save()
      this.o.log(
        `affinamento della voce: ${m.adopted ? 'adottato' : 'non migliora, resta il modello di base'} (F1 ${m.base.f1} → ${m.tuned.f1}, momenti giusti ${m.base.accuracy} → ${m.tuned.accuracy}, ${m.clips} pezzi)`
      )
      // i pezzi non servono più
      for (const f of readdirSync(this.o.dir)) if (f.startsWith('pezzo-') || f === 'pezzi.jsonl' || f.startsWith('demucs-voce')) rmSync(join(this.o.dir, f), { force: true })
      if (m.adopted) this.o.onHead()
      done()
    })
  }

  // ------------------------------------------------------------ processo

  private run(req: NightRequest, onMessage: (m: NightReply, done: () => void) => void): Promise<void> {
    return new Promise((resolve) => {
      const child = this.o.spawn()
      this.child = child
      try {
        if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // priorità non cambiata: si va avanti lo stesso (2 processori soli)
      }
      let finished = false
      const done = (): void => {
        if (finished) return
        finished = true
        this.killChild()
        resolve()
      }
      child.on('message', (m) => {
        if (m.type === 'error') {
          this.problem(m.error)
          done()
        } else onMessage(m, done)
      })
      child.on('exit', (code) => {
        if (this.child === child) this.child = null
        if (!finished && code !== 0 && this.inWindow()) this.problem(`il lavoro si è fermato (codice ${code}), riprende la notte dopo`)
        finished = true
        resolve()
      })
      child.postMessage(req)
    })
  }

  private killChild(): void {
    const c = this.child
    this.child = null
    c?.kill()
  }

  // ------------------------------------------------------------ stato

  private problem(text: string): void {
    this.state.problem = text
    this.save()
    this.o.log(`affinamento della voce: ${text}`)
  }

  private doneIds(): Set<number> {
    const s = new Set<number>()
    for (const f of readdirSync(this.o.dir)) {
      const m = /^pezzo-(\d+)\.bin$/.exec(f)
      if (m) s.add(Number(m[1]))
    }
    return s
  }

  private countPieces(): number {
    return this.state?.finished ? this.state.pieces : this.doneIds().size
  }

  private load(): VoiceTuningState {
    try {
      return JSON.parse(readFileSync(join(this.o.dir, 'stato.json'), 'utf8')) as VoiceTuningState
    } catch {
      return { pieces: 0, finished: false }
    }
  }

  private save(): void {
    writeFileSync(join(this.o.dir, 'stato.json'), JSON.stringify(this.state))
    this.o.onChange(this.text())
  }
}
