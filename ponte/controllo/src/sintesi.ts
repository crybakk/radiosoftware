/**
 * Voce sintetica per gli annunci (usata sia dalla regia sia dal server).
 *
 * Usa sherpa-onnx con le voci italiane di Piper: gratuito e senza internet (internet serve solo la prima
 * volta, per scaricare la voce scelta, circa 30-65 MB). Il Piper "ufficiale" del 2023 non apre più le voci
 * pubblicate di recente, sherpa-onnx sì.
 *
 * In più ci sono le voci Google "Chirp 3 HD" (in internet, con una chiave): molto più espressive. Se Google non
 * risponde (internet assente, chiave sbagliata, limite raggiunto) l'annuncio si fa con la voce di riserva sul computer,
 * così la radio non resta mai muta. Ogni annuncio prodotto resta pronto: le frasi che si ripetono (le ore) non
 * consumano più internet.
 *
 * Il testo lo scrive l'utente, con delle parti che si riempiono da sole ({ora}, {brano}, ...).
 * Il risultato è un MP3 con le impostazioni già applicate (velocità, espressività, pause, tono, volume).
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { cleanVoice, googleVoiceName, isCloudVoice, LOCAL_VOICES, sentences, voiceUrl, VOICES, type VoiceInfo, type VoiceSettings } from './annunci.ts'

export * from './annunci.ts'

/** Filtro ffmpeg per tono e volume, più un attimo di silenzio prima e dopo. */
export function voiceFilter(v: VoiceSettings, sampleRate: number): string {
  const f: string[] = []
  if (v.pitch) {
    // cambia il tono senza cambiare la durata: si "accelera" e poi si riporta alla velocità giusta
    const k = 2 ** (v.pitch / 12)
    f.push(`asetrate=${Math.round(sampleRate * k)}`, `aresample=${sampleRate}`, `atempo=${(1 / k).toFixed(4)}`)
  }
  if (v.volumeDb) f.push(`volume=${v.volumeDb}dB`)
  f.push('adelay=200:all=1', 'apad=pad_dur=0.4')
  return f.join(',')
}

// ---------- motore ----------

/** Il pezzo di sherpa-onnx che serve (sostituibile nei test). */
export interface TtsEngine {
  sampleRate: number
  generate(text: string, speed: number): Promise<Float32Array>
}

export type EngineFactory = (dir: string, id: string, v: VoiceSettings) => Promise<TtsEngine>

/** Motore vero: sherpa-onnx-node, caricato solo quando serve. */
export const sherpaEngine: EngineFactory = async (dir, id, v) => {
  const req = createRequire(import.meta.url)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sherpa = req('sherpa-onnx-node') as any
  const tts = new sherpa.OfflineTts({
    model: {
      vits: {
        model: join(dir, `${id}.onnx`),
        tokens: join(dir, 'tokens.txt'),
        dataDir: join(dir, 'espeak-ng-data'),
        noiseScale: v.expressiveness,
        noiseScaleW: v.rhythm,
        lengthScale: 1
      },
      numThreads: 2,
      provider: 'cpu',
      debug: false
    },
    maxNumSentences: 1
  })
  return {
    sampleRate: tts.sampleRate as number,
    // enableExternalBuffer: false perché Electron non accetta la memoria esterna dei moduli nativi
    generate: async (text, speed) => {
      const a = (await tts.generateAsync({ text, sid: 0, speed, enableExternalBuffer: false })) as { samples: Float32Array }
      return a.samples
    }
  }
}

export type Spawn = (cmd: string, args: string[]) => ChildProcess

/** Esegue un programma; se non finisce entro `timeoutMs` lo chiude (un ffmpeg o un tar bloccati non bloccano gli annunci). */
const run = (spawn: Spawn, cmd: string, args: string[], timeoutMs = 120_000): Promise<void> =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args)
    let err = ''
    const timer = setTimeout(() => {
      err = `${cmd} non ha finito in ${Math.round(timeoutMs / 1000)} secondi`
      p.kill('SIGKILL')
    }, timeoutMs)
    p.stderr?.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)))
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(err.trim().split('\n').at(-1) || `uscito con codice ${code}`))
    })
  })

/** Rifiuta se la promessa non arriva entro `ms` (il lavoro può continuare, ma chi aspetta va avanti). */
const within = <T>(p: Promise<T>, ms: number, msg: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })

