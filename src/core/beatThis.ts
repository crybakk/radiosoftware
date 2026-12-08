/**
 * Battiti e "uno" della battuta con la piccola AI "Beat This!" (Foscarin, Schlüter, Widmer, ISMIR 2024;
 * codice e pesi con licenza MIT, https://github.com/CPJKU/beat_this).
 *
 * Qui c'è tutto quello che sta intorno al modello, in TypeScript puro e quindi provabile:
 * - dall'audio a 44,1 kHz allo spettrogramma log-mel che il modello si aspetta (22.050 Hz, 50 fotogrammi al secondo);
 * - il brano diviso in pezzi da 30 secondi (1500 fotogrammi) e le risposte rimesse insieme;
 * - dalle risposte del modello ai tempi dei battiti e degli "uno" (post-elaborazione "minima" dell'originale).
 * Il modello vero e proprio lo fa girare il thread di analisi (ONNX Runtime, vedi src/main/djWorker.ts).
 */

export const BT_SAMPLE_RATE = 22050
export const BT_FFT = 1024
export const BT_HOP = 441
export const BT_MELS = 128
export const BT_FPS = BT_SAMPLE_RATE / BT_HOP // 50
export const BT_CHUNK = 1500
export const BT_BORDER = 6
const F_MIN = 30
const F_MAX = 11000
const LOG_MULT = 1000

/** Il modello: riceve 1500×128 valori (fotogramma per fotogramma) e restituisce i logit di battito e "uno". */
export type BeatModel = (spect: Float32Array) => Promise<{ beat: Float32Array; downbeat: Float32Array }>

export interface BeatThisResult {
  /** Secondi di ogni battito. */
  beats: number[]
  /** Secondi di ogni "uno" di battuta (sempre su un battito). */
  downbeats: number[]
}

// ---------------------------------------------------------------- ricampionamento 44,1 kHz -> 22,05 kHz

let halfband: Float32Array | null = null
/** Filtro passa-basso a metà banda (finestra di Blackman), 95 coefficienti: taglia sopra 10,5 kHz prima di dimezzare. */
function halfbandTaps(): Float32Array {
  if (halfband) return halfband
  const n = 95
  const m = (n - 1) / 2
  const fc = 0.24 // frazione della frequenza di campionamento d'ingresso (10,6 kHz a 44,1 kHz)
  const h = new Float32Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const x = i - m
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x)
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1))
    h[i] = sinc * w
    sum += h[i]
  }
  for (let i = 0; i < n; i++) h[i] /= sum
  halfband = h
  return h
}

/** Dimezza la frequenza di campionamento (44.100 -> 22.050 Hz). */
export function decimate2(signal: Float32Array): Float32Array {
  const h = halfbandTaps()
  const m = (h.length - 1) / 2
  const out = new Float32Array(Math.floor(signal.length / 2))
  const n = signal.length
  for (let o = 0; o < out.length; o++) {
    const c = o * 2
    let acc = 0
    const lo = Math.max(0, c - m)
    const hi = Math.min(n - 1, c + m)
    for (let j = lo; j <= hi; j++) acc += signal[j] * h[j - c + m]
    out[o] = acc
  }
  return out
}

// ---------------------------------------------------------------- spettrogramma log-mel

let melBank: Float32Array[] | null = null
const hzToMel = (f: number): number => {
  // scala "slaney": lineare fino a 1 kHz, poi logaritmica
  const fSp = 200 / 3
  const minLogHz = 1000
  const minLogMel = minLogHz / fSp
  const logstep = Math.log(6.4) / 27
  return f >= minLogHz ? minLogMel + Math.log(f / minLogHz) / logstep : f / fSp
}
const melToHz = (m: number): number => {
  const fSp = 200 / 3
  const minLogHz = 1000
  const minLogMel = minLogHz / fSp
  const logstep = Math.log(6.4) / 27
  return m >= minLogMel ? minLogHz * Math.exp(logstep * (m - minLogMel)) : fSp * m
}

