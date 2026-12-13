import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Programs, type Episode } from './programmi.ts'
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

const at = (s: string): number => new Date(s).getTime()
const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('registrazione delle puntate: decisioni del 13/12/2026', () => {
  it('G: registrazione in fascia fermata dall\'app prima della fine: non ne parte una seconda fino alla fascia dopo', async () => {
    let clock = at('2026-11-16T21:10:00') // lunedì
    const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
    const prog = p.saveProgram({ title: 'Sera', slots: [{ days: [1, 2], start: '21:00', end: '22:00' }] })
    const procs: FakeProc[] = []
    const rec = new Recorder({
      programs: p,
      url: 'x',
      now: () => clock,
      spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
      seconds: async () => 600,
      log: () => {}
    })
    rec.tick()
    expect(rec.recording()).toHaveLength(1)
    procs[0].stdout.write(Buffer.alloc(12_000, 1))
    await wait()
    // l'app prolunga (registrazione a mano) e poi ferma alle 21:30, prima della fine della fascia
    rec.startManual(prog.id)
    clock = at('2026-11-16T21:30:00')
    await rec.stopManual(prog.id)
    expect(rec.recording()).toHaveLength(0)
    // i giri successivi dentro la stessa fascia (anche nel margine) non fanno partire niente
    for (const t of ['2026-11-16T21:30:15', '2026-11-16T21:45:00', '2026-11-16T22:01:00']) {
      clock = at(t)
      rec.tick()
      expect(rec.recording()).toHaveLength(0)
    }
    expect(p.episodes()).toHaveLength(1)
    // la fascia del giorno dopo si registra normalmente
    clock = at('2026-11-17T21:05:00')
    rec.tick()
    expect(rec.recording()).toHaveLength(1)
    expect(p.episodes()).toHaveLength(2)
    await rec.stop()
  })

  it('G: "Ferma" e poi di nuovo "Registra" dall\'app nella stessa fascia: si registra (scelta esplicita)', async () => {
    let clock = at('2026-11-16T21:10:00')
    const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
    const prog = p.saveProgram({ title: 'Sera', slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    const rec = new Recorder({ programs: p, url: 'x', now: () => clock, spawn: () => new FakeProc(), seconds: async () => 0, log: () => {} })
    rec.tick()
    rec.startManual(prog.id)
    await rec.stopManual(prog.id)
    rec.startManual(prog.id)
    clock = at('2026-11-16T21:20:00')
    rec.tick()
    expect(rec.recording()).toHaveLength(1)
    await rec.stopManual(prog.id)
  })

  it('H: aggiornamento o riavvio del controllo durante la registrazione: alla ripartenza continua la stessa puntata', async () => {
    let clock = at('2026-11-16T21:10:00')
    const dir = mkdtempSync(join(tmpdir(), 'programmi-'))
    const p = new Programs(dir)
    p.saveProgram({ title: 'Sera', slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    const procs: FakeProc[] = []
    const drafts: Episode[] = []
    const make = (programs: Programs): Recorder =>
      new Recorder({
        programs,
        url: 'x',
        now: () => clock,
        spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
        seconds: async () => 600,
        log: () => {},
        onDraft: (e) => drafts.push(e)
      })
    const rec = make(p)
    rec.start(60_000)
    const id = rec.recording()[0].episodeId
    procs[0].stdout.write(Buffer.alloc(12_000, 1))
    await wait()
    // chiusura ordinata (SIGTERM dell'aggiornamento): nessuna bozza, la puntata resta da riprendere
    await rec.stop()
    expect(drafts).toHaveLength(0)
    expect(p.episode(id)?.status).toBe('registrazione')

    // il controllo riparte dentro la stessa fascia
    clock = at('2026-11-16T21:12:00')
    const again = new Programs(dir)
    const rec2 = make(again)
    rec2.start(60_000)
    expect(rec2.recording()).toEqual([expect.objectContaining({ episodeId: id })])
    expect(again.episodes()).toHaveLength(1)
    procs[1].stdout.write(Buffer.alloc(8000, 2))
    await wait()
    // fine fascia: una sola bozza, con tutto l'audio nello stesso file
    clock = at('2026-11-16T22:03:00')
    rec2.tick()
    await wait(50)
    await rec2.stop()
    expect(again.episodes()).toHaveLength(1)
    expect(drafts).toEqual([expect.objectContaining({ id, status: 'bozza' })])
    const data = readFileSync(again.rawFile(id))
    expect([data.length, data[0], data[12_000]]).toEqual([20_000, 1, 2])
  })

  it('H: se il controllo riparte a fascia finita, la puntata diventa una bozza da rivedere (con l\'avviso)', async () => {
    let clock = at('2026-11-16T21:50:00')
    const dir = mkdtempSync(join(tmpdir(), 'programmi-'))
    const p = new Programs(dir)
    p.saveProgram({ title: 'Sera', slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    const procs: FakeProc[] = []
    const drafts: Episode[] = []
    const make = (programs: Programs): Recorder =>
      new Recorder({
        programs,
        url: 'x',
        now: () => clock,
        spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
        seconds: async () => 600,
        log: () => {},
        onDraft: (e) => drafts.push(e)
      })
    const rec = make(p)
    rec.start(60_000)
    const id = rec.recording()[0].episodeId
    procs[0].stdout.write(Buffer.alloc(12_000, 1))
    await wait()
    await rec.stop()
    clock = at('2026-11-16T22:30:00')
    const again = new Programs(dir)
    const rec2 = make(again)
    rec2.start(60_000)
    await wait(50)
    expect(rec2.recording()).toHaveLength(0)
    expect(again.episode(id)).toMatchObject({ status: 'bozza', length: 600 })
    expect(drafts).toEqual([expect.objectContaining({ id, status: 'bozza' })])
    await rec2.stop()
  })

  it('H: una registrazione a mano fuori fascia, allo spegnimento, diventa bozza come prima', async () => {
    const clock = at('2026-11-16T10:00:00')
    const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
    const prog = p.saveProgram({ title: 'Sera', slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    const procs: FakeProc[] = []
    const drafts: Episode[] = []
    const rec = new Recorder({
      programs: p,
      url: 'x',
      now: () => clock,
      spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
      seconds: async () => 600,
      log: () => {},
      onDraft: (e) => drafts.push(e)
    })
    const id = rec.startManual(prog.id)
    procs[0].stdout.write(Buffer.alloc(12_000, 1))
    await wait()
    await rec.stop()
    expect(p.episode(id)?.status).toBe('bozza')
    expect(drafts).toHaveLength(1)
  })
})
