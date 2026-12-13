import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { processTtsEngine, type TtsChild, type TtsReply, type TtsRequest } from '../src/main/ttsProcess'
import { cleanVoice } from '../ponte/controllo/src/sintesi.ts'

const v = cleanVoice({})

/** Processo finto della voce. */
class FakeTts extends EventEmitter implements TtsChild {
  killed = false
  constructor(
    private behave: (r: TtsRequest, c: FakeTts) => void,
    ready = true
  ) {
    super()
    if (ready) queueMicrotask(() => this.emit('message', { id: 0, ready: true } satisfies TtsReply))
  }
  postMessage(m: TtsRequest): void {
    queueMicrotask(() => this.behave(m, this))
  }
  kill(): void {
    this.killed = true
  }
}
const ok = (r: TtsRequest, c: FakeTts): void => {
  if (r.type === 'open') c.emit('message', { id: r.id, sampleRate: 22050 })
  else c.emit('message', { id: r.id, samples: new Float32Array([0.1, 0.2]) })
}

describe('voce degli annunci: processo bloccato', () => {
  it('una voce bloccata non blocca per sempre gli annunci dopo: il processo si chiude e se ne apre uno nuovo', async () => {
    const children: FakeTts[] = []
    let stuck = true
    const engine = processTtsEngine({
      spawn: () => {
        const c = new FakeTts((r, ch) => {
          // il primo processo si blocca sulla generazione (codice nativo fermo) e non risponde più a niente
          if (stuck && children.indexOf(ch) === 0 && r.type === 'generate') return
          if (children.indexOf(ch) === 0 && r.type === 'open' && ch.killed) return
          ok(r, ch)
        })
        children.push(c)
        return c
      },
      requestTimeoutMs: 50
    })
    const e = await engine('d', 'it_IT-paola-medium', v)
    await expect(e.generate('Sono le 8', 1)).rejects.toThrow(/non risponde/)
    expect(children[0].killed).toBe(true)
    stuck = false
    const e2 = await engine('d', 'it_IT-paola-medium', v)
    expect(await e2.generate('Sono le 9', 1)).toHaveLength(2)
    expect(children).toHaveLength(2)
  })

  it('un processo che non dice mai "pronto" non blocca tutti gli annunci', async () => {
    const children: FakeTts[] = []
    const engine = processTtsEngine({
      spawn: () => {
        const c = new FakeTts(ok, children.length > 0)
        children.push(c)
        return c
      },
      readyTimeoutMs: 50
    })
    await expect(engine('d', 'x', v)).rejects.toThrow(/non partito/)
    expect(children[0].killed).toBe(true)
    const e = await engine('d', 'x', v)
    expect(e.sampleRate).toBe(22050)
  })
})

import { processEngine, type ChildLike, type WorkerReply, type WorkerRequest } from '../src/main/llmProcess'

class FakeLlm extends EventEmitter implements ChildLike {
  killed = false
  constructor(ready: boolean) {
    super()
    if (ready) queueMicrotask(() => this.emit('message', { id: 0, ready: true } satisfies WorkerReply))
  }
  postMessage(_m: WorkerRequest): void {}
  kill(): void {
    this.killed = true
  }
}

describe('AI locale: processo che non parte', () => {
  const args = { modelPath: 'm.gguf', system: 's', user: 'u', schema: {} }

  it('"Interrompi" funziona anche mentre il processo sta ancora partendo', async () => {
    const child = new FakeLlm(false)
    const ac = new AbortController()
    const p = processEngine({ spawn: () => child }).complete({ ...args, signal: ac.signal })
    await new Promise((r) => setTimeout(r, 5))
    ac.abort()
    await expect(p).rejects.toThrow('interrotto')
    expect(child.killed).toBe(true)
  })

  it('un processo che non dice mai "pronto" viene chiuso dopo il limite', async () => {
    const child = new FakeLlm(false)
    await expect(processEngine({ spawn: () => child, readyTimeoutMs: 30 }).complete(args)).rejects.toThrow(/non partito/)
    expect(child.killed).toBe(true)
  })
})

import { readFileSync } from 'node:fs'

describe('interfaccia della regia', () => {
  it('se la finestra cade si ricarica da sola (con un limite), invece di restare bianca e in silenzio', () => {
    const index = readFileSync('src/main/index.ts', 'utf8')
    const gone = index.slice(index.indexOf("app.on('render-process-gone'"))
    expect(gone).toMatch(/clean-exit/)
    expect(gone).toMatch(/ricariche\.length >= 3/)
    expect(gone).toMatch(/win\.loadFile\(RENDERER_FILE\)/)
  })

  it('il registro mostra al massimo MAX_RIGHE righe e non rilegge ogni 5 secondi un periodo passato', () => {
    const src = readFileSync('src/renderer/src/LogView.tsx', 'utf8')
    expect(src).toContain('entries.slice(0, MAX_RIGHE)')
    expect(src).toMatch(/new Date\(b\)\.getTime\(\) > Date\.now\(\)\) t = setInterval/)
    expect(src).toMatch(/if \(!alive\) return/)
  })
})