/** Banco di filtri mel come torchaudio.functional.melscale_fbanks (slaney, senza normalizzazione): [mel][bin]. */
export function melFilterbank(): Float32Array[] {
  if (melBank) return melBank
  const nFreqs = BT_FFT / 2 + 1
  const freqs = Array.from({ length: nFreqs }, (_, i) => (i * (BT_SAMPLE_RATE / 2)) / (nFreqs - 1))
  const mMin = hzToMel(F_MIN)
  const mMax = hzToMel(F_MAX)
  const pts = Array.from({ length: BT_MELS + 2 }, (_, i) => melToHz(mMin + ((mMax - mMin) * i) / (BT_MELS + 1)))
  const bank: Float32Array[] = []
  for (let k = 0; k < BT_MELS; k++) {
    const row = new Float32Array(nFreqs)
    const lo = pts[k]
    const c = pts[k + 1]
    const hi = pts[k + 2]
    for (let i = 0; i < nFreqs; i++) {
      const down = (freqs[i] - lo) / (c - lo)
      const up = (hi - freqs[i]) / (hi - c)
      row[i] = Math.max(0, Math.min(down, up))
    }
    bank.push(row)
  }
  melBank = bank
  return bank
}

/** FFT reale a 1024 punti (radice 2, sul posto): restituisce i moduli dei 513 bin. */
class Fft {
  private cos: Float64Array
  private sin: Float64Array
  private rev: Uint32Array
  private re: Float64Array
  private im: Float64Array
  private n: number
  constructor(n: number) {
    this.n = n
    this.cos = new Float64Array(n / 2)
    this.sin = new Float64Array(n / 2)
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n)
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n)
    }
    this.rev = new Uint32Array(n)
    const bits = Math.log2(n)
    for (let i = 0; i < n; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      this.rev[i] = r
    }
    this.re = new Float64Array(n)
    this.im = new Float64Array(n)
  }
  magnitudes(frame: Float64Array, out: Float64Array): void {
    const { n, re, im, rev } = this
    for (let i = 0; i < n; i++) {
      re[rev[i]] = frame[i]
      im[rev[i]] = 0
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2
      const step = n / size
      for (let s = 0; s < n; s += size) {
        for (let j = 0; j < half; j++) {
          const c = this.cos[j * step]
          const si = this.sin[j * step]
          const a = s + j
          const b = a + half
          const tr = re[b] * c - im[b] * si
          const ti = re[b] * si + im[b] * c
          re[b] = re[a] - tr
          im[b] = im[a] - ti
          re[a] += tr
          im[a] += ti
        }
      }
    }
    for (let i = 0; i <= n / 2; i++) out[i] = Math.hypot(re[i], im[i])
  }
}

/** Numero di fotogrammi dello spettrogramma per un segnale a 22.050 Hz (come torch.stft con center=True). */
export function frameCount(samples: number): number {
  return Math.floor(samples / BT_HOP) + 1
}

/**
 * Spettrogramma log-mel come LogMelSpect di Beat This (torchaudio MelSpectrogram: finestra di Hann periodica,
 * centrato con riflessione, modulo diviso per √1024, mel slaney 30-11.000 Hz, poi log(1 + 1000·x)).
 * Restituisce fotogrammi × 128 valori, fotogramma dopo fotogramma.
 */
export function logMelSpectrogram(signal22: Float32Array): Float32Array {
  const n = BT_FFT
  const pad = n / 2
  const len = signal22.length
  const frames = frameCount(len)
  const out = new Float32Array(frames * BT_MELS)
  if (len < pad + 1) return out
  const win = new Float64Array(n)
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)
  const scale = 1 / Math.sqrt(n)
  const fft = new Fft(n)
  const frame = new Float64Array(n)
  const mag = new Float64Array(n / 2 + 1)
  const bank = melFilterbank()
  // range di bin utili per ogni filtro (salta gli zeri)
  const ranges = bank.map((row) => {
    let a = 0
    while (a < row.length && row[a] === 0) a++
    let b = row.length - 1
    while (b > a && row[b] === 0) b--
    return [a, b] as const
  })
  const sample = (i: number): number => {
    // riflessione ai bordi (come numpy "reflect")
    let j = i
    if (j < 0) j = -j
    if (j >= len) j = 2 * (len - 1) - j
    return signal22[Math.max(0, Math.min(len - 1, j))]
  }
  for (let f = 0; f < frames; f++) {
    const start = f * BT_HOP - pad
    for (let i = 0; i < n; i++) frame[i] = sample(start + i) * win[i]
    fft.magnitudes(frame, mag)
    const base = f * BT_MELS
    for (let k = 0; k < BT_MELS; k++) {
      const row = bank[k]
      const [a, b] = ranges[k]
      let acc = 0
      for (let i = a; i <= b; i++) acc += row[i] * mag[i]
      out[base + k] = Math.log1p(LOG_MULT * acc * scale)
    }
  }
  return out
}

