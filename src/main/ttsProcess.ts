/**
 * La voce sintetica degli annunci in un processo a parte (ttsWorker.ts).
 *
 * Perché: sherpa-onnx (la voce) porta con sé la sua copia di ONNX Runtime, e dal Mix DJ (#98) la regia
 * carica anche onnxruntime-node per le piccole AI dei battiti e della voce. Su Windows, nello stesso
 * processo, la seconda libreria con lo stesso nome (onnxruntime.dll) non viene caricata: si riusa la prima,
 * di un'altra versione, e la regia si chiude di colpo al primo annuncio. In un processo a parte ognuno ha la
 * sua copia; e se il motore della voce cade, cade solo lui: l'annuncio salta e la regia resta in onda.
 */
import type { EngineFactory, TtsEngine, VoiceSettings } from '../../ponte/controllo/src/sintesi.ts'

export type TtsRequest =
  | { id: number; type: 'open'; dir: string; voice: string; settings: VoiceSettings }
  | { id: number; type: 'generate'; dir: string; voice: string; settings: VoiceSettings; text: string; speed: number }

/** La richiesta senza il numero (lo mette TtsWorker). */
type Request = TtsRequest extends infer R ? (R extends TtsRequest ? Omit<R, 'id'> : never) : never

export type TtsReply = { id: number; ready?: boolean; sampleRate?: number; samples?: Float32Array; error?: string }

/** Quel che serve di un processo figlio (utilityProcess di Electron, o uno finto nelle prove). */
export interface TtsChild {
  postMessage(m: TtsRequest): void
  on(ev: 'message', fn: (m: TtsReply) => void): unknown
  on(ev: 'exit', fn: (code: number) => void): unknown
  kill(): unknown
  lastOutput?(): string
}

/** Messaggio quando il motore della voce cade. */
export function ttsCrashMessage(code: number): string {
  return `il motore della voce si è chiuso all'improvviso (codice ${code}); la regia è rimasta in onda, l'annuncio è saltato`
}

type Pending = { resolve: (m: TtsReply) => void; reject: (e: Error) => void }

/** Oltre questi tempi il processo della voce è bloccato: si chiude, al prossimo annuncio se ne apre uno nuovo. */
const READY_TIMEOUT_MS = 60_000
const REQUEST_TIMEOUT_MS = 70_000

class TtsWorker {
  private readonly waiting = new Map<number, Pending>()
  private nextId = 1
  exited: number | null = null
  readonly ready: Promise<void>

  constructor(
    private readonly child: TtsChild,
    private readonly onLog: (s: string) => void,
    private readonly timeoutMs = REQUEST_TIMEOUT_MS
  ) {
    let started = false
    this.ready = new Promise((resolve, reject) => {
      child.on('message', (m) => {
        if (m.ready) {
          started = true
          resolve()
          return
        }
        const w = this.waiting.get(m.id)
        if (!w) return
        this.waiting.delete(m.id)
        if (m.error != null) w.reject(new Error(m.error))
        else w.resolve(m)
      })
      child.on('exit', (code) => {
        this.exited = code
        const out = child.lastOutput?.().trim()
        if (!started) {
          reject(new Error(`motore della voce non partito (codice ${code})${out ? `: ${out.slice(-500)}` : ''}`))
          return
        }
        if (this.waiting.size || code !== 0) onLog(`motore della voce chiuso, codice ${code}${out ? `, ultimi messaggi:\n${out}` : ''}`)
        for (const w of this.waiting.values()) w.reject(new Error(ttsCrashMessage(code)))
        this.waiting.clear()
      })
    })
  }

  request(r: Request): Promise<TtsReply> {
    if (this.exited != null) return Promise.reject(new Error(ttsCrashMessage(this.exited)))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      // processo bloccato (codice nativo fermo): senza questo limite ogni annuncio successivo resterebbe in attesa
      // per sempre dietro a questo, fino al riavvio della regia
      const timer = setTimeout(() => {
        if (!this.waiting.delete(id)) return
        reject(new Error('il motore della voce non risponde'))
        this.onLog(`motore della voce bloccato (nessuna risposta in ${Math.round(this.timeoutMs / 1000)} s): si riavvia`)
        this.kill()
      }, this.timeoutMs)
      this.waiting.set(id, {
        resolve: (m) => {
          clearTimeout(timer)
          resolve(m)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      this.child.postMessage({ ...r, id } as TtsRequest)
    })
  }

  kill(): void {
    if (this.exited != null) return
    this.child.kill()
    // da qui non si usa più, anche se l'uscita vera arriva dopo: il prossimo annuncio apre un processo nuovo
    this.exited = -1
    for (const w of this.waiting.values()) w.reject(new Error('il motore della voce non risponde'))
    this.waiting.clear()
  }
}

/**
 * Motore della voce in un processo separato. Il processo parte al primo annuncio e resta aperto (la voce
 * pronta rende veloci gli annunci successivi); se cade, al prossimo annuncio se ne apre uno nuovo.
 * Un motore aperto in un processo caduto non funziona più: Synth se ne accorge dall'errore e ne apre un altro.
 */
export function processTtsEngine(o: {
  spawn: () => TtsChild
  log?: (s: string) => void
  readyTimeoutMs?: number
  requestTimeoutMs?: number
}): EngineFactory & { stop(): void } {
  const log = o.log ?? (() => {})
  let current: TtsWorker | null = null
  let starting: Promise<TtsWorker> | null = null
  const worker = (): Promise<TtsWorker> => {
    if (current && current.exited == null) return Promise.resolve(current)
    starting ??= (async () => {
      const w = new TtsWorker(o.spawn(), log, o.requestTimeoutMs)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        // un processo che non dice mai "pronto" non deve bloccare per sempre tutti gli annunci
        const limit = o.readyTimeoutMs ?? READY_TIMEOUT_MS
        await Promise.race([
          w.ready,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`motore della voce non partito (nessuna risposta in ${Math.round(limit / 1000)} s)`)), limit)
          })
        ])
      } catch (e) {
        w.kill()
        throw e
      } finally {
        clearTimeout(timer)
      }
      current = w
      return w
    })().finally(() => (starting = null))
    return starting
  }
  const factory = async (dir: string, voice: string, settings: VoiceSettings): Promise<TtsEngine> => {
    const w = await worker()
    const r = await w.request({ type: 'open', dir, voice, settings })
    return {
      sampleRate: r.sampleRate!,
      // la voce si richiama ogni volta: se il processo l'aveva chiusa per far posto a un'altra la riapre
      generate: async (text, speed) => (await w.request({ type: 'generate', dir, voice, settings, text, speed })).samples!
    }
  }
  return Object.assign(factory, {
    stop() {
      current?.kill()
      current = null
    }
  })
}
