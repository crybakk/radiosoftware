/**
 * La piccola AI della voce: dallo stesso spettrogramma dei battiti (beatThis.ts) dice, 10 volte al secondo, se in
 * quel momento si canta (o si parla sopra la musica). Addestrata su musica a licenza libera, vedi tools/voce.
 * Serve al Mix DJ per non sovrapporre due voci e per scegliere loop e punti di partenza senza cantato.
 */
import { BT_CHUNK, BT_FPS, BT_MELS } from './beatThis'

/** Fotogrammi dello spettrogramma per ogni risposta del modello. */
export const VOICE_STEP = 5
/** Risposte al secondo. */
export const VOICE_FPS = BT_FPS / VOICE_STEP
/** Tratti di voce più corti di così non contano (un "eh", un respiro). */
const MIN_VOICE = 1
/** Pause più corte di così tra due tratti di voce si riempiono (fine di una frase cantata). */
const MIN_GAP = 1.5

/** Il modello: riceve `frames`×128 valori (frames multiplo di 5) e restituisce frames/5 logit (>0 = voce). */
export type VoiceModel = (spect: Float32Array, frames: number) => Promise<Float32Array>

/** Logit della voce per tutto il brano, a pezzi di 30 secondi (l'ultimo più corto, completato con zeri). */
export async function predictVoice(spect: Float32Array, model: VoiceModel): Promise<Float32Array> {
  const frames = spect.length / BT_MELS
  const outputs = Math.ceil(frames / VOICE_STEP)
  const out = new Float32Array(outputs)
  for (let s = 0; s < frames; s += BT_CHUNK) {
    const n = Math.min(BT_CHUNK, Math.ceil((frames - s) / VOICE_STEP) * VOICE_STEP)
    const input = new Float32Array(n * BT_MELS)
    input.set(spect.subarray(s * BT_MELS, Math.min(frames, s + n) * BT_MELS))
    const y = await model(input, n)
    out.set(y.subarray(0, Math.min(y.length, outputs - s / VOICE_STEP)), s / VOICE_STEP)
  }
  return out
}

/** Dai logit ai tratti di voce [inizio, fine] in secondi, ripuliti da lampi e buchi brevi. */
export function voiceSegments(logits: Float32Array | number[], fps = VOICE_FPS): [number, number][] {
  const segs: [number, number][] = []
  let start = -1
  for (let i = 0; i <= logits.length; i++) {
    const on = i < logits.length && logits[i] > 0
    if (on && start < 0) start = i
    if (!on && start >= 0) {
      segs.push([start / fps, i / fps])
      start = -1
    }
  }
  const merged: [number, number][] = []
  for (const s of segs) {
    const last = merged[merged.length - 1]
    if (last && s[0] - last[1] < MIN_GAP) last[1] = s[1]
    else merged.push([s[0], s[1]])
  }
  return merged.filter(([a, b]) => b - a >= MIN_VOICE).map(([a, b]) => [round(a), round(b)])
}

/** Secondi di voce tra `from` e `to`. */
export function voiceBetween(segs: [number, number][] | undefined, from: number, to: number): number {
  if (!segs) return 0
  let s = 0
  for (const [a, b] of segs) s += Math.max(0, Math.min(b, to) - Math.max(a, from))
  return s
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}
