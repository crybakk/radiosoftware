/**
 * Affinamento dell'AI della voce sulla libreria della radio: una piccola "testa" in più che corregge il modello di
 * base guardando quello che il modello sente (48 numeri ogni decimo di secondo, uscita "features" di voce.onnx)
 * nel momento e in quelli vicini. Le risposte giuste vengono da Demucs, di notte, sul PC della regia (voceNotte.ts).
 * Si adotta solo se sui brani tenuti da parte per la prova sbaglia meno del modello di base.
 */

/** Secondi di ogni pezzo preso da un brano. */
export const CLIP_SECONDS = 30
/** Numeri che il modello di base dà per ogni decimo di secondo. */
export const VOICE_FEATURES = 48
/** Momenti vicini guardati (prima e dopo). */
const CONTEXT = 1
const INPUTS = VOICE_FEATURES * (2 * CONTEXT + 1)
const HIDDEN = 16

export interface VoiceHead {
  version: 1
  mean: number[]
  std: number[]
  w1: number[]
  b1: number[]
  w2: number[]
  b2: number
  /** Misure sulla prova, prima e dopo. */
  check?: { base: VoiceScore; tuned: VoiceScore; clips: number }
}

export interface VoiceScore {
  /** Momenti giusti (0..1). */
  accuracy: number
  /** F1 della voce (0..1). */
  f1: number
}

/** Un pezzo di 30 s di un brano: caratteristiche [48 × n], logit del modello di base [n], voce sì/no [n]. */
export interface VoiceClip {
  features: Float32Array
  logits: Float32Array
  labels: Uint8Array
}

function input(f: Float32Array, n: number, t: number, mean: ArrayLike<number>, std: ArrayLike<number>, out: Float64Array): void {
  let k = 0
  for (let d = -CONTEXT; d <= CONTEXT; d++) {
    const tt = Math.min(n - 1, Math.max(0, t + d))
    for (let c = 0; c < VOICE_FEATURES; c++) {
      out[k] = (f[c * n + tt] - mean[k]) / std[k]
      k++
    }
  }
}

/** Logit corretti dalla testa (stessa lunghezza dei logit di base). */
export function applyHead(head: VoiceHead, features: Float32Array, logits: Float32Array): Float32Array {
  const n = logits.length
  const out = new Float32Array(n)
  const x = new Float64Array(INPUTS)
  for (let t = 0; t < n; t++) {
    input(features, n, t, head.mean, head.std, x)
    let y = head.b2
    for (let h = 0; h < HIDDEN; h++) {
      let a = head.b1[h]
      for (let i = 0; i < INPUTS; i++) a += head.w1[h * INPUTS + i] * x[i]
      y += head.w2[h] * Math.tanh(a)
    }
    out[t] = logits[t] + y
  }
  return out
}

export function score(clips: VoiceClip[], head: VoiceHead | null): VoiceScore {
  let tp = 0
  let fp = 0
  let fn = 0
  let tn = 0
  for (const c of clips) {
    const l = head ? applyHead(head, c.features, c.logits) : c.logits
    for (let t = 0; t < l.length; t++) {
      const p = l[t] > 0
      const y = c.labels[t] === 1
      if (p && y) tp++
      else if (p) fp++
      else if (y) fn++
      else tn++
    }
  }
  const prec = tp / Math.max(1, tp + fp)
  const rec = tp / Math.max(1, tp + fn)
  return {
    accuracy: Math.round(((tp + tn) / Math.max(1, tp + tn + fp + fn)) * 10000) / 10000,
    f1: Math.round(((2 * prec * rec) / Math.max(1e-9, prec + rec)) * 10000) / 10000
  }
}

/** Generatore casuale ripetibile (le prove danno sempre lo stesso risultato). */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Addestra la testa (discesa del gradiente con Adam). Parte da "nessuna correzione": all'inizio dà esattamente il
 * modello di base. Qualche secondo per 2.000 pezzi.
 */
