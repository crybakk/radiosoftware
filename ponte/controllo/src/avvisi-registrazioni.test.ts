import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Programs } from './programmi.ts'
import { ESTERNA_ATTESA_MS, Recorder, SENZA_AUDIO_MS, type Proc } from './puntate.ts'

class FakeProc extends EventEmitter implements Proc {
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill(): void {
    setImmediate(() => this.emit('exit', null))
  }
}
const at = (s: string): number => new Date(s).getTime()
const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

function setup(start: string, extra: Partial<ConstructorParameters<typeof Recorder>[0]> = {}) {
  const clock = { t: at(start) }
  const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
  const procs: FakeProc[] = []
  const avvisi: string[] = []
  const rec = new Recorder({
    programs: p,
    url: 'x',
    now: () => clock.t,
    spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
    seconds: async () => 600,
    log: () => {},
    avvisa: (t) => avvisi.push(t),
    ...extra
  })
  return { clock, p, rec, procs, avvisi }
}

describe('avvisi delle registrazioni sul bot (17/12/2026: diretta di 4 ore sparita senza avvisi)', () => {
  it('esterna: avvisa quando parte, quando non salva audio, quando riprende', async () => {
    const { clock, rec, procs, avvisi } = setup('2026-12-17T00:09:00')
    rec.setEsterna(true)
    expect(avvisi).toEqual(['🔴 Registrazione partita: "Diretta esterna del 17 dicembre 2026, ore 00:09".'])
    // un minuto senza audio nel file
    clock.t += SENZA_AUDIO_MS
    rec.tick()
    expect(avvisi.at(-1)).toMatch(/^⚠️ La registrazione di "Diretta esterna del 17 dicembre 2026, ore 00:09" non sta salvando audio da 1 minuti/)
    // un solo avviso finché resta ferma
    clock.t += SENZA_AUDIO_MS
    rec.tick()
    expect(avvisi).toHaveLength(2)
    procs.at(-1)!.stdout.write(Buffer.alloc(12_000, 1))
    await wait()
    clock.t += 15_000
    rec.tick()
    expect(avvisi.at(-1)).toMatch(/ha ripreso a salvare l'audio/)
    expect(avvisi).toHaveLength(3)
  })

  it('registrazione che va bene: nessun avviso oltre a quello di partenza', async () => {
    const { clock, rec, procs, avvisi } = setup('2026-12-17T00:09:00')
    rec.setEsterna(true)
    for (let i = 0; i < 20; i++) {
      procs.at(-1)!.stdout.write(Buffer.alloc(4000, 1))
      await wait(5)
      clock.t += 15_000
      rec.tick()
    }
    expect(avvisi).toHaveLength(1)
  })

  it('file vuoto alla fine: avvisa che è stata scartata', async () => {
    const { clock, rec, avvisi } = setup('2026-12-17T00:09:00')
    rec.setEsterna(true)
    clock.t = at('2026-12-17T04:32:00')
    rec.setEsterna(false)
    clock.t += ESTERNA_ATTESA_MS
    rec.tick()
    await wait(100)
    expect(rec.recording()).toHaveLength(0)
    expect(avvisi.at(-1)).toMatch(/finita SENZA audio: il file era vuoto ed è stato scartato/)
  })

  it('disco pieno: avvisa una volta che la registrazione NON è partita', () => {
    const { rec, avvisi } = setup('2026-12-17T00:09:00', { noSpace: () => 'sul disco restano 100 MB liberi' })
    rec.setEsterna(true)
    rec.tick()
    rec.tick()
    expect(avvisi).toEqual(['⚠️ Registrazione della diretta esterna NON partita: sul disco restano 100 MB liberi'])
  })
})