/** Archivio di una voce: le voci vere sono 30-65 MB, oltre è sicuramente sbagliato. */
const MAX_VOICE_BYTES = 300 * 1024 * 1024
/** Testo più lungo accettato (circa 3-4 minuti di voce). */
export const MAX_TEXT = 3000

/** WAV mono a 16 bit da campioni float. */
export function wav(samples: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + samples.length * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

export interface SynthDeps {
  /** Cartella delle voci scaricate. */
  voicesDir: string
  /** Cartella dei file prodotti (si tengono gli ultimi 500). */
  outDir: string
  ffmpeg: string
  /** Tempo massimo per produrre una frase (ms; normale 60 s). */
  sentenceTimeoutMs?: number
  /** Tempo massimo per ffmpeg (ms; normale 120 s). */
  ffmpegTimeoutMs?: number
  engine?: EngineFactory
  spawn?: Spawn
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  /** Righe per il registro (es. quando Google non risponde e si usa la voce di riserva). */
  log?: (s: string) => void
  /** Tempo massimo per la risposta di Google (ms; normale 20 s). */
  googleTimeoutMs?: number
}

/** Indirizzo della sintesi di Google (la chiave va nell'intestazione, non nell'indirizzo). */
export const GOOGLE_TTS_URL = 'https://texttospeech.googleapis.com/v1/text:synthesize'
/** Google accetta al massimo 5000 byte per richiesta: una frase più lunga di così si taglia. */
const GOOGLE_MAX_SENTENCE = 1500
/** Frasi di Google tenute pronte sul disco (circa 100 KB l'una: al massimo circa 100 MB). */
const KEEP_SENTENCES = 1000

/** Errore di Google detto in parole semplici. */
export function googleError(status: number, body: string): string {
  if (/API key not valid|API_KEY_INVALID/i.test(body)) return 'la chiave Google non è valida (ricopiala dalla pagina di Google)'
  if (/SERVICE_DISABLED|has not been used|is disabled/i.test(body)) return 'nel progetto Google non è attivo "Cloud Text-to-Speech API" (vedi la guida)'
  if (/BILLING/i.test(body)) return 'il progetto Google non ha la fatturazione attiva (serve la carta per la verifica, vedi la guida)'
  if (status === 429) return 'Google ha raggiunto il limite di richieste: riprovo più tardi'
  if (status === 401 || status === 403) return 'la chiave Google non ha il permesso di usare la sintesi vocale (vedi la guida)'
  if (status >= 500) return `Google ha un problema in questo momento (${status})`
  return `Google ha rifiutato la richiesta (${status})`
}

/** Campioni float da un WAV PCM a 16 bit (quello che restituisce Google con LINEAR16). */
export function readWav(b: Buffer): { samples: Float32Array; sampleRate: number } {
  if (b.length < 12 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('audio di Google non valido')
  let rate = 24000
  let channels = 1
  let pos = 12
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4)
    const size = b.readUInt32LE(pos + 4)
    const start = pos + 8
    if (id === 'fmt ') {
      channels = b.readUInt16LE(start + 2) || 1
      rate = b.readUInt32LE(start + 4)
      if (b.readUInt16LE(start + 14) !== 16) throw new Error('audio di Google non a 16 bit')
    } else if (id === 'data') {
      const end = Math.min(b.length, start + size)
      const n = Math.floor((end - start) / 2 / channels)
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = b.readInt16LE(start + i * 2 * channels) / 32768
      return { samples: out, sampleRate: rate }
    }
    pos = start + size + (size % 2)
  }
  throw new Error('audio di Google senza dati')
}


/** Scarica le voci e produce gli MP3 degli annunci. */
export class Synth {
  private readonly d: SynthDeps
  private readonly engine: EngineFactory
  private readonly spawn: Spawn
  private readonly fetch: (url: string, init?: RequestInit) => Promise<Response>
  private readonly downloading = new Map<string, Promise<void>>()
  private readonly engines = new Map<string, Promise<TtsEngine>>()
  /** Annunci in preparazione (lo stesso testo chiesto due volte si prepara una volta sola). */
  private readonly making = new Map<string, Promise<void>>()
  /** Un annuncio alla volta: la voce usa molto processore (N100, server piccolo). */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(d: SynthDeps) {
    this.d = d
    this.engine = d.engine ?? sherpaEngine
    this.spawn = d.spawn ?? ((c, a) => nodeSpawn(c, a, { windowsHide: true }))
    this.fetch = d.fetch ?? fetch
  }

