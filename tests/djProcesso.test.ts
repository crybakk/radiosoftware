import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { canaleProcesso, DjAnalyzer, DjWorkerError } from '../src/main/djAnalyzer'

/**
 * Dicembre 2026: nel registro "AI dei battiti non disponibile (OrtEnv already destroyed.)". Nei worker_thread la piccola
 * AI funzionava solo nel primo thread; ora l'analisi gira in un processo a parte che riparte pulito.
 */
class FintoProcesso extends EventEmitter {
  avviati: unknown[] = []
  ucciso = false
  constructor(private rompi = false) {
    super()
  }
  postMessage(m: unknown): void {
    const job = m as { id: number; cueIn: number }
    setTimeout(() => {
      if (this.rompi) this.emit('exit', 1)
      else this.emit('message', { id: job.id, result: { bpm: 120, cueIn: job.cueIn } })
    }, 1)
  }
  kill(): boolean {
    this.ucciso = true
    return true
  }
}

describe('analisi Mix DJ in un processo a parte', () => {
  it('ogni avvio è un processo nuovo con i dati dei modelli, e chiuderlo lo termina', async () => {
    const processi: FintoProcesso[] = []
    const dati: unknown[] = []
    const avvio = canaleProcesso((d) => {
      dati.push(d)
      const p = new FintoProcesso()
      processi.push(p)
      return p
    })
    const dj = new DjAnalyzer(new URL('file:///non-usato.js'), '/m/beat-this-small.onnx', () => {}, '', avvio)
    const r = await dj.analyze(new Float32Array(10), 1, 2)
    expect(r).toMatchObject({ bpm: 120 })
    expect(dati[0]).toMatchObject({ modelPath: '/m/beat-this-small.onnx', voiceModelPath: '/m/voce.onnx' })
    dj.close()
    expect(processi[0].ucciso).toBe(true)
    await dj.analyze(new Float32Array(10), 1, 2)
    expect(processi).toHaveLength(2)
    dj.close()
  })

  it('un processo che cade: il brano resta da fare; se cade sempre si torna al thread interno', async () => {
    const avvisi: string[] = []
    const avvio = canaleProcesso(() => new FintoProcesso(true))
    const dj = new DjAnalyzer(new URL('file:///non-esiste-djWorker.js'), '', (w) => avvisi.push(w), '', avvio)
    await expect(dj.analyze(new Float32Array(10), 0, 1)).rejects.toBeInstanceOf(DjWorkerError)
    await expect(dj.analyze(new Float32Array(10), 0, 1)).rejects.toBeInstanceOf(DjWorkerError)
    expect(avvisi.join(' ')).toContain('thread interno')
    dj.close()
  })
})