export function trainHead(clips: VoiceClip[], o: { epochs?: number; lr?: number; seed?: number } = {}): VoiceHead {
  const epochs = o.epochs ?? 8
  const lr = o.lr ?? 0.002
  const rand = rng(o.seed ?? 7)
  // media e deviazione di ogni ingresso
  const mean = new Float64Array(INPUTS)
  const sq = new Float64Array(INPUTS)
  let count = 0
  const zero = new Float64Array(INPUTS)
  const one = new Float64Array(INPUTS).fill(1)
  const x = new Float64Array(INPUTS)
  for (const c of clips) {
    const n = c.logits.length
    for (let t = 0; t < n; t += 3) {
      input(c.features, n, t, zero, one, x)
      for (let i = 0; i < INPUTS; i++) {
        mean[i] += x[i]
        sq[i] += x[i] * x[i]
      }
      count++
    }
  }
  const std = new Float64Array(INPUTS)
  for (let i = 0; i < INPUTS; i++) {
    mean[i] /= Math.max(1, count)
    std[i] = Math.sqrt(Math.max(1e-8, sq[i] / Math.max(1, count) - mean[i] * mean[i])) + 1e-4
  }
  // pesi: primo strato piccolo e casuale, secondo a zero (nessuna correzione all'inizio)
  const w1 = new Float64Array(HIDDEN * INPUTS).map(() => (rand() * 2 - 1) * Math.sqrt(1 / INPUTS))
  const b1 = new Float64Array(HIDDEN)
  const w2 = new Float64Array(HIDDEN)
  let b2 = 0
  const params = [w1, b1, w2]
  const m = params.map((p) => new Float64Array(p.length))
  const v = params.map((p) => new Float64Array(p.length))
  let mb2 = 0
  let vb2 = 0
  const g = params.map((p) => new Float64Array(p.length))
  let gb2 = 0
  const samples: [number, number][] = []
  clips.forEach((c, ci) => {
    for (let t = 0; t < c.logits.length; t++) samples.push([ci, t])
  })
  const batch = 256
  const hid = new Float64Array(HIDDEN)
  let step = 0
  const decay = 1e-4
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = samples.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      const tmp = samples[i]
      samples[i] = samples[j]
      samples[j] = tmp
    }
    for (let s0 = 0; s0 < samples.length; s0 += batch) {
      for (const a of g) a.fill(0)
      gb2 = 0
      const end = Math.min(samples.length, s0 + batch)
      for (let s = s0; s < end; s++) {
        const [ci, t] = samples[s]
        const c = clips[ci]
        input(c.features, c.logits.length, t, mean, std, x)
        let y = b2
        for (let h = 0; h < HIDDEN; h++) {
          let a = b1[h]
          for (let i = 0; i < INPUTS; i++) a += w1[h * INPUTS + i] * x[i]
          hid[h] = Math.tanh(a)
          y += w2[h] * hid[h]
        }
        const z = c.logits[t] + y
        const p = 1 / (1 + Math.exp(-z))
        const d = p - c.labels[t] // derivata della perdita (entropia incrociata) rispetto al logit
        gb2 += d
        for (let h = 0; h < HIDDEN; h++) {
          g[2][h] += d * hid[h]
          const dh = d * w2[h] * (1 - hid[h] * hid[h])
          g[1][h] += dh
          const base = h * INPUTS
          for (let i = 0; i < INPUTS; i++) g[0][base + i] += dh * x[i]
        }
      }
      const k = end - s0
      step++
      const c1 = 1 - 0.9 ** step
      const c2 = 1 - 0.999 ** step
      params.forEach((p, pi) => {
        for (let i = 0; i < p.length; i++) {
          const gi = g[pi][i] / k + decay * p[i]
          m[pi][i] = 0.9 * m[pi][i] + 0.1 * gi
          v[pi][i] = 0.999 * v[pi][i] + 0.001 * gi * gi
          p[i] -= (lr * (m[pi][i] / c1)) / (Math.sqrt(v[pi][i] / c2) + 1e-8)
        }
      })
      const gb = gb2 / k
      mb2 = 0.9 * mb2 + 0.1 * gb
      vb2 = 0.999 * vb2 + 0.001 * gb * gb
      b2 -= (lr * (mb2 / c1)) / (Math.sqrt(vb2 / c2) + 1e-8)
    }
  }
  const r = (a: Float64Array): number[] => Array.from(a, (n) => Math.round(n * 1e6) / 1e6)
  return { version: 1, mean: r(mean), std: r(std), w1: r(w1), b1: r(b1), w2: r(w2), b2: Math.round(b2 * 1e6) / 1e6 }
}

/** Un artista sta tutto da una parte: la prova è su voci che la testa non ha mai sentito. */
export function isCheckArtist(artist: string): boolean {
  let h = 2166136261
  for (let i = 0; i < artist.length; i++) h = Math.imul(h ^ artist.charCodeAt(i), 16777619)
  return (h >>> 0) % 100 < 20
}

/**
 * Addestra sui brani da addestramento e prova sugli altri: la testa si tiene solo se migliora l'F1 della voce
 * di almeno mezzo punto senza peggiorare i momenti giusti.
 */
export function tuneHead(clips: (VoiceClip & { artist: string })[]): { head: VoiceHead; adopted: boolean } {
  const train = clips.filter((c) => !isCheckArtist(c.artist))
  const check = clips.filter((c) => isCheckArtist(c.artist))
  const head = trainHead(train)
  const base = score(check, null)
  const tuned = score(check, head)
  head.check = { base, tuned, clips: check.length }
  return { head, adopted: check.length >= 20 && tuned.f1 >= base.f1 + 0.005 && tuned.accuracy >= base.accuracy - 0.002 }
}

export function isVoiceHead(v: unknown): v is VoiceHead {
  const h = v as VoiceHead
  return (
    !!h &&
    h.version === 1 &&
    Array.isArray(h.mean) &&
    h.mean.length === INPUTS &&
    Array.isArray(h.std) &&
    h.std.length === INPUTS &&
    Array.isArray(h.w1) &&
    h.w1.length === HIDDEN * INPUTS &&
    Array.isArray(h.b1) &&
    h.b1.length === HIDDEN &&
    Array.isArray(h.w2) &&
    h.w2.length === HIDDEN &&
    typeof h.b2 === 'number'
  )
}
