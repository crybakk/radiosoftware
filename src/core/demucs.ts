/**
 * Separazione della voce con Demucs (htdemucs, Meta, licenza MIT) per l'affinamento notturno dell'AI della voce.
 * Il modello ONNX (tools/demucs) riceve pezzi di 7,8 s: qui ci sono le trasformate che restano fuori dal modello
 * (STFT e inversa, uguali a quelle di demucs) e l'unione dei pezzi con dissolvenza, come `apply_model`.
 */

export const DEMUCS_RATE = 44100
/** Campioni di un pezzo (7,8 s): la lunghezza con cui htdemucs è stato addestrato. */
export const DEMUCS_SEGMENT = 343980
const NFFT = 4096
const HOP = 1024
/** Frequenze e fotogrammi dello spettrogramma di un pezzo. */
export const DEMUCS_BINS = NFFT / 2
export const DEMUCS_FRAMES = Math.ceil(DEMUCS_SEGMENT / HOP)
/** Sovrapposizione tra i pezzi (come `apply_model(overlap=0.25)`). */
const OVERLAP = 0.25

/** Il modello: pezzo stereo [2×DEMUCS_SEGMENT] e spettrogramma [4×2048×336] -> voce (spettrogramma e tempo). */
export type DemucsModel = (mix: Float32Array, mag: Float32Array) => Promise<{ spec: Float32Array; wave: Float32Array }>

// ---------------------------------------------------------------- FFT complessa (radice 2)

