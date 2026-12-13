import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Programs } from './programmi.ts'
import { Recorder, type Proc } from './puntate.ts'

class FakeProc extends EventEmitter implements Proc {
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  kill(): void {
    this.killed = true
    setImmediate(() => this.emit('exit', null))
  }
}

describe('registrazione delle puntate: revisione', () => {
  it('"Ferma" e subito "Registra" dall\'app: la registrazione nuova resta sotto controllo e si ferma', async () => {
    const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
    const prog = p.saveProgram({ title: 'Fuori fascia', record: false, slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    const procs: FakeProc[] = []
    const rec = new Recorder({
      programs: p,
      url: 'x',
      now: () => new Date('2026-11-17T10:00:00').getTime(),
      spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
      seconds: async () => 0,
      log: () => {}
    })
    rec.startManual(prog.id)
    // "Ferma": la chiusura di ffmpeg e del file richiede un momento; intanto si preme di nuovo "Registra"
    const stop = rec.stopManual(prog.id)
    rec.startManual(prog.id)
    expect(procs).toHaveLength(2)
    await stop
    // la seconda registrazione è ancora quella in corso: si vede e si può fermare (altrimenti ffmpeg resterebbe acceso
    // per sempre e il file crescerebbe fino a riempire il disco)
    expect(rec.recording()).toHaveLength(1)
    await rec.stopManual(prog.id)
    expect(procs[1].killed).toBe(true)
    expect(rec.recording()).toHaveLength(0)
  })
})