// ---------------------------------------------------------------- pezzi da 30 secondi

/** Inizio (in fotogrammi, anche negativo) di ogni pezzo, come split_piece di Beat This (bordo di 6 fotogrammi). */
export function chunkStarts(frames: number): number[] {
  const starts: number[] = []
  for (let s = -BT_BORDER; s < frames - BT_BORDER; s += BT_CHUNK - 2 * BT_BORDER) starts.push(s)
  if (frames > BT_CHUNK - 2 * BT_BORDER && starts.length) starts[starts.length - 1] = frames - (BT_CHUNK - BT_BORDER)
  return starts
}

/** Fa girare il modello su tutto il brano e restituisce i logit fotogramma per fotogramma. */
export async function predictFrames(spect: Float32Array, model: BeatModel): Promise<{ beat: Float32Array; downbeat: Float32Array }> {
  const frames = spect.length / BT_MELS
  const beat = new Float32Array(frames).fill(-1000)
  const downbeat = new Float32Array(frames).fill(-1000)
  const starts = chunkStarts(frames)
  const input = new Float32Array(BT_CHUNK * BT_MELS)
  // "keep_first": i pezzi precedenti hanno la precedenza, quindi si scrive dall'ultimo al primo
  for (let c = starts.length - 1; c >= 0; c--) {
    const s = starts[c]
    input.fill(0)
    const from = Math.max(0, s)
    const to = Math.min(frames, s + BT_CHUNK)
    input.set(spect.subarray(from * BT_MELS, to * BT_MELS), (from - s) * BT_MELS)
    const y = await model(input)
    for (let i = BT_BORDER; i < BT_CHUNK - BT_BORDER; i++) {
      const t = s + i
      if (t < 0 || t >= frames) continue
      beat[t] = y.beat[i]
      downbeat[t] = y.downbeat[i]
    }
  }
  return { beat, downbeat }
}

// ---------------------------------------------------------------- dai logit ai tempi

/** Massimi locali (±3 fotogrammi = ±60 ms) con logit > 0, come la post-elaborazione "minima" di Beat This. */
export function pickPeaks(logits: Float32Array): number[] {
  const n = logits.length
  const peaks: number[] = []
  for (let i = 0; i < n; i++) {
    const v = logits[i]
    if (!(v > 0)) continue
    let max = -Infinity
    for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) if (logits[j] > max) max = logits[j]
    if (v === max) peaks.push(i)
  }
  // picchi vicini (fotogrammi adiacenti) diventano uno solo, nel mezzo
  const out: number[] = []
  let p = -1
  let c = 0
  for (const q of peaks) {
    if (c > 0 && q - p <= 1) {
      c++
      p += (q - p) / c
    } else {
      if (c > 0) out.push(p)
      p = q
      c = 1
    }
  }
  if (c > 0) out.push(p)
  return out
}

export function framesToTimes(beatLogits: Float32Array, downbeatLogits: Float32Array): BeatThisResult {
  const beats = pickPeaks(beatLogits).map((f) => f / BT_FPS)
  const raw = pickPeaks(downbeatLogits).map((f) => f / BT_FPS)
  const downbeats: number[] = []
  if (beats.length) {
    // ogni "uno" si sposta sul battito più vicino
    let k = 0
    for (const d of raw) {
      while (k + 1 < beats.length && Math.abs(beats[k + 1] - d) <= Math.abs(beats[k] - d)) k++
      const t = beats[k]
      if (downbeats[downbeats.length - 1] !== t) downbeats.push(t)
    }
  }
  return { beats: beats.map((t) => Math.round(t * 1000) / 1000), downbeats: downbeats.map((t) => Math.round(t * 1000) / 1000) }
}

/** Tutto il percorso: audio mono a 44,1 kHz -> battiti e "uno". */
export async function beatThis(signal44: Float32Array, model: BeatModel): Promise<BeatThisResult> {
  const spect = logMelSpectrogram(decimate2(signal44))
  const { beat, downbeat } = await predictFrames(spect, model)
  return framesToTimes(beat, downbeat)
}
