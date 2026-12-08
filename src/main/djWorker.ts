/**
 * Thread separato per l'analisi "da DJ": Essentia e la piccola AI dei battiti (Beat This!) lavorano qualche
 * secondo per brano e non devono bloccare il processo principale della regia.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { analyzeDjSignal, type EssentiaLike } from '../core/djAnalysis'
import { beatThis, BT_CHUNK, BT_MELS, type BeatModel } from '../core/beatThis'

const req = createRequire(import.meta.url)
const { Essentia, EssentiaWASM } = req('essentia.js') as {
  Essentia: new (wasm: unknown) => EssentiaLike
  EssentiaWASM: unknown
}
const essentia = new Essentia(EssentiaWASM)

export interface DjWorkerData {
  /** Percorso del modello ONNX di Beat This! ('' o mancante = solo Essentia). */
  modelPath?: string
}

export interface DjJob {
  id: number
  pcm: ArrayBuffer
  sampleRate: number
  cueIn: number
  cueOut: number
}

interface OrtLike {
  InferenceSession: { create(path: string, opts: object): Promise<OrtSession> }
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown
}
interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>
}

/** Il modello si carica al primo brano; se non si può, si va avanti con Essentia e lo si dice una volta. */
let model: Promise<BeatModel | null> | null = null
function loadModel(): Promise<BeatModel | null> {
  model ??= (async () => {
    const path = (workerData as DjWorkerData | undefined)?.modelPath
    if (!path || !existsSync(path)) {
      parentPort?.postMessage({ warning: 'modello dei battiti non trovato: analisi solo con Essentia' })
      return null
    }
    try {
      const ort = req('onnxruntime-node') as OrtLike
      // due thread: l'analisi gira in sottofondo mentre la regia è in onda
      const session = await ort.InferenceSession.create(path, { intraOpNumThreads: 2, interOpNumThreads: 1, graphOptimizationLevel: 'all' })
      return async (spect: Float32Array) => {
        const r = await session.run({ spect: new ort.Tensor('float32', spect, [1, BT_CHUNK, BT_MELS]) })
        return { beat: r.beat.data, downbeat: r.downbeat.data }
      }
    } catch (err) {
      parentPort?.postMessage({ warning: `AI dei battiti non disponibile (${err instanceof Error ? err.message : String(err)}): analisi solo con Essentia` })
      return null
    }
  })()
  return model
}
parentPort?.on('message', async (job: DjJob) => {
  try {
    const signal = new Float32Array(job.pcm)
    const m = await loadModel()
    let ai: Awaited<ReturnType<typeof beatThis>> | null = null
    if (m) {
      try {
        ai = await beatThis(signal, m)
      } catch (err) {
        parentPort?.postMessage({ warning: `AI dei battiti: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    const result = analyzeDjSignal(essentia, signal, job.sampleRate, job.cueIn, job.cueOut, ai)
    parentPort?.postMessage({ id: job.id, result })
  } catch (err) {
    parentPort?.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) })
  }
})
