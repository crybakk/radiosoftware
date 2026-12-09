/**
 * Processo separato (a bassa priorità) per l'affinamento notturno dell'AI della voce: per ogni pezzo di 30 s di
 * un brano della libreria separa la voce con Demucs, segna dove si canta e salva quello che sente il modello di
 * base. Alla fine addestra la piccola testa di correzione (voceTesta.ts). Vedi voceAffina.ts per orari e regole.
 * Ha la sua copia di ONNX Runtime e la sua memoria (Demucs arriva a circa 1,6 GB): se cade, la regia non se ne accorge.
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BT_CHUNK, BT_MELS, decimate2, logMelSpectrogram } from '../core/beatThis'
import { DEMUCS_BINS, DEMUCS_FRAMES, DEMUCS_SEGMENT, separateVoice, voiceLabels, type DemucsModel } from '../core/demucs'
import { VOICE_STEP } from '../core/voce'
import { CLIP_SECONDS, tuneHead, VOICE_FEATURES, type VoiceClip } from '../core/voceTesta'

const req = createRequire(import.meta.url)

const OUTPUTS = BT_CHUNK / VOICE_STEP

export interface NightJob {
  id: number
  path: string
  /** Secondo da cui prendere il pezzo. */
  start: number
  artist: string
}

export type NightRequest =
  | { type: 'clips'; jobs: NightJob[]; dir: string; ffmpeg: string; demucsPath: string; voicePath: string }
  | { type: 'train'; dir: string; headPath: string }

export type NightReply =
  | { type: 'clip'; id: number; ok: boolean; error?: string }
  | { type: 'clipsDone' }
  | { type: 'trained'; adopted: boolean; clips: number; base: { accuracy: number; f1: number }; tuned: { accuracy: number; f1: number } }
  | { type: 'error'; error: string }

interface OrtLike {
  InferenceSession: { create(path: string, opts: object): Promise<OrtSession> }
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown
}
interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>
}

interface ParentPort {
  on(ev: 'message', fn: (e: { data: NightRequest }) => void): void
  postMessage(m: NightReply): void
}
const port = (process as unknown as { parentPort?: ParentPort }).parentPort
const reply = (m: NightReply): void => port?.postMessage(m)
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * Due processori soli; memoria liberata dopo ogni pezzo (niente "arena" che resta occupata) e grafo senza
 * ottimizzazioni: con le ottimizzazioni Demucs arriva a 2,5 GB, così a circa 1,6 GB (e solo il 10% più lento).
 */
const OPTS = { intraOpNumThreads: 2, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false, graphOptimizationLevel: 'disabled' }