class ComplexFft {
  private readonly rev: Uint32Array
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  readonly n: number
  constructor(n: number) {
    this.n = n
    const bits = Math.log2(n)
    this.rev = new Uint32Array(n)
    for (let i = 0; i < n; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      this.rev[i] = r
    }
    this.cos = new Float64Array(n / 2)
    this.sin = new Float64Array(n / 2)
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n)
      this.sin[i] = Math.sin((2 * Math.PI * i) / n)
    }
  }

  /** Trasformata sul posto; `inverse` = segno positivo (senza dividere per n). */
  run(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.n
    for (let i = 0; i < n; i++) {
      const j = this.rev[i]
      if (j > i) {
        let t = re[i]
        re[i] = re[j]
        re[j] = t
        t = im[i]
        im[i] = im[j]
        im[j] = t
      }
    }
    const sign = inverse ? 1 : -1
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2
      const step = n / size
      for (let s = 0; s < n; s += size) {
        for (let k = 0; k < half; k++) {
          const c = this.cos[k * step]
          const si = sign * this.sin[k * step]
          const a = s + k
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
  }
}

let fft: ComplexFft | null = null
let hann: Float64Array | null = null
function tools(): { fft: ComplexFft; win: Float64Array } {
  fft ??= new ComplexFft(NFFT)
  if (!hann) {
    hann = new Float64Array(NFFT)
    for (let i = 0; i < NFFT; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT)
  }
  return { fft, win: hann }
}

function reflect(i: number, len: number): number {
  let j = i
  while (j < 0 || j >= len) {
    if (j < 0) j = -j
    if (j >= len) j = 2 * (len - 1) - j
  }
  return j
}

/**
 * Spettrogramma come `HTDemucs._spec` + `_magnitude` (cac): per ogni canale parte reale e immaginaria come due
 * canali, [4 × 2048 × 336], fotogramma per ultimo.
 */
export function demucsSpec(left: Float32Array, right: Float32Array): Float32Array {
  const { fft, win } = tools()
  const len = DEMUCS_SEGMENT
  const pad = (HOP / 2) * 3
  const padded = len + 2 * pad + DEMUCS_FRAMES * HOP - len // reflect di demucs: pad a sinistra, pad + resto a destra
  const out = new Float32Array(4 * DEMUCS_BINS * DEMUCS_FRAMES)
  const re = new Float64Array(NFFT)
  const im = new Float64Array(NFFT)
  const norm = 1 / Math.sqrt(NFFT)
  ;[left, right].forEach((x, ch) => {
    // segnale con il pad di demucs, poi il pad "center" di torch.stft (riflessione di n_fft/2)
    const p1 = (i: number): number => x[reflect(i - pad, len)]
    const at = (i: number): number => p1(reflect(i - NFFT / 2, padded))
    for (let f = 0; f < DEMUCS_FRAMES; f++) {
      const start = (f + 2) * HOP // demucs scarta i primi 2 fotogrammi
      for (let i = 0; i < NFFT; i++) {
        re[i] = at(start + i) * win[i]
        im[i] = 0
      }
      fft.run(re, im)
      for (let k = 0; k < DEMUCS_BINS; k++) {
        out[((2 * ch) * DEMUCS_BINS + k) * DEMUCS_FRAMES + f] = re[k] * norm
        out[((2 * ch + 1) * DEMUCS_BINS + k) * DEMUCS_FRAMES + f] = im[k] * norm
      }
    }
  })
  return out
}

/** Dallo spettrogramma [4 × 2048 × 336] al segnale, come `HTDemucs._ispec` (due canali di DEMUCS_SEGMENT). */
export function demucsInverse(spec: Float32Array): [Float32Array, Float32Array] {
  const { fft, win } = tools()
  const len = DEMUCS_SEGMENT
  const pad = (HOP / 2) * 3
  const frames = DEMUCS_FRAMES + 4 // demucs rimette 2 fotogrammi vuoti per parte
  const le = HOP * DEMUCS_FRAMES + 2 * pad
  const total = NFFT + HOP * (frames - 1)
  const re = new Float64Array(NFFT)
  const im = new Float64Array(NFFT)
  const norm = Math.sqrt(NFFT) / NFFT // torch.istft normalized: ×√n, e la FFT inversa divide per n
  const wsum = new Float64Array(total)
  for (let f = 0; f < frames; f++) for (let i = 0; i < NFFT; i++) wsum[f * HOP + i] += win[i] * win[i]
  const result: Float32Array[] = []
  for (let ch = 0; ch < 2; ch++) {
    const acc = new Float64Array(total)
    for (let f = 2; f < frames - 2; f++) {
      const g = f - 2
      re.fill(0)
      im.fill(0)
      for (let k = 0; k < DEMUCS_BINS; k++) {
        re[k] = spec[((2 * ch) * DEMUCS_BINS + k) * DEMUCS_FRAMES + g]
        im[k] = spec[((2 * ch + 1) * DEMUCS_BINS + k) * DEMUCS_FRAMES + g]
      }
      // la frequenza di Nyquist (2048) è zero; spettro simmetrico per un segnale reale
      im[0] = 0
      for (let k = 1; k < NFFT / 2; k++) {
        re[NFFT - k] = re[k]
        im[NFFT - k] = -im[k]
      }
      fft.run(re, im, true)
      for (let i = 0; i < NFFT; i++) acc[f * HOP + i] += re[i] * norm * win[i]
    }
    const out = new Float32Array(len)
    for (let i = 0; i < len; i++) {
      const j = i + pad + NFFT / 2 // "center": torch toglie n_fft/2 all'inizio; poi demucs toglie pad
      if (j - NFFT / 2 >= le) break
      const w = wsum[j]
      out[i] = w > 1e-11 ? acc[j] / w : 0
    }
    result.push(out)
  }
  return [result[0], result[1]]
}

/** Peso di ogni campione di un pezzo nell'unione (triangolo, come `apply_model` con transition_power 1). */
function segmentWeight(n: number): Float32Array {
  const w = new Float32Array(n)
  const half = Math.floor(n / 2)
  for (let i = 0; i < half; i++) w[i] = i + 1
  for (let i = half; i < n; i++) w[i] = n - i
  let max = 0
  for (const v of w) max = Math.max(max, v)
  for (let i = 0; i < n; i++) w[i] /= max
  return w
}

/**
 * Voce separata (mono) di un audio stereo a 44,1 kHz di qualsiasi lunghezza: pezzi di 7,8 s sovrapposti del 25%,
 * uniti con dissolvenza. Il volume si normalizza prima e si rimette dopo, come fa demucs.
 */
export async function separateVoice(left: Float32Array, right: Float32Array, model: DemucsModel): Promise<Float32Array> {
  const n = left.length
  let mean = 0
  for (let i = 0; i < n; i++) mean += (left[i] + right[i]) / 2
  mean /= Math.max(1, n)
  let v = 0
  for (let i = 0; i < n; i++) v += ((left[i] + right[i]) / 2 - mean) ** 2
  const std = Math.sqrt(v / Math.max(1, n - 1)) + 1e-8
  const seg = DEMUCS_SEGMENT
  const stride = Math.round((1 - OVERLAP) * seg)
  const weight = segmentWeight(seg)
  const acc = new Float64Array(n)
  const wsum = new Float64Array(n)
  const l = new Float32Array(seg)
  const r = new Float32Array(seg)
  for (let off = 0; off < n; off += stride) {
    l.fill(0)
    r.fill(0)
    const m = Math.min(seg, n - off)
    for (let i = 0; i < m; i++) {
      l[i] = (left[off + i] - mean) / std
      r[i] = (right[off + i] - mean) / std
    }
    const mix = new Float32Array(2 * seg)
    mix.set(l, 0)
    mix.set(r, seg)
    const y = await model(mix, demucsSpec(l, r))
    const [sl, sr] = demucsInverse(y.spec)
    for (let i = 0; i < m; i++) {
      const voice = (sl[i] + y.wave[i] + sr[i] + y.wave[seg + i]) / 2
      acc[off + i] += weight[i] * voice
      wsum[off + i] += weight[i]
    }
    if (off + seg >= n) break
  }
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = (acc[i] / Math.max(1e-9, wsum[i])) * std + mean
  return out
}

/**
 * Dove si canta, 50 volte al secondo (come tools/voce/comune.py `etichette_da_voce`): voce abbastanza forte in
 * assoluto e non troppo sotto il brano intero; niente buchi o lampi più corti di 0,3 s.
 */
export function voiceLabels(voice: Float32Array, mix: Float32Array, rate = DEMUCS_RATE): Uint8Array {
  const hop = Math.floor(rate / 50)
  const n = Math.floor(mix.length / hop) + 1
  const win = 2048
  const db = (x: Float32Array): Float64Array => {
    const out = new Float64Array(n)
    for (let f = 0; f < n; f++) {
      let s = 0
      const a = f * hop - win / 2
      for (let i = a; i < a + win; i++) {
        const v = i >= 0 && i < x.length ? x[i] : 0
        s += v * v
      }
      out[f] = 20 * Math.log10(Math.sqrt(s / win + 1e-12) + 1e-9)
    }
    return out
  }
  const v = db(voice)
  const m = db(mix)
  const raw = new Float64Array(n)
  for (let f = 0; f < n; f++) raw[f] = v[f] > -42 && v[f] - m[f] > -14 ? 1 : 0
  const k = 15
  const out = new Uint8Array(n)
  for (let f = 0; f < n; f++) {
    let s = 0
    for (let j = f - 7; j <= f + 7; j++) if (j >= 0 && j < n) s += raw[j]
    out[f] = s / k > 0.5 ? 1 : 0
  }
  return out
}