  private voiceDir(id: string): string {
    return join(this.d.voicesDir, `vits-piper-${id}`)
  }

  hasVoice(id: string): boolean {
    if (isCloudVoice(id)) return true
    const dir = this.voiceDir(id)
    return existsSync(join(dir, `${id}.onnx`)) && existsSync(join(dir, 'tokens.txt')) && existsSync(join(dir, 'espeak-ng-data'))
  }

  /** Voci con lo stato (scaricata, in scaricamento). */
  voices(): (VoiceInfo & { installed: boolean; downloading: boolean })[] {
    return VOICES.map((v) => ({ ...v, installed: this.hasVoice(v.id), downloading: this.downloading.has(v.id) }))
  }

  /** Scarica una voce (la prima volta). */
  installVoice(id: string): Promise<void> {
    if (isCloudVoice(id) || this.hasVoice(id)) return Promise.resolve()
    let p = this.downloading.get(id)
    if (!p) {
      p = (async () => {
        const url = voiceUrl(id)
        await mkdir(this.d.voicesDir, { recursive: true })
        const archive = join(this.d.voicesDir, `${id}.tar.bz2`)
        // si estrae in una cartella a parte e si sposta solo alla fine: una voce a metà
        // (spegnimento, disco pieno) non sembra mai installata
        const tmpDir = join(this.d.voicesDir, `.tmp-${id}`)
        try {
          const r = await this.fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20 * 60_000) })
          if (!r.ok) throw new Error(`scaricamento della voce non riuscito (${r.status})`)
          if (Number(r.headers.get('content-length') ?? 0) > MAX_VOICE_BYTES) throw new Error('scaricamento della voce troppo grande')
          const buf = Buffer.from(await r.arrayBuffer())
          if (!buf.length) throw new Error('scaricamento della voce vuoto')
          if (buf.length > MAX_VOICE_BYTES) throw new Error('scaricamento della voce troppo grande')
          await writeFile(archive, buf)
          await rm(tmpDir, { recursive: true, force: true })
          await mkdir(tmpDir, { recursive: true })
          // tar c'è sia su Linux sia su Windows 10/11
          await run(this.spawn, 'tar', ['-xjf', archive, '-C', tmpDir], 10 * 60_000)
          const name = `vits-piper-${id}`
          const got = join(tmpDir, name)
          if (!existsSync(join(got, `${id}.onnx`)) || !existsSync(join(got, 'tokens.txt')) || !existsSync(join(got, 'espeak-ng-data'))) {
            throw new Error('voce non trovata dopo lo scaricamento')
          }
          await rm(this.voiceDir(id), { recursive: true, force: true })
          await rename(got, this.voiceDir(id))
        } finally {
          await rm(archive, { force: true })
          await rm(tmpDir, { recursive: true, force: true })
        }
        if (!this.hasVoice(id)) throw new Error('voce non trovata dopo lo scaricamento')
      })().finally(() => this.downloading.delete(id))
      this.downloading.set(id, p)
    }
    return p
  }

  /** Toglie una voce scaricata (per liberare spazio). */
  async removeVoice(id: string): Promise<void> {
    if (isCloudVoice(id)) throw new Error('è una voce in internet: sul disco non c\'è niente da togliere')
    if (!LOCAL_VOICES.some((v) => v.id === id)) throw new Error('voce sconosciuta')
    for (const k of [...this.engines.keys()]) if (k.startsWith(`${id}|`)) this.engines.delete(k)
    await rm(this.voiceDir(id), { recursive: true, force: true })
  }

  private getEngine(v: VoiceSettings): Promise<TtsEngine> {
    const key = `${v.voice}|${v.expressiveness}|${v.rhythm}`
    let e = this.engines.get(key)
    if (!e) {
      // si tengono pronte al massimo 3 combinazioni (ognuna occupa memoria)
      if (this.engines.size >= 3) this.engines.delete(this.engines.keys().next().value!)
      e = this.engine(this.voiceDir(v.voice), v.voice, v).catch((err: unknown) => {
        throw new Error(`la voce non si apre (${err instanceof Error ? err.message : String(err)}): toglila e scaricala di nuovo`)
      })
      e.catch(() => this.engines.delete(key))
      this.engines.set(key, e)
    }
    return e
  }

  /**
   * Produce l'MP3 dell'annuncio. Lo stesso testo con le stesse impostazioni non si rifà: si riusa il file.
   * Se la voce non c'è ancora la scarica (serve internet solo quella volta).
   */
  async speak(text: string, settings: Partial<VoiceSettings>): Promise<{ file: string; seconds: number; fallback?: string }> {
    const v = cleanVoice(settings)
    if (text.length > MAX_TEXT) throw new Error(`testo troppo lungo (massimo ${MAX_TEXT} caratteri)`)
    const parts = sentences(text)
    if (!parts.length) throw new Error('testo vuoto')
    await mkdir(this.d.outDir, { recursive: true })
    if (!isCloudVoice(v.voice)) return this.produce(parts, v, () => this.installVoice(v.voice), (mp3) => this.make(parts, v, mp3))
    // voce in internet: la voce di riserva si tiene pronta sul disco, per quando internet manca
    void this.installVoice(v.fallbackVoice).catch(() => {})
    try {
      if (!v.googleKey) throw new Error('manca la chiave Google (Impostazioni → Voce sintetica)')
      return await this.produce(parts, v, () => Promise.resolve(), (mp3) => this.makeGoogle(parts, v, mp3))
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      const backup = LOCAL_VOICES.find((x) => x.id === v.fallbackVoice)!
      this.d.log?.(`[voce] Google non ha prodotto l'annuncio (${why}): uso la voce di riserva ${backup.name}`)
      const r = await this.speak(text, { ...v, voice: backup.id })
      return { ...r, fallback: `${why}: detto con la voce di riserva ${backup.name}` }
    }
  }

  /** L'MP3 già pronto, oppure prodotto ora (lo stesso testo chiesto due volte si prepara una volta sola). */
  private async produce(
    parts: string[],
    v: VoiceSettings,
    prepare: () => Promise<void>,
    make: (mp3: string) => Promise<void>
  ): Promise<{ file: string; seconds: number }> {
    // la chiave di Google non conta: cambiarla non deve rifare tutti gli annunci già pronti
    const same = isCloudVoice(v.voice)
      ? { ...v, googleKey: '', expressiveness: 0, rhythm: 0 }
      : { ...v, googleKey: '', fallbackVoice: '' }
    const key = createHash('sha1').update(JSON.stringify([parts, same])).digest('hex').slice(0, 16)
    const mp3 = join(this.d.outDir, `annuncio-${key}.mp3`)
    if (!existsSync(mp3)) {
      let p = this.making.get(key)
      if (!p) {
        // la voce si scarica fuori dalla fila (può volerci molto); la produzione è una alla volta
        p = prepare()
          .then(() => {
            const job = this.queue.then(() => (existsSync(mp3) ? undefined : make(mp3)))
            this.queue = job.catch(() => {})
            return job
          })
          .finally(() => this.making.delete(key))
        this.making.set(key, p)
      }
      await p
    }
    // MP3 a 128 kbit/s costanti: la durata viene dalla dimensione
    return { file: mp3, seconds: Math.max(1, Math.round((statSync(mp3).size * 8) / 128_000)) }
  }

  /**
   * Annuncio con la voce di Google, una frase alla volta con la pausa scelta in mezzo.
   * Ogni frase resta pronta sul disco (idea di cristian 17/12/2026): una frase già detta, anche dentro un annuncio
   * diverso ("Su Radio Attiva Informazione"), non si chiede più a Google e non consuma caratteri né internet.
   */
  private async makeGoogle(parts: string[], v: VoiceSettings, mp3: string): Promise<void> {
    const out: Float32Array[] = []
    const dir = join(this.d.outDir, 'frasi')
    await mkdir(dir, { recursive: true })
    let rate = 24000
    for (const [i, sentence] of parts.entries()) {
      const text = sentence.slice(0, GOOGLE_MAX_SENTENCE)
      const file = join(dir, `frase-${createHash('sha1').update(JSON.stringify([v.voice, v.speed, text])).digest('hex').slice(0, 16)}.wav`)
      let w: { samples: Float32Array; sampleRate: number } | null = null
      if (existsSync(file)) {
        try {
          w = readWav(await readFile(file))
          // "usata adesso": la pulizia tiene le frasi usate più di recente
          const t = new Date()
          await utimes(file, t, t).catch(() => {})
        } catch {
          w = null
        }
      }
      if (!w) {
        w = await this.googleSentence(text, v)
        await writeFile(`${file}.tmp`, wav(w.samples, w.sampleRate))
        await rename(`${file}.tmp`, file)
      }
      if (i) out.push(new Float32Array(Math.round(v.sentencePause * w.sampleRate)))
      rate = w.sampleRate
      out.push(w.samples)
    }
    await this.encode(out, rate, v, mp3)
    this.pruneSentences(dir)
  }

  /** Una frase chiesta a Google. */
  private async googleSentence(text: string, v: VoiceSettings): Promise<{ samples: Float32Array; sampleRate: number }> {
    let r: Response
    try {
      r = await this.fetch(GOOGLE_TTS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Goog-Api-Key': v.googleKey },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode: 'it-IT', name: googleVoiceName(v.voice) },
          audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate: Math.min(2, Math.max(0.25, v.speed)) }
        }),
        signal: AbortSignal.timeout(this.d.googleTimeoutMs ?? 20_000)
      })
    } catch {
      throw new Error('Google non raggiungibile (manca internet?)')
    }
    const body = await r.text().catch(() => '')
    if (!r.ok) throw new Error(googleError(r.status, body))
    let audio = ''
    try {
      audio = String((JSON.parse(body) as { audioContent?: string }).audioContent ?? '')
    } catch {
      // sotto
    }
    if (!audio) throw new Error('Google non ha mandato l\'audio')
    return readWav(Buffer.from(audio, 'base64'))
  }

  /** Tiene le ultime frasi di Google usate. */
  private pruneSentences(dir: string): void {
    try {
      const files = readdirSync(dir)
        .filter((f) => /^frase-[0-9a-f]+\.wav$/.test(f))
        .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t)
      for (const x of files.slice(KEEP_SENTENCES)) void rm(join(dir, x.f), { force: true })
    } catch {
      // niente
    }
  }

  private async make(parts: string[], v: VoiceSettings, mp3: string): Promise<void> {
    const engine = await this.getEngine(v)
    const pause = new Float32Array(Math.round(v.sentencePause * engine.sampleRate))
    const chunks: Float32Array[] = []
    const limit = this.d.sentenceTimeoutMs ?? 60_000
    for (const [i, s] of parts.entries()) {
      if (i) chunks.push(pause)
      try {
        chunks.push(await within(engine.generate(s, v.speed), limit, 'la voce non risponde'))
      } catch (e) {
        // motore bloccato o rotto: la prossima volta se ne apre uno nuovo
        this.engines.delete(`${v.voice}|${v.expressiveness}|${v.rhythm}`)
        throw e
      }
    }
    await this.encode(chunks, engine.sampleRate, v, mp3)
  }

  /** Unisce i pezzi e fa l'MP3 con tono e volume scelti. */
  private async encode(pieces: Float32Array[], sampleRate: number, v: VoiceSettings, mp3: string): Promise<void> {
    const all = new Float32Array(pieces.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of pieces) {
      all.set(c, at)
      at += c.length
    }
    if (!all.length) throw new Error('la voce non ha prodotto audio')
    const base = mp3.replace(/\.mp3$/, '')
    const wavFile = `${base}.wav`
    const tmp = `${base}.tmp.mp3`
    try {
      await writeFile(wavFile, wav(all, sampleRate))
      await run(
        this.spawn,
        this.d.ffmpeg,
        ['-hide_banner', '-loglevel', 'error', '-y', '-i', wavFile, '-af', voiceFilter(v, sampleRate), '-ar', '44100', '-ac', '1', '-b:a', '128k', tmp],
        this.d.ffmpegTimeoutMs ?? 120_000
      )
      await rename(tmp, mp3)
    } finally {
      await rm(wavFile, { force: true })
      await rm(tmp, { force: true })
    }
    this.prune()
  }

  /** Tiene solo gli ultimi 500 annunci prodotti (circa 50 MB: le ore di due-tre giorni restano pronte). */
  private prune(): void {
    try {
      const files = readdirSync(this.d.outDir)
        .filter((f) => /^annuncio-[0-9a-f]+\.mp3$/.test(f))
        .map((f) => ({ f, t: statSync(join(this.d.outDir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t)
      for (const x of files.slice(500)) void rm(join(this.d.outDir, x.f), { force: true })
    } catch {
      // niente
    }
  }
}