function decode(ffmpeg: string, path: string, start: number): Promise<[Float32Array, Float32Array]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-nostdin', '-ss', String(start), '-t', String(CLIP_SECONDS), '-i', path, '-ac', '2', '-ar', '44100', '-f', 'f32le', '-'])
    const parts: Buffer[] = []
    p.stdout.on('data', (d: Buffer) => parts.push(d))
    p.on('error', reject)
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ha risposto ${code}`))
      const b = Buffer.concat(parts)
      const all = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4))
      const n = Math.floor(all.length / 2)
      const l = new Float32Array(n)
      const r = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        l[i] = all[2 * i]
        r[i] = all[2 * i + 1]
      }
      resolve([l, r])
    })
  })
}

/** Un pezzo salvato: caratteristiche [48 × 300], logit di base [300], voce sì/no [300]. */
export function clipFile(dir: string, id: number): string {
  return join(dir, `pezzo-${id}.bin`)
}

export function readClip(file: string): VoiceClip | null {
  const b = readFileSync(file)
  const f = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))
  const nf = VOICE_FEATURES * OUTPUTS
  if (f.length !== nf + 2 * OUTPUTS) return null
  return { features: f.slice(0, nf), logits: f.slice(nf, nf + OUTPUTS), labels: Uint8Array.from(f.slice(nf + OUTPUTS), (v) => (v > 0.5 ? 1 : 0)) }
}

async function clips(r: Extract<NightRequest, { type: 'clips' }>): Promise<void> {
  const ort = req('onnxruntime-node') as OrtLike
  const demucs = await ort.InferenceSession.create(r.demucsPath, OPTS)
  const voice = await ort.InferenceSession.create(r.voicePath, { intraOpNumThreads: 2, interOpNumThreads: 1 })
  const model: DemucsModel = async (mix, mag) => {
    const y = await demucs.run({
      mix: new ort.Tensor('float32', mix, [1, 2, DEMUCS_SEGMENT]),
      mag: new ort.Tensor('float32', mag, [1, 4, DEMUCS_BINS, DEMUCS_FRAMES])
    })
    return { spec: y.spec.data, wave: y.wave.data }
  }
  for (const job of r.jobs) {
    try {
      const [l, rr] = await decode(r.ffmpeg, job.path, job.start)
      if (l.length < 44100 * CLIP_SECONDS - 4410) throw new Error('pezzo troppo corto')
      const mono = new Float32Array(l.length)
      for (let i = 0; i < l.length; i++) mono[i] = (l[i] + rr[i]) / 2
      const sung = voiceLabels(await separateVoice(l, rr, model), mono)
      const spect = new Float32Array(BT_CHUNK * BT_MELS)
      spect.set(logMelSpectrogram(decimate2(mono)).subarray(0, BT_CHUNK * BT_MELS))
      const y = await voice.run({ spect: new ort.Tensor('float32', spect, [1, BT_CHUNK, BT_MELS]) })
      if (!y.features) throw new Error('modello della voce senza uscita "features"')
      const out = new Float32Array(VOICE_FEATURES * OUTPUTS + 2 * OUTPUTS)
      out.set(y.features.data.subarray(0, VOICE_FEATURES * OUTPUTS), 0)
      out.set(y.voice.data.subarray(0, OUTPUTS), VOICE_FEATURES * OUTPUTS)
      for (let t = 0; t < OUTPUTS; t++) {
        let s = 0
        for (let k = 0; k < VOICE_STEP; k++) s += sung[t * VOICE_STEP + k] ?? 0
        out[VOICE_FEATURES * OUTPUTS + OUTPUTS + t] = s / VOICE_STEP >= 0.5 ? 1 : 0
      }
      const file = clipFile(r.dir, job.id)
      writeFileSync(`${file}.tmp`, Buffer.from(out.buffer))
      renameSync(`${file}.tmp`, file)
      appendFileSync(join(r.dir, 'pezzi.jsonl'), `${JSON.stringify({ id: job.id, artist: job.artist })}\n`)
      reply({ type: 'clip', id: job.id, ok: true })
    } catch (e) {
      reply({ type: 'clip', id: job.id, ok: false, error: message(e) })
    }
  }
  reply({ type: 'clipsDone' })
}

function train(r: Extract<NightRequest, { type: 'train' }>): void {
  const artists = new Map<number, string>()
  const index = join(r.dir, 'pezzi.jsonl')
  if (existsSync(index)) {
    for (const line of readFileSync(index, 'utf8').split('\n')) {
      try {
        const o = JSON.parse(line) as { id: number; artist: string }
        artists.set(o.id, o.artist)
      } catch {
        // riga a metà (processo fermato alle 6 mentre scriveva): si ignora
      }
    }
  }
  const all: (VoiceClip & { artist: string })[] = []
  for (const f of readdirSync(r.dir)) {
    const m = /^pezzo-(\d+)\.bin$/.exec(f)
    if (!m) continue
    const c = readClip(join(r.dir, f))
    if (c) all.push({ ...c, artist: artists.get(Number(m[1])) ?? m[1] })
  }
  const { head, adopted } = tuneHead(all)
  if (adopted) writeFileSync(r.headPath, JSON.stringify(head))
  reply({ type: 'trained', adopted, clips: all.length, base: head.check!.base, tuned: head.check!.tuned })
}

port?.on('message', ({ data: r }) => {
  void (async () => {
    try {
      if (r.type === 'clips') await clips(r)
      else if (r.type === 'train') train(r)
    } catch (e) {
      reply({ type: 'error', error: message(e) })
    }
  })()
})
