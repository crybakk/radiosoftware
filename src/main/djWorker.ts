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

/**
 * Il thread di analisi gira in un processo a parte (utilityProcess di Electron) o, nelle prove, in un worker_thread.
 * In un processo a parte la piccola AI (onnxruntime) riparte pulita ogni volta: nei worker_thread, chiuso il primo,
 * i successivi davano "OrtEnv already destroyed" e l'analisi andava avanti senza AI dei battiti.
 */
type PortaProcesso = { on(ev: 'message', cb: (e: { data: unknown }) => void): void; postMessage(m: unknown): void }
const porta = (process as unknown as { parentPort?: PortaProcesso }).parentPort
const datiAvvio: DjWorkerData | undefined = porta ? (JSON.parse(process.env.RADIO_DJ_DATI ?? '{}') as DjWorkerData) : (workerData as DjWorkerData | undefined)
const invia = (m: unknown): void => {
  if (porta) porta.postMessage(m)
  else invia(m)
}
const ascolta = (cb: (m: DjJob) => void): void => {
  if (porta) porta.on('message', (e) => cb(e.data as DjJob))
  else parentPort?.on('message', cb)
}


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
    invia({ warning: `modello ${what} non trovato` })
    return null
  }
  try {
    const ort = req('onnxruntime-node') as OrtLike
    // due thread: l'analisi gira in sottofondo mentre la regia è in onda
    const session = await ort.InferenceSession.create(path, { intraOpNumThreads: 2, interOpNumThreads: 1, graphOptimizationLevel: 'all' })
    return { ort, session }
  } catch (err) {
    invia({ warning: `AI ${what} non disponibile (${err instanceof Error ? err.message : String(err)})` })
    return null
  }
}

/** I modelli si caricano al primo brano; senza quello dei battiti si va avanti con Essentia. */
let model: Promise<BeatModel | null> | null = null
function loadModel(): Promise<BeatModel | null> {
  model ??= openSession(datiAvvio?.modelPath, 'dei battiti').then((o) =>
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
  const path = datiAvvio?.voiceHeadPath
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
  voiceModel ??= openSession(datiAvvio?.voiceModelPath, 'della voce').then((o) =>
    o
      ? async (spect: Float32Array, frames: number) => {
          const r = await o.session.run({ spect: new o.ort.Tensor('float32', spect, [1, frames, BT_MELS]) })
          return head && r.features ? applyHead(head, r.features.data, r.voice.data) : r.voice.data
        }
      : null
  )
  return voiceModel
}
ascolta(async (job: DjJob) => {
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
        invia({ warning: `AI dei battiti: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    let vocals: [number, number][] | null = null
    if (vm && spect) {
      try {
        vocals = voiceSegments(await predictVoice(spect, vm))
      } catch (err) {
        invia({ warning: `AI della voce: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    const result = analyzeDjSignal(essentia, signal, job.sampleRate, job.cueIn, job.cueOut, ai, vocals)
    invia({ id: job.id, result })
  } catch (err) {
    invia({ id: job.id, error: err instanceof Error ? err.message : String(err) })
  }
})
