/**
 * Thread separato per l'analisi "da DJ": Essentia, la piccola AI dei battiti (Beat This!) e quella della voce
 * lavorano qualche secondo per brano e non devono bloccare il processo principale della regia.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { analyzeDjSignal, type EssentiaLike } from '../core/djAnalysis'
import { beatThis, BT_CHUNK, BT_MELS, decimate2, logMelSpectrogram, type BeatModel } from '../core/beatThis'
import { predictVoice, voiceSegments, type VoiceModel } from '../core/voce'
import { applyHead, isVoiceHead, type VoiceHead } from '../core/voceTesta'

const req = createRequire(import.meta.url)
const { Essentia, EssentiaWASM } = req('essentia.js') as {
  Essentia: new (wasm: unknown) => EssentiaLike
  EssentiaWASM: unknown
}
const essentia = new Essentia(EssentiaWASM)

export interface DjWorkerData {
  /** Percorso del modello ONNX di Beat This! ('' o mancante = solo Essentia). */
  modelPath?: string
  /** Percorso del modello ONNX della voce ('' o mancante = niente voce). */
  voiceModelPath?: string
  /** Testa affinata sulla libreria (JSON, voceTesta.ts); mancante = modello di base. */
  voiceHeadPath?: string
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

/** Apre un modello ONNX; se non si può lo dice una volta e restituisce null (si va avanti senza). */
async function openSession(path: string | undefined, what: string): Promise<{ ort: OrtLike; session: OrtSession } | null> {
  if (!path || !existsSync(path)) {
    parentPort?.postMessage({ warning: `modello ${what} non trovato` })
    return null
  }
  try {
    const ort = req('onnxruntime-node') as OrtLike
    // due thread: l'analisi gira in sottofondo mentre la regia è in onda
    const session = await ort.InferenceSession.create(path, { intraOpNumThreads: 2, interOpNumThreads: 1, graphOptimizationLevel: 'all' })
    return { ort, session }
  } catch (err) {
    parentPort?.postMessage({ warning: `AI ${what} non disponibile (${err instanceof Error ? err.message : String(err)})` })
    return null
  }
}

/** I modelli si caricano al primo brano; senza quello dei battiti si va avanti con Essentia. */
let model: Promise<BeatModel | null> | null = null
function loadModel(): Promise<BeatModel | null> {
  model ??= openSession((workerData as DjWorkerData | undefined)?.modelPath, 'dei battiti').then((o) =>
    o
      ? async (spect: Float32Array) => {
          const r = await o.session.run({ spect: new o.ort.Tensor('float32', spect, [1, BT_CHUNK, BT_MELS]) })
          return { beat: r.beat.data, downbeat: r.downbeat.data }
        }
      : null
  )
  return model
}
/** Testa affinata sulla libreria, se c'è e si legge bene (altrimenti il modello di base). */
function loadHead(): VoiceHead | null {
  const path = (workerData as DjWorkerData | undefined)?.voiceHeadPath
  if (!path || !existsSync(path)) return null
  try {
    const h = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return isVoiceHead(h) ? h : null
  } catch {
    return null
  }
}

let voiceModel: Promise<VoiceModel | null> | null = null
function loadVoiceModel(): Promise<VoiceModel | null> {
  const head = loadHead()
  voiceModel ??= openSession((workerData as DjWorkerData | undefined)?.voiceModelPath, 'della voce').then((o) =>
    o
      ? async (spect: Float32Array, frames: number) => {
          const r = await o.session.run({ spect: new o.ort.Tensor('float32', spect, [1, frames, BT_MELS]) })
          return head && r.features ? applyHead(head, r.features.data, r.voice.data) : r.voice.data
        }
      : null
  )
  return voiceModel
}
parentPort?.on('message', async (job: DjJob) => {
  try {
    const signal = new Float32Array(job.pcm)
    const m = await loadModel()
    const vm = await loadVoiceModel()
    // lo spettrogramma è lo stesso per le due AI: si calcola una volta sola
    const spect = m || vm ? logMelSpectrogram(decimate2(signal)) : null
    let ai: Awaited<ReturnType<typeof beatThis>> | null = null
    if (m && spect) {
      try {
        ai = await beatThis(signal, m, spect)
      } catch (err) {
        parentPort?.postMessage({ warning: `AI dei battiti: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    let vocals: [number, number][] | null = null
    if (vm && spect) {
      try {
        vocals = voiceSegments(await predictVoice(spect, vm))
      } catch (err) {
        parentPort?.postMessage({ warning: `AI della voce: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    const result = analyzeDjSignal(essentia, signal, job.sampleRate, job.cueIn, job.cueOut, ai, vocals)
    parentPort?.postMessage({ id: job.id, result })
  } catch (err) {
    parentPort?.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) })
  }
})
