import { spawn } from 'node:child_process'
import { bassaPriorita } from '../core/priorita'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { DjAnalysis } from '../core/djAnalysis'
import type { DjJob, DjWorkerData } from './djWorker'

/** Frequenza di campionamento usata da Essentia per ritmo e tonalità. */
export const DJ_SAMPLE_RATE = 44100
/** Il thread di analisi si riavvia ogni tanti brani: libera la memoria di WebAssembly. */
const RESTART_EVERY = 100

/** Decodifica un file in mono float a 44,1 kHz con ffmpeg. */
export function decodeMono(ffmpegPath: string, file: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      ffmpegPath,
      ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', file, '-vn', '-ac', '1', '-ar', String(DJ_SAMPLE_RATE), '-f', 'f32le', '-'],
      { windowsHide: true, signal, killSignal: 'SIGKILL' }
    )
    bassaPriorita(proc.pid)
    const chunks: Buffer[] = []
    let err = ''
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs)
    proc.stdout.on('data', (c: Buffer) => chunks.push(c))
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (d: string) => (err = (err + d).slice(-500)))
    proc.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return reject(new Error(`ffmpeg ha restituito ${code}: ${err}`))
      const all = Buffer.concat(chunks)
      const out = new Float32Array(Math.floor(all.length / 4))
      new Uint8Array(out.buffer).set(all.subarray(0, out.length * 4))
      resolve(out)
    })
  })
}

/** Il thread di analisi non parte o cade: non è colpa del brano. */
export class DjWorkerError extends Error {}

/** Dove gira l'analisi: un worker_thread (prove) o un processo a parte (regia installata). */
export interface DjCanale {
  postMessage(m: unknown, transfer?: ArrayBuffer[]): void
  on(ev: 'message', cb: (m: never) => void): unknown
  on(ev: 'error', cb: (e: Error) => void): unknown
  off(ev: 'message', cb: (m: never) => void): unknown
  off(ev: 'error', cb: (e: Error) => void): unknown
  terminate(): unknown
}

/** Avvia il canale di analisi con questi dati (modelli). */
export type DjAvvio = (data: DjWorkerData) => DjCanale

/** Un thread di Essentia che analizza un brano alla volta. */
export class DjAnalyzer {
  private worker: DjCanale | null = null
  private jobs = 0
  private nextId = 1

  private warned = new Set<string>()
  /** Cadute di fila del processo di analisi. */
  private cadute = 0

  constructor(
    private workerUrl: URL,
    private modelPath = '',
    private onWarning: (text: string) => void = () => {},
    /** Testa dell'AI della voce affinata sulla libreria (voceTesta.ts), se c'è. */
    private voiceHeadPath = '',
    /** Come avviare il canale di analisi (assente = worker_thread). */
    private avvio?: DjAvvio
  ) {}

  /** Al prossimo brano il thread riparte e rilegge i modelli (dopo l'affinamento della voce). */
  reload(): void {
    this.jobs = Number.MAX_SAFE_INTEGER
  }

  async analyze(signal: Float32Array, cueIn: number, cueOut: number, timeoutMs = 120_000): Promise<DjAnalysis> {
    if (!this.worker || this.jobs >= RESTART_EVERY) this.restart()
    this.jobs++
    const worker = this.worker!
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup()
        this.close()
        reject(new Error('analisi troppo lunga'))
      }, timeoutMs)
      const onMessage = (m: { id: number; result?: DjAnalysis; error?: string }): void => {
        if (m.id !== id) return
        this.cadute = 0
        cleanup()
        if (m.result) resolve(m.result)
        else reject(new Error(m.error ?? 'analisi non riuscita'))
      }
      const onError = (e: Error): void => {
        cleanup()
        this.worker = null
        // il processo a parte non parte o cade sempre: si torna al thread di prima (analisi senza AI dopo il primo giro,
        // ma il Mix DJ non si ferma)
        if (this.avvio && ++this.cadute >= 2) {
          this.avvio = undefined
          this.onWarning(`il processo di analisi non funziona (${e.message}): si usa il thread interno`)
        }
        reject(new DjWorkerError(e.message))
      }
      const cleanup = (): void => {
        clearTimeout(timer)
        worker.off('message', onMessage)
        worker.off('error', onError)
      }
      worker.on('message', onMessage)
      worker.on('error', onError)
      const job: DjJob = { id, pcm: signal.buffer as ArrayBuffer, sampleRate: DJ_SAMPLE_RATE, cueIn, cueOut }
      worker.postMessage(job, [job.pcm])
    })
  }

  close(): void {
    void this.worker?.terminate()
    this.worker = null
  }

  private restart(): void {
    this.close()
    this.jobs = 0
    // il modello della voce sta nella stessa cartella di quello dei battiti
    const data: DjWorkerData = { modelPath: this.modelPath, voiceModelPath: this.modelPath ? join(dirname(this.modelPath), 'voce.onnx') : '', voiceHeadPath: this.voiceHeadPath }
    this.worker = this.avvio ? this.avvio(data) : (new Worker(this.workerUrl, { workerData: data }) as unknown as DjCanale)
    // avvisi del thread (modello dei battiti mancante o non caricabile): una volta sola per testo
    this.worker.on('message', ((m: { warning?: string }) => {
      if (!m.warning || this.warned.has(m.warning)) return
      this.warned.add(m.warning)
      this.onWarning(m.warning)
    }) as (m: never) => void)
  }
}

/**
 * Canale di analisi in un processo a parte (utilityProcess di Electron): ogni riavvio è un processo nuovo, così la
 * piccola AI (onnxruntime) riparte pulita. Gli errori del processo arrivano come 'error' (il brano resta da fare).
 */
export function canaleProcesso(fork: (data: DjWorkerData) => {
  postMessage(m: unknown): void
  on(ev: 'message', cb: (m: unknown) => void): unknown
  on(ev: 'exit', cb: (code: number) => void): unknown
  off(ev: 'message', cb: (m: unknown) => void): unknown
  kill(): boolean
}): DjAvvio {
  return (data) => {
    const child = fork(data)
    const errori = new Set<(e: Error) => void>()
    let chiuso = false
    child.on('exit', (code) => {
      if (chiuso) return
      chiuso = true
      for (const cb of errori) cb(new Error(`il processo di analisi si è chiuso (codice ${code})`))
    })
    return {
      postMessage: (m) => child.postMessage(m),
      on: ((ev: 'message' | 'error', cb: (x: never) => void) => {
        if (ev === 'error') errori.add(cb as (e: Error) => void)
        else child.on('message', cb as (m: unknown) => void)
      }) as DjCanale['on'],
      off: ((ev: 'message' | 'error', cb: (x: never) => void) => {
        if (ev === 'error') errori.delete(cb as (e: Error) => void)
        else child.off('message', cb as (m: unknown) => void)
      }) as DjCanale['off'],
      terminate: () => {
        chiuso = true
        child.kill()
      }
    }
  }
}
