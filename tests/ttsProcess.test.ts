import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { processTtsEngine, ttsCrashMessage, type TtsChild, type TtsReply, type TtsRequest } from '../src/main/ttsProcess'
import { cleanVoice, Synth } from '../ponte/controllo/src/sintesi.ts'

/** Processo finto della voce: risponde come ttsWorker, oppure "cade" come farebbe sherpa-onnx. */
class FakeChild extends EventEmitter implements TtsChild {
  sent: TtsRequest[] = []
  killed = false
  constructor(private behave: (r: TtsRequest, c: FakeChild) => void) {
    super()
    queueMicrotask(() => this.emit('message', { id: 0, ready: true } satisfies TtsReply))
  }
  postMessage(m: TtsRequest): void {
    this.sent.push(m)
    queueMicrotask(() => this.behave(m, this))
  }
  kill(): void {
    this.killed = true
    queueMicrotask(() => this.emit('exit', 1))
  }
  lastOutput(): string {
    return 'onnxruntime: versione sbagliata'
  }
}

const ok = (r: TtsRequest, c: FakeChild): void => {
  if (r.type === 'open') c.emit('message', { id: r.id, sampleRate: 22050 })
  else c.emit('message', { id: r.id, samples: new Float32Array([0.1, 0.2, 0.3]) })
}

const v = cleanVoice({})

describe('voce degli annunci in un processo separato', () => {
  it('apre la voce e produce i campioni nel processo a parte, che resta aperto', async () => {
    const children: FakeChild[] = []
    const engine = processTtsEngine({ spawn: () => (children.push(new FakeChild(ok)), children.at(-1)!) })
    const e = await engine('voci/paola', 'it_IT-paola-medium', v)
    expect(e.sampleRate).toBe(22050)
    expect([...(await e.generate('Buongiorno', 1))]).toHaveLength(3)
    await engine('voci/paola', 'it_IT-paola-medium', v)
    expect(children).toHaveLength(1)
    expect(children[0].sent.map((r) => r.type)).toEqual(['open', 'generate', 'open'])
    expect(children[0].killed).toBe(false)
  })

  it('se il motore della voce cade la regia riceve un errore e al giro dopo si riparte', async () => {
    const logs: string[] = []
    const children: FakeChild[] = []
    let crash = true
    const engine = processTtsEngine({
      spawn: () => {
        const c = new FakeChild((r, ch) => {
          if (r.type === 'generate' && crash) ch.emit('exit', -1073741819)
          else ok(r, ch)
        })
        children.push(c)
        return c
      },
      log: (s) => logs.push(s)
    })
    const e = await engine('d', 'it_IT-paola-medium', v)
    await expect(e.generate('Sono le 8', 1)).rejects.toThrow(ttsCrashMessage(-1073741819))
    expect(logs.join('\n')).toContain('versione sbagliata')
    crash = false
    const e2 = await engine('d', 'it_IT-paola-medium', v)
    expect(await e2.generate('Sono le 8', 1)).toHaveLength(3)
    expect(children).toHaveLength(2)
  })

  it('se il processo non parte lo dice, senza far cadere nulla', async () => {
    const engine = processTtsEngine({
      spawn: () => {
        const c = new EventEmitter() as unknown as TtsChild & EventEmitter
        Object.assign(c, { postMessage() {}, kill() {}, lastOutput: () => 'manca sherpa-onnx' })
        queueMicrotask(() => c.emit('exit', 1))
        return c
      }
    })
    await expect(engine('d', 'x', v)).rejects.toThrow(/non partito.*manca sherpa-onnx/)
  })

  it('Synth con il motore a parte: dopo una caduta il prossimo annuncio riapre la voce', async () => {
    let crash = true
    const engine = processTtsEngine({
      spawn: () =>
        new FakeChild((r, c) => {
          if (r.type === 'generate' && crash) c.emit('exit', 3)
          else ok(r, c)
        })
    })
    const dir = mkdtempSync(join(tmpdir(), 'tts-'))
    // ffmpeg finto: scrive il file d'uscita e finisce bene
    const spawn = ((_cmd: string, a: string[]) => {
      const p = new EventEmitter()
      queueMicrotask(() => {
        writeFileSync(a.at(-1)!, Buffer.alloc(16000))
        p.emit('close', 0)
      })
      return p
    }) as unknown as ConstructorParameters<typeof Synth>[0]['spawn']
    const synth = new Synth({ voicesDir: dir, outDir: join(dir, 'out'), ffmpeg: 'ffmpeg', engine, spawn })
    // la voce risulta già scaricata: si prova solo la produzione
    ;(synth as unknown as { installVoice: () => Promise<void> }).installVoice = async () => {}
    await expect(synth.speak('Prima prova.', {})).rejects.toThrow(/si è chiuso/)
    crash = false
    const r = await synth.speak('Seconda prova.', {})
    expect(r.file).toMatch(/annuncio-.*\.mp3$/)
  })

  it('la regia usa il processo separato e il pacchetto lo costruisce', () => {
    const index = readFileSync('src/main/index.ts', 'utf8')
    expect(index).toMatch(/new Synth\(\{[^}]*engine: ttsEngine/)
    expect(index).toContain("'ttsWorker.js'")
    expect(readFileSync('electron.vite.config.ts', 'utf8')).toContain("ttsWorker: resolve('src/main/ttsWorker.ts')")
  })
})
