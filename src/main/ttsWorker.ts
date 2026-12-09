/**
 * Processo separato per la voce sintetica degli annunci (sherpa-onnx). Vedi ttsProcess.ts per il perché:
 * qui dentro la voce ha la sua copia di ONNX Runtime, e se cade si chiude solo questo processo.
 */
import { sherpaEngine, type TtsEngine, type VoiceSettings } from '../../ponte/controllo/src/sintesi.ts'
import type { TtsReply, TtsRequest } from './ttsProcess'

interface ParentPort {
  on(ev: 'message', fn: (e: { data: TtsRequest }) => void): void
  postMessage(m: TtsReply): void
}

const port = (process as unknown as { parentPort?: ParentPort }).parentPort
/** Voci aperte, come in Synth al massimo 3 (ognuna occupa memoria). */
const engines = new Map<string, Promise<TtsEngine>>()

function open(dir: string, voice: string, v: VoiceSettings): Promise<TtsEngine> {
  const key = `${dir}|${voice}|${v.expressiveness}|${v.rhythm}`
  let e = engines.get(key)
  if (!e) {
    if (engines.size >= 3) engines.delete(engines.keys().next().value!)
    e = sherpaEngine(dir, voice, v)
    e.catch(() => engines.delete(key))
    engines.set(key, e)
  }
  return e
}

const reply = (m: TtsReply): void => port?.postMessage(m)
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

port?.on('message', ({ data: r }) => {
  void (async () => {
    try {
      if (r.type === 'open') {
        const e = await open(r.dir, r.voice, r.settings)
        reply({ id: r.id, sampleRate: e.sampleRate })
      } else if (r.type === 'generate') {
        const e = await open(r.dir, r.voice, r.settings)
        reply({ id: r.id, samples: await e.generate(r.text, r.speed) })
      }
    } catch (e) {
      reply({ id: r.id, error: message(e) })
    }
  })()
})

reply({ id: 0, ready: true })
